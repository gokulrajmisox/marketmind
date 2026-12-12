use crate::canonical::{AllocationInput, ConstraintValidationResult, DecisionStatus};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum DecisionError {
    #[error("decision not found for case {0}")]
    NotFound(String),
    #[error("invalid lifecycle transition from {from} to {to}")]
    InvalidTransition { from: String, to: String },
    #[error("hard constraint violated: {0}")]
    ConstraintViolation(String),
    #[error("validation error: {0}")]
    Validation(String),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationReport {
    pub valid: bool,
    pub total_allocated_usd: f64,
    pub budget_usd: f64,
    pub unallocated_budget_usd: f64,
    pub checks: Vec<ConstraintValidationResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewRequest {
    pub action: String, // "approved" | "rejected" | "modified"
    pub reviewer_id: Option<String>,
    pub reason_code: Option<String>,
    pub reason_text: Option<String>,
    pub allocations: Option<Vec<AllocationInput>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutcomeInput {
    pub observed_spend_usd: f64,
    pub qualifying_outcomes: i64,
    pub observed_primary_value: Option<f64>,
    pub observed_secondary_pct: Option<f64>,
    pub observation_window_start: String,
    pub observation_window_end: String,
    pub notes: Option<String>,
}

pub fn can_transition(from: &DecisionStatus, to: &DecisionStatus) -> bool {
    matches!(
        (from, to),
        (DecisionStatus::Generated, DecisionStatus::PendingReview)
            | (DecisionStatus::Generated, DecisionStatus::Approved)
            | (DecisionStatus::Generated, DecisionStatus::Rejected)
            | (DecisionStatus::Generated, DecisionStatus::Modified)
            | (DecisionStatus::PendingReview, DecisionStatus::Approved)
            | (DecisionStatus::PendingReview, DecisionStatus::Rejected)
            | (DecisionStatus::PendingReview, DecisionStatus::Modified)
            | (DecisionStatus::Approved, DecisionStatus::Implemented)
            | (DecisionStatus::Approved, DecisionStatus::Modified)
            | (DecisionStatus::Modified, DecisionStatus::Implemented)
            | (DecisionStatus::Modified, DecisionStatus::Approved)
            | (DecisionStatus::Modified, DecisionStatus::Modified)
            | (DecisionStatus::Rejected, DecisionStatus::PendingReview)
            | (DecisionStatus::Rejected, DecisionStatus::Modified)
            | (DecisionStatus::Implemented, DecisionStatus::OutcomeRecorded)
            | (DecisionStatus::OutcomeRecorded, DecisionStatus::Evaluated)
    )
}

pub fn validate_allocations(
    conn: &Connection,
    tenant_id: &str,
    case_id: &str,
    allocations: &[AllocationInput],
) -> Result<ValidationReport, DecisionError> {
    let (budget_usd, as_of_date, sec_metric, sec_op, sec_limit): (
        f64,
        String,
        String,
        String,
        f64,
    ) = conn
        .query_row(
            "SELECT budget_usd, as_of_date, secondary_metric, secondary_operator, secondary_limit_pct
             FROM marketing_requests WHERE tenant_id = ?1 AND case_id = ?2",
            params![tenant_id, case_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| DecisionError::NotFound(case_id.to_string()))?;

    let mut checks = Vec::new();
    let mut valid = true;
    let mut total_allocated = 0.0_f64;
    let mut scope_totals: HashMap<String, f64> = HashMap::new();

    for alloc in allocations {
        if alloc.allocation_usd < 0.0 || !alloc.allocation_usd.is_finite() {
            valid = false;
            checks.push(ConstraintValidationResult {
                constraint_name: format!("non_negative_spend_{}", alloc.ad_id),
                constraint_type: "budget_cap".into(),
                operator: Some(">=".into()),
                threshold_value: Some(0.0),
                observed_value: Some(alloc.allocation_usd),
                passed: Some(false),
                status: "failed".into(),
                detail: format!("Allocation for {} cannot be negative.", alloc.ad_id),
            });
            continue;
        }
        total_allocated += alloc.allocation_usd;
        *scope_totals.entry(alloc.scope_id.clone()).or_insert(0.0) += alloc.allocation_usd;

        // Check ad exists in tenant
        let ad_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM ads WHERE tenant_id = ?1 AND ad_id = ?2)",
                params![tenant_id, alloc.ad_id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !ad_exists {
            valid = false;
            checks.push(ConstraintValidationResult {
                constraint_name: format!("ad_exists_{}", alloc.ad_id),
                constraint_type: "eligibility".into(),
                operator: None,
                threshold_value: None,
                observed_value: None,
                passed: Some(false),
                status: "failed".into(),
                detail: format!("Ad {} does not exist in this workspace.", alloc.ad_id),
            });
            continue;
        }

        // Check scope exists, belongs to case (if case-bound), and is eligible
        let scope_row: Option<(Option<String>, Option<i64>, Option<f64>)> = conn
            .query_row(
                "SELECT case_id, eligible, max_spend_usd FROM case_scopes WHERE tenant_id = ?1 AND scope_id = ?2",
                params![tenant_id, alloc.scope_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();

        match scope_row {
            None => {
                valid = false;
                checks.push(ConstraintValidationResult {
                    constraint_name: format!("scope_exists_{}", alloc.scope_id),
                    constraint_type: "eligibility".into(),
                    operator: None,
                    threshold_value: None,
                    observed_value: None,
                    passed: Some(false),
                    status: "failed".into(),
                    detail: format!("Placement scope {} does not exist.", alloc.scope_id),
                });
            }
            Some((scope_case, eligible, _max_spend)) => {
                if let Some(sc) = scope_case {
                    if sc != case_id {
                        valid = false;
                        checks.push(ConstraintValidationResult {
                            constraint_name: format!("scope_case_match_{}", alloc.scope_id),
                            constraint_type: "eligibility".into(),
                            operator: None,
                            threshold_value: None,
                            observed_value: None,
                            passed: Some(false),
                            status: "failed".into(),
                            detail: format!("Scope {} belongs to {}, not {}.", alloc.scope_id, sc, case_id),
                        });
                    }
                }
                if eligible == Some(0) && alloc.allocation_usd > 0.0 {
                    valid = false;
                    checks.push(ConstraintValidationResult {
                        constraint_name: format!("scope_eligible_{}", alloc.scope_id),
                        constraint_type: "eligibility".into(),
                        operator: Some("==".into()),
                        threshold_value: Some(1.0),
                        observed_value: Some(0.0),
                        passed: Some(false),
                        status: "failed".into(),
                        detail: format!("Scope {} is marked ineligible for booking.", alloc.scope_id),
                    });
                }
            }
        }

        // Check ad-specific limit
        let ad_cap: Option<(Option<f64>, String)> = conn
            .query_row(
                "SELECT max_spend_usd, reason FROM raw_ad_limits
                 WHERE tenant_id = ?1 AND scope_id = ?2 AND ad_id = ?3 AND effective_on <= ?4
                 ORDER BY reported_on DESC LIMIT 1",
                params![tenant_id, alloc.scope_id, alloc.ad_id, as_of_date],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();

        if let Some((Some(cap), reason)) = ad_cap {
            let passed = alloc.allocation_usd <= cap + 1e-6;
            if !passed {
                valid = false;
            }
            checks.push(ConstraintValidationResult {
                constraint_name: format!("ad_limit_{}_{}", alloc.ad_id, alloc.scope_id),
                constraint_type: "ad_limit".into(),
                operator: Some("<=".into()),
                threshold_value: Some(cap),
                observed_value: Some(alloc.allocation_usd),
                passed: Some(passed),
                status: if passed { "passed" } else { "failed" }.into(),
                detail: if passed {
                    format!("Within ad spend limit (${cap:.2}): {reason}")
                } else {
                    format!("Exceeds ad spend limit (${cap:.2}): {reason}")
                },
            });
        }

        // Check secondary metric constraint at cutoff for funded allocations
        if alloc.allocation_usd > 0.0 {
            let sec_obs: Option<(Option<f64>, String, Option<String>)> = conn
                .query_row(
                    "SELECT normalized_value, status, settles_on
                     FROM performance_observations
                     WHERE tenant_id = ?1 AND ad_id = ?2 AND scope_id = ?3
                       AND source_table = 'secondary_reports'
                       AND reported_on <= ?4
                     ORDER BY reported_on DESC LIMIT 1",
                    params![tenant_id, alloc.ad_id, alloc.scope_id, as_of_date],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();

            if let Some((val_opt, status, settles_on)) = sec_obs {
                match (val_opt, status.as_str()) {
                    (Some(val), "confirmed") => {
                        let passed = match sec_op.as_str() {
                            "<=" => val <= sec_limit + 1e-6,
                            ">=" => val >= sec_limit - 1e-6,
                            _ => false,
                        };
                        if !passed {
                            valid = false;
                        }
                        checks.push(ConstraintValidationResult {
                            constraint_name: format!("{}_{}_{}", sec_metric, alloc.ad_id, alloc.scope_id),
                            constraint_type: "secondary_metric".into(),
                            operator: Some(sec_op.clone()),
                            threshold_value: Some(sec_limit),
                            observed_value: Some(val),
                            passed: Some(passed),
                            status: if passed { "passed" } else { "failed" }.into(),
                            detail: format!(
                                "{} for {} in {} is {:.2}% (limit {} {:.2}%)",
                                sec_metric, alloc.ad_id, alloc.scope_id, val, sec_op, sec_limit
                            ),
                        });
                    }
                    _ => {
                        valid = false;
                        checks.push(ConstraintValidationResult {
                            constraint_name: format!("{}_{}_{}", sec_metric, alloc.ad_id, alloc.scope_id),
                            constraint_type: "secondary_metric".into(),
                            operator: Some(sec_op.clone()),
                            threshold_value: Some(sec_limit),
                            observed_value: None,
                            passed: None,
                            status: "pending".into(),
                            detail: format!(
                                "{} for {} in {} is {} at cutoff {}{}",
                                sec_metric,
                                alloc.ad_id,
                                alloc.scope_id,
                                status,
                                as_of_date,
                                settles_on
                                    .map(|s| format!(" (settles {s})"))
                                    .unwrap_or_default()
                            ),
                        });
                    }
                }
            }
        }
    }

    // Check scope spend caps
    for (scope_id, scope_sum) in scope_totals {
        if let Ok(Some(max_spend)) = conn.query_row(
            "SELECT max_spend_usd FROM case_scopes WHERE tenant_id = ?1 AND scope_id = ?2",
            params![tenant_id, scope_id],
            |r| r.get::<_, Option<f64>>(0),
        ) {
            let passed = scope_sum <= max_spend + 1e-6;
            if !passed {
                valid = false;
            }
            checks.push(ConstraintValidationResult {
                constraint_name: format!("scope_cap_{scope_id}"),
                constraint_type: "scope_cap".into(),
                operator: Some("<=".into()),
                threshold_value: Some(max_spend),
                observed_value: Some(scope_sum),
                passed: Some(passed),
                status: if passed { "passed" } else { "failed" }.into(),
                detail: format!("Scope {scope_id} allocation ${scope_sum:.2} vs cap ${max_spend:.2}"),
            });
        }
    }

    // Total budget check
    let budget_passed = total_allocated <= budget_usd + 1e-6;
    if !budget_passed {
        valid = false;
    }
    checks.push(ConstraintValidationResult {
        constraint_name: "request_total_budget".into(),
        constraint_type: "budget_cap".into(),
        operator: Some("<=".into()),
        threshold_value: Some(budget_usd),
        observed_value: Some(total_allocated),
        passed: Some(budget_passed),
        status: if budget_passed { "passed" } else { "failed" }.into(),
        detail: format!("Allocated ${total_allocated:.2} of ${budget_usd:.2} budget"),
    });

    Ok(ValidationReport {
        valid,
        total_allocated_usd: (total_allocated * 100.0).round() / 100.0,
        budget_usd,
        unallocated_budget_usd: ((budget_usd - total_allocated).max(0.0) * 100.0).round() / 100.0,
        checks,
    })
}

pub fn review_decision(
    conn: &mut Connection,
    tenant_id: &str,
    case_id: &str,
    req: &ReviewRequest,
) -> Result<String, DecisionError> {
    let target_status = DecisionStatus::from_str(&req.action)
        .ok_or_else(|| DecisionError::Validation(format!("unsupported review action: {}", req.action)))?;
    if !matches!(
        target_status,
        DecisionStatus::Approved | DecisionStatus::Rejected | DecisionStatus::Modified
    ) {
        return Err(DecisionError::Validation(
            "review action must be approved, rejected, or modified".into(),
        ));
    }
    if target_status == DecisionStatus::Rejected
        && req.reason_text.as_deref().unwrap_or("").trim().is_empty()
        && req.reason_code.as_deref().unwrap_or("").trim().is_empty()
    {
        return Err(DecisionError::Validation(
            "rejection requires a reason_code or reason_text".into(),
        ));
    }

    // Load latest decision version for case
    let (
        latest_id,
        campaign_id,
        version_number,
        snapshot_id,
        model_version,
        category,
        current_status_str,
        summary,
        situation_summary,
        rationale,
        unallocated_usd,
        metrics_json,
        creative_json,
        comparisons_json,
    ): (
        String,
        String,
        i64,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        f64,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT decision_id, campaign_id, version_number, snapshot_id, model_version, category,
                    status, summary, situation_summary, rationale, unallocated_budget_usd,
                    decision_metrics_json, creative_recommendations, comparisons
             FROM decision_records
             WHERE tenant_id = ?1 AND case_id = ?2
             ORDER BY version_number DESC LIMIT 1",
            params![tenant_id, case_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                ))
            },
        )
        .map_err(|_| DecisionError::NotFound(case_id.to_string()))?;

    let from_status = DecisionStatus::from_str(&current_status_str).ok_or_else(|| {
        DecisionError::Validation(format!("corrupt status {current_status_str}"))
    })?;
    if !can_transition(&from_status, &target_status) {
        return Err(DecisionError::InvalidTransition {
            from: current_status_str,
            to: target_status.as_str().to_string(),
        });
    }

    let reviewer_id = req.reviewer_id.as_deref().unwrap_or("marketing_lead");

    // Append-only versioning: create a new version rather than overwriting historical decisions!
    let new_decision_id = format!("dec_{}", Uuid::new_v4().simple());
    let new_version = version_number + 1;

    let (final_allocs, final_unallocated, validations) = if let Some(ref custom_allocs) = req.allocations {
        let report = validate_allocations(conn, tenant_id, case_id, custom_allocs)?;
        if !report.valid {
            let failed_msgs: Vec<String> = report
                .checks
                .iter()
                .filter(|c| c.passed != Some(true))
                .map(|c| c.detail.clone())
                .collect();
            return Err(DecisionError::ConstraintViolation(failed_msgs.join("; ")));
        }
        (
            custom_allocs.clone(),
            report.unallocated_budget_usd,
            report.checks,
        )
    } else {
        // Carry over allocations from latest_id
        let mut stmt = conn.prepare(
            "SELECT ad_id, scope_id, allocation_usd FROM allocation_records WHERE tenant_id = ?1 AND decision_id = ?2",
        )?;
        let rows = stmt
            .query_map(params![tenant_id, latest_id], |r| {
                Ok(AllocationInput {
                    ad_id: r.get(0)?,
                    scope_id: r.get(1)?,
                    allocation_usd: r.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        (rows, unallocated_usd, vec![])
    };

    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO decision_records (
            decision_id, tenant_id, case_id, campaign_id, version_number, parent_decision_id,
            snapshot_id, model_version, category, status, summary, situation_summary,
            rationale, unallocated_budget_usd, decision_metrics_json, creative_recommendations, comparisons
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            new_decision_id,
            tenant_id,
            case_id,
            campaign_id,
            new_version,
            latest_id,
            snapshot_id,
            model_version,
            category,
            target_status.as_str(),
            summary,
            situation_summary,
            rationale,
            final_unallocated,
            metrics_json,
            creative_json,
            comparisons_json,
        ],
    )?;

    for alloc in &final_allocs {
        let alloc_id = format!("alc_{}", Uuid::new_v4().simple());
        tx.execute(
            "INSERT INTO allocation_records (allocation_id, tenant_id, decision_id, ad_id, scope_id, allocation_usd, currency, allocation_kind)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'USD', ?7)",
            params![
                alloc_id,
                tenant_id,
                new_decision_id,
                alloc.ad_id,
                alloc.scope_id,
                alloc.allocation_usd,
                if target_status == DecisionStatus::Approved { "confirmed" } else { "recommended" }
            ],
        )?;
    }

    for check in &validations {
        let vid = format!("val_{}", Uuid::new_v4().simple());
        tx.execute(
            "INSERT INTO constraint_validation_records (
                validation_id, tenant_id, decision_id, constraint_name, constraint_type,
                operator, threshold_value, observed_value, passed, status, detail
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                vid,
                tenant_id,
                new_decision_id,
                check.constraint_name,
                check.constraint_type,
                check.operator,
                check.threshold_value,
                check.observed_value,
                check.passed.map(|b| if b { 1 } else { 0 }),
                check.status,
                check.detail,
            ],
        )?;
    }

    let fb_id = format!("fb_{}", Uuid::new_v4().simple());
    tx.execute(
        "INSERT INTO approval_feedback (feedback_id, tenant_id, decision_id, reviewer_id, action, reason_code, reason_text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            fb_id,
            tenant_id,
            new_decision_id,
            reviewer_id,
            target_status.as_str(),
            req.reason_code,
            req.reason_text,
        ],
    )?;

    let event_type = match target_status {
        DecisionStatus::Approved => "decision_approved",
        DecisionStatus::Rejected => "decision_rejected",
        DecisionStatus::Modified => "decision_modified",
        _ => "evidence_reviewed",
    };

    let audit_id = format!("aud_{}", Uuid::new_v4().simple());
    tx.execute(
        "INSERT INTO decision_audit_records (
            audit_id, tenant_id, decision_id, case_id, from_status, to_status,
            actor_id, actor_role, event_type, notes
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'marketing_manager', ?8, ?9)",
        params![
            audit_id,
            tenant_id,
            new_decision_id,
            case_id,
            current_status_str,
            target_status.as_str(),
            reviewer_id,
            event_type,
            req.reason_text.clone().or_else(|| req.reason_code.clone()),
        ],
    )?;

    tx.commit()?;
    Ok(new_decision_id)
}

pub fn transition_status_with_outcome(
    conn: &mut Connection,
    tenant_id: &str,
    case_id: &str,
    outcome: Option<&OutcomeInput>,
    to_status: DecisionStatus,
    actor_id: &str,
    notes: Option<String>,
) -> Result<String, DecisionError> {
    let (latest_id, campaign_id, version_number, snapshot_id, model_version, category, current_status_str, summary, situation_summary, rationale, unallocated_usd, metrics_json, creative_json, comparisons_json): (
        String, String, i64, String, String, String, String, String, String, String, f64, String, String, String
    ) = conn
        .query_row(
            "SELECT decision_id, campaign_id, version_number, snapshot_id, model_version, category,
                    status, summary, situation_summary, rationale, unallocated_budget_usd,
                    decision_metrics_json, creative_recommendations, comparisons
             FROM decision_records
             WHERE tenant_id = ?1 AND case_id = ?2
             ORDER BY version_number DESC LIMIT 1",
            params![tenant_id, case_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?, r.get(12)?, r.get(13)?)),
        )
        .map_err(|_| DecisionError::NotFound(case_id.to_string()))?;

    let from_status = DecisionStatus::from_str(&current_status_str)
        .ok_or_else(|| DecisionError::Validation(format!("corrupt status {current_status_str}")))?;
    if !can_transition(&from_status, &to_status) {
        return Err(DecisionError::InvalidTransition {
            from: current_status_str,
            to: to_status.as_str().to_string(),
        });
    }

    let new_decision_id = format!("dec_{}", Uuid::new_v4().simple());
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO decision_records (
            decision_id, tenant_id, case_id, campaign_id, version_number, parent_decision_id,
            snapshot_id, model_version, category, status, summary, situation_summary,
            rationale, unallocated_budget_usd, decision_metrics_json, creative_recommendations, comparisons
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            new_decision_id, tenant_id, case_id, campaign_id, version_number + 1, latest_id,
            snapshot_id, model_version, category, to_status.as_str(), summary, situation_summary,
            rationale, unallocated_usd, metrics_json, creative_json, comparisons_json
        ],
    )?;

    // Copy allocations
    {
        let mut stmt = tx.prepare("SELECT ad_id, scope_id, allocation_usd, currency, allocation_kind FROM allocation_records WHERE tenant_id = ?1 AND decision_id = ?2")?;
        let allocs: Vec<(String, String, f64, String, String)> = stmt
            .query_map(params![tenant_id, latest_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (ad_id, scope_id, usd, cur, kind) in allocs {
            let aid = format!("alc_{}", Uuid::new_v4().simple());
            tx.execute(
                "INSERT INTO allocation_records (allocation_id, tenant_id, decision_id, ad_id, scope_id, allocation_usd, currency, allocation_kind) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![aid, tenant_id, new_decision_id, ad_id, scope_id, usd, cur, kind],
            )?;
        }
    }

    if let Some(o) = outcome {
        let (_, _, sec_op, sec_limit): (String, String, String, f64) = tx.query_row(
            "SELECT objective, secondary_metric, secondary_operator, secondary_limit_pct FROM marketing_requests WHERE tenant_id = ?1 AND case_id = ?2",
            params![tenant_id, case_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let met_limit = o.observed_secondary_pct.map(|v| match sec_op.as_str() {
            "<=" => if v <= sec_limit + 1e-6 { 1 } else { 0 },
            ">=" => if v >= sec_limit - 1e-6 { 1 } else { 0 },
            _ => 0,
        });
        let oid = format!("out_{}", Uuid::new_v4().simple());
        tx.execute(
            "INSERT INTO actual_outcome_records (
                actual_outcome_id, tenant_id, decision_id, case_id, observed_spend_usd,
                qualifying_outcomes, observed_primary_value, observed_secondary_pct,
                met_secondary_limit, observation_window_start, observation_window_end, notes
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                oid, tenant_id, new_decision_id, case_id, o.observed_spend_usd,
                o.qualifying_outcomes, o.observed_primary_value, o.observed_secondary_pct,
                met_limit, o.observation_window_start, o.observation_window_end, o.notes
            ],
        )?;
    }

    let event_type = match to_status {
        DecisionStatus::Implemented => "budget_change_confirmed",
        DecisionStatus::OutcomeRecorded => "outcome_recorded",
        DecisionStatus::Evaluated => "decision_evaluated",
        _ => "evidence_reviewed",
    };

    let aud_id = format!("aud_{}", Uuid::new_v4().simple());
    tx.execute(
        "INSERT INTO decision_audit_records (
            audit_id, tenant_id, decision_id, case_id, from_status, to_status,
            actor_id, actor_role, event_type, notes
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'marketing_manager', ?8, ?9)",
        params![aud_id, tenant_id, new_decision_id, case_id, current_status_str, to_status.as_str(), actor_id, event_type, notes],
    )?;

    tx.commit()?;
    Ok(new_decision_id)
}
