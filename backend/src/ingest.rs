use crate::canonical::{ImportErrorRecord, ImportReport};
use crate::decisions::validate_allocations;
use crate::provenance::{create_or_reuse_snapshot, sha256_hex, EvidenceItemInput};
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum IngestError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("sqlite error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("csv error: {0}")]
    Csv(#[from] csv::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid schema: {0}")]
    Schema(String),
}

pub fn ensure_tenant(conn: &Connection, tenant_id: &str, name: &str) -> Result<(), IngestError> {
    conn.execute(
        "INSERT OR IGNORE INTO tenants (tenant_id, name, slug) VALUES (?1, ?2, ?3)",
        params![tenant_id, name, tenant_id],
    )?;
    Ok(())
}

fn valid_date(s: &str) -> bool {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").is_ok()
}

fn log_import_error(
    conn: &Connection,
    tenant_id: &str,
    batch_id: &str,
    source_table: &str,
    source_row_ref: &str,
    error_code: &str,
    error_message: &str,
    raw_payload: &Value,
    errors: &mut Vec<ImportErrorRecord>,
) -> Result<(), IngestError> {
    let err_id = format!("err_{}", Uuid::new_v4().simple());
    conn.execute(
        "INSERT INTO import_errors (error_id, tenant_id, batch_id, source_table, source_row_ref, error_code, error_message, raw_payload)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            err_id,
            tenant_id,
            batch_id,
            source_table,
            source_row_ref,
            error_code,
            error_message,
            raw_payload.to_string(),
        ],
    )?;
    errors.push(ImportErrorRecord {
        source_table: source_table.to_string(),
        source_row_ref: source_row_ref.to_string(),
        error_code: error_code.to_string(),
        error_message: error_message.to_string(),
        raw_payload: raw_payload.clone(),
    });
    Ok(())
}

pub fn ingest_csv_requests(
    conn: &mut Connection,
    tenant_id: &str,
    source_name: &str,
    csv_data: &str,
    dataset_split: &str,
) -> Result<ImportReport, IngestError> {
    ensure_tenant(conn, tenant_id, tenant_id)?;
    let content_sha = sha256_hex(csv_data.as_bytes());

    if let Ok((existing_batch, total, accepted, dups, errs)) = conn.query_row(
        "SELECT batch_id, total_records, accepted_records, duplicate_records, error_records
         FROM raw_ingestion_batches WHERE tenant_id = ?1 AND source_name = ?2 AND content_sha256 = ?3",
        params![tenant_id, source_name, content_sha],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?)),
    ) {
        return Ok(ImportReport {
            batch_id: existing_batch,
            status: "duplicate_batch_skipped".into(),
            total_records: total as usize,
            accepted_records: accepted as usize,
            duplicate_records: (dups + total) as usize,
            error_records: errs as usize,
            errors: vec![],
        });
    }

    let batch_id = format!("bat_{}", Uuid::new_v4().simple());
    conn.execute(
        "INSERT INTO raw_ingestion_batches (batch_id, tenant_id, source_name, source_format, content_sha256, status)
         VALUES (?1, ?2, ?3, 'csv', ?4, 'running')",
        params![batch_id, tenant_id, source_name, content_sha],
    )?;

    let mut reader = csv::ReaderBuilder::new().from_reader(csv_data.as_bytes());
    let headers: Vec<String> = reader.headers()?.iter().map(|s| s.to_string()).collect();
    let required = [
        "case_id",
        "campaign_id",
        "question",
        "as_of",
        "decision_deadline",
        "budget_usd",
        "objective",
        "success_event",
        "secondary_metric",
        "secondary_operator",
        "secondary_limit_pct",
    ];
    for req_col in required {
        if !headers.iter().any(|h| h == req_col) {
            return Err(IngestError::Schema(format!(
                "Missing required CSV column: {req_col}"
            )));
        }
    }

    let col_idx: HashMap<String, usize> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| (h.clone(), i))
        .collect();

    let mut total = 0usize;
    let mut accepted = 0usize;
    let mut duplicates = 0usize;
    let mut error_count = 0usize;
    let mut errors = Vec::new();
    let mut seen_case_ids: HashSet<String> = HashSet::new();

    for (row_num, rec_res) in reader.records().enumerate() {
        total += 1;
        let rec = rec_res?;
        let get_col = |name: &str| -> String {
            col_idx
                .get(name)
                .and_then(|&i| rec.get(i))
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let raw_json = json!({
            "case_id": get_col("case_id"),
            "campaign_id": get_col("campaign_id"),
            "question": get_col("question"),
            "as_of": get_col("as_of"),
            "decision_deadline": get_col("decision_deadline"),
            "budget_usd": get_col("budget_usd"),
            "objective": get_col("objective"),
            "success_event": get_col("success_event"),
            "secondary_metric": get_col("secondary_metric"),
            "secondary_operator": get_col("secondary_operator"),
            "secondary_limit_pct": get_col("secondary_limit_pct"),
            "currency": get_col("currency"),
        });
        let case_id = get_col("case_id");
        let campaign_id = get_col("campaign_id");
        let question = get_col("question");
        let as_of = get_col("as_of");
        let deadline = get_col("decision_deadline");
        let objective = get_col("objective");
        let success_event = get_col("success_event");
        let sec_metric = get_col("secondary_metric");
        let sec_op = get_col("secondary_operator");
        let currency = {
            let c = get_col("currency");
            if c.is_empty() { "USD".to_string() } else { c }
        };

        if case_id.is_empty() || campaign_id.is_empty() || question.is_empty() {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &format!("row_{}", row_num + 1),
                "MISSING_REQUIRED_FIELD",
                "case_id, campaign_id, and question are required",
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        if !seen_case_ids.insert(case_id.clone()) {
            duplicates += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "DUPLICATE_IN_BATCH",
                &format!("Duplicate case_id {case_id} in CSV batch"),
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        let budget_usd: f64 = match get_col("budget_usd").parse() {
            Ok(v) if v >= 0.0 => v,
            _ => {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "marketing_requests",
                    &case_id,
                    "INVALID_TYPE_BUDGET",
                    "budget_usd must be a non-negative number",
                    &raw_json,
                    &mut errors,
                )?;
                continue;
            }
        };

        let sec_limit_pct: f64 = match get_col("secondary_limit_pct").parse() {
            Ok(v) if (0.0..=100.0).contains(&v) => v,
            _ => {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "marketing_requests",
                    &case_id,
                    "INVALID_METRIC_LIMIT",
                    "secondary_limit_pct must be between 0 and 100",
                    &raw_json,
                    &mut errors,
                )?;
                continue;
            }
        };

        if !valid_date(&as_of) || !valid_date(&deadline) {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "INVALID_REPORTING_DATE",
                "as_of and decision_deadline must be valid YYYY-MM-DD dates",
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        if !matches!(objective.as_str(), "cost_per_outcome" | "net_value" | "max_confirmed_outcomes") {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "INVALID_OBJECTIVE",
                &format!("Unsupported objective: {objective}"),
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        if !matches!(sec_op.as_str(), "<=" | ">=") {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "INVALID_OPERATOR",
                &format!("Unsupported secondary operator: {sec_op}"),
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        // Referential integrity + currency compatibility check
        let camp_currency: Option<String> = conn
            .query_row(
                "SELECT currency FROM campaigns WHERE tenant_id = ?1 AND campaign_id = ?2",
                params![tenant_id, campaign_id],
                |r| r.get(0),
            )
            .ok();
        let Some(expected_currency) = camp_currency else {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "REFERENTIAL_INTEGRITY_CAMPAIGN",
                &format!("Referenced campaign {campaign_id} does not exist for tenant {tenant_id}"),
                &raw_json,
                &mut errors,
            )?;
            continue;
        };

        if expected_currency != currency {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "marketing_requests",
                &case_id,
                "CURRENCY_MISMATCH",
                &format!("Request currency {currency} incompatible with campaign currency {expected_currency}"),
                &raw_json,
                &mut errors,
            )?;
            continue;
        }

        // Preserve raw record
        let rec_hash = sha256_hex(raw_json.to_string().as_bytes());
        let inserted_raw = conn.execute(
            "INSERT OR IGNORE INTO raw_records (raw_record_id, tenant_id, batch_id, source_table, source_id, payload, record_hash)
             VALUES (?1, ?2, ?3, 'marketing_requests', ?4, ?5, ?6)",
            params![
                format!("raw_{}", Uuid::new_v4().simple()),
                tenant_id,
                batch_id,
                case_id,
                raw_json.to_string(),
                rec_hash
            ],
        )?;
        if inserted_raw == 0 {
            duplicates += 1;
            continue;
        }

        let outcome_val: Option<f64> = get_col("outcome_value_usd").parse().ok();
        let incentive_val: Option<f64> = get_col("incentive_cost_usd").parse().ok();

        conn.execute(
            "INSERT OR REPLACE INTO marketing_requests (
                case_id, tenant_id, campaign_id, dataset_split, question, as_of_date,
                decision_deadline, budget_usd, currency, objective, success_event,
                outcome_value_usd, incentive_cost_usd, secondary_metric, secondary_operator, secondary_limit_pct
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                case_id, tenant_id, campaign_id, dataset_split, question, as_of, deadline,
                budget_usd, currency, objective, success_event, outcome_val, incentive_val,
                sec_metric, sec_op, sec_limit_pct
            ],
        )?;
        accepted += 1;
    }

    let status = if error_count > 0 {
        "completed_with_errors"
    } else {
        "completed"
    };
    conn.execute(
        "UPDATE raw_ingestion_batches SET total_records = ?1, accepted_records = ?2, duplicate_records = ?3, error_records = ?4, status = ?5, completed_at = datetime('now')
         WHERE batch_id = ?6",
        params![total as i64, accepted as i64, duplicates as i64, error_count as i64, status, batch_id],
    )?;

    Ok(ImportReport {
        batch_id,
        status: status.to_string(),
        total_records: total,
        accepted_records: accepted,
        duplicate_records: duplicates,
        error_records: error_count,
        errors,
    })
}

pub fn ingest_json_observations(
    conn: &mut Connection,
    tenant_id: &str,
    source_name: &str,
    json_data: &str,
) -> Result<ImportReport, IngestError> {
    ensure_tenant(conn, tenant_id, tenant_id)?;
    let content_sha = sha256_hex(json_data.as_bytes());

    if let Ok((existing_batch, total, accepted, dups, errs)) = conn.query_row(
        "SELECT batch_id, total_records, accepted_records, duplicate_records, error_records
         FROM raw_ingestion_batches WHERE tenant_id = ?1 AND source_name = ?2 AND content_sha256 = ?3",
        params![tenant_id, source_name, content_sha],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?)),
    ) {
        return Ok(ImportReport {
            batch_id: existing_batch,
            status: "duplicate_batch_skipped".into(),
            total_records: total as usize,
            accepted_records: accepted as usize,
            duplicate_records: (dups + total) as usize,
            error_records: errs as usize,
            errors: vec![],
        });
    }

    let parsed: Value = serde_json::from_str(json_data)?;
    let items = parsed
        .as_array()
        .ok_or_else(|| IngestError::Schema("JSON observations payload must be an array".into()))?;

    let batch_id = format!("bat_{}", Uuid::new_v4().simple());
    conn.execute(
        "INSERT INTO raw_ingestion_batches (batch_id, tenant_id, source_name, source_format, content_sha256, status)
         VALUES (?1, ?2, ?3, 'json', ?4, 'running')",
        params![batch_id, tenant_id, source_name, content_sha],
    )?;

    let mut total = 0usize;
    let mut accepted = 0usize;
    let mut duplicates = 0usize;
    let mut error_count = 0usize;
    let mut errors = Vec::new();

    for (idx, item) in items.iter().enumerate() {
        total += 1;
        let source_id = item["source_id"].as_str().unwrap_or("").trim().to_string();
        let ad_id = item["ad_id"].as_str().unwrap_or("").trim().to_string();
        let scope_id = item["scope_id"].as_str().unwrap_or("").trim().to_string();
        let metric_key = item["metric_key"].as_str().unwrap_or("").trim().to_string();
        let unit = item["unit"].as_str().unwrap_or("").trim().to_string();
        let reported_on = item["reported_on"].as_str().unwrap_or("").trim().to_string();
        let period_start = item["reporting_period_start"].as_str().unwrap_or(&reported_on).trim().to_string();
        let period_end = item["reporting_period_end"].as_str().unwrap_or(&reported_on).trim().to_string();
        let status = item["status"].as_str().unwrap_or("confirmed").trim().to_string();
        let ref_label = if source_id.is_empty() { format!("idx_{idx}") } else { source_id.clone() };

        if source_id.is_empty() || ad_id.is_empty() || scope_id.is_empty() || metric_key.is_empty() || unit.is_empty() {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "json_observations",
                &ref_label,
                "MISSING_REQUIRED_FIELD",
                "source_id, ad_id, scope_id, metric_key, and unit are required",
                item,
                &mut errors,
            )?;
            continue;
        }

        if !valid_date(&reported_on) || !valid_date(&period_start) || !valid_date(&period_end) || period_start > period_end {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "json_observations",
                &ref_label,
                "INVALID_REPORTING_PERIOD",
                "reporting_period_start, reporting_period_end, and reported_on must be valid dates with start <= end",
                item,
                &mut errors,
            )?;
            continue;
        }

        // Check staleness / future cutoff against case_as_of if provided
        if let Some(as_of) = item["case_as_of_date"].as_str() {
            if valid_date(as_of) && reported_on.as_str() > as_of {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "json_observations",
                    &ref_label,
                    "POST_CUTOFF_OR_STALE_RECORD",
                    &format!("Observation reported_on {reported_on} is after cutoff {as_of}"),
                    item,
                    &mut errors,
                )?;
                continue;
            }
        }
        if let Some(max_age_cutoff) = item["stale_before_date"].as_str() {
            if valid_date(max_age_cutoff) && period_end.as_str() < max_age_cutoff {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "json_observations",
                    &ref_label,
                    "STALE_OBSERVATION",
                    &format!("Observation period_end {period_end} predates staleness threshold {max_age_cutoff}"),
                    item,
                    &mut errors,
                )?;
                continue;
            }
        }

        // Referential checks
        let ad_ok: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM ads WHERE tenant_id = ?1 AND ad_id = ?2)",
                params![tenant_id, ad_id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        let scope_ok: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM case_scopes WHERE tenant_id = ?1 AND scope_id = ?2)",
                params![tenant_id, scope_id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !ad_ok || !scope_ok {
            error_count += 1;
            log_import_error(
                conn,
                tenant_id,
                &batch_id,
                "json_observations",
                &ref_label,
                "REFERENTIAL_INTEGRITY",
                &format!("Unknown ad_id ({ad_id}) or scope_id ({scope_id})"),
                item,
                &mut errors,
            )?;
            continue;
        }

        // Metric validation & attribution check
        let raw_val = item["raw_value"].as_f64();
        if let Some(v) = raw_val {
            if !v.is_finite() || v < 0.0 || (unit == "percent" && v > 100.0) {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "json_observations",
                    &ref_label,
                    "INVALID_METRIC_VALUE",
                    &format!("Metric value {v} out of bounds for unit {unit}"),
                    item,
                    &mut errors,
                )?;
                continue;
            }
        }

        if let Some(obs_cur) = item["currency"].as_str() {
            if obs_cur != "USD" {
                error_count += 1;
                log_import_error(
                    conn,
                    tenant_id,
                    &batch_id,
                    "json_observations",
                    &ref_label,
                    "CURRENCY_MISMATCH",
                    &format!("Currency {obs_cur} incompatible with canonical USD"),
                    item,
                    &mut errors,
                )?;
                continue;
            }
        }

        if let Some(obs_attr) = item["attribution_window_days"].as_i64() {
            if let Ok(Some(expected_attr)) = conn.query_row(
                "SELECT attribution_window_days FROM metric_definitions WHERE tenant_id = ?1 AND metric_key = ?2",
                params![tenant_id, metric_key],
                |r| r.get::<_, Option<i64>>(0),
            ) {
                if obs_attr != expected_attr {
                    error_count += 1;
                    log_import_error(
                        conn,
                        tenant_id,
                        &batch_id,
                        "json_observations",
                        &ref_label,
                        "ATTRIBUTION_MISMATCH",
                        &format!("Observation attribution window {obs_attr}d mismatches metric definition {expected_attr}d"),
                        item,
                        &mut errors,
                    )?;
                    continue;
                }
            }
        }

        let rec_hash = sha256_hex(item.to_string().as_bytes());
        let inserted_raw = conn.execute(
            "INSERT OR IGNORE INTO raw_records (raw_record_id, tenant_id, batch_id, source_table, source_id, payload, record_hash)
             VALUES (?1, ?2, ?3, 'json_observations', ?4, ?5, ?6)",
            params![
                format!("raw_{}", Uuid::new_v4().simple()),
                tenant_id,
                batch_id,
                source_id,
                item.to_string(),
                rec_hash
            ],
        )?;
        if inserted_raw == 0 {
            duplicates += 1;
            continue;
        }

        let obs_id = format!("obs_{}", sha256_hex(format!("{tenant_id}:json:{source_id}").as_bytes())[..16].to_string());
        let norm_val = item["normalized_value"].as_f64().or(raw_val);
        conn.execute(
            "INSERT OR REPLACE INTO performance_observations (
                observation_id, tenant_id, source_table, source_id, ad_id, scope_id,
                delivery_id, metric_key, raw_value, normalized_value, numerator, denominator,
                unit, currency, attribution_window_days, reporting_period_start, reporting_period_end,
                reported_on, settles_on, status, measurement_definition, raw_payload
            ) VALUES (?1, ?2, 'json_observations', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
            params![
                obs_id,
                tenant_id,
                source_id,
                ad_id,
                scope_id,
                item["delivery_id"].as_str(),
                metric_key,
                raw_val,
                norm_val,
                item["numerator"].as_f64(),
                item["denominator"].as_f64(),
                unit,
                item["currency"].as_str(),
                item["attribution_window_days"].as_i64(),
                period_start,
                period_end,
                reported_on,
                item["settles_on"].as_str(),
                status,
                item["measurement_definition"].as_str(),
                item.to_string()
            ],
        )?;
        accepted += 1;
    }

    let status = if error_count > 0 { "completed_with_errors" } else { "completed" };
    conn.execute(
        "UPDATE raw_ingestion_batches SET total_records = ?1, accepted_records = ?2, duplicate_records = ?3, error_records = ?4, status = ?5, completed_at = datetime('now')
         WHERE batch_id = ?6",
        params![total as i64, accepted as i64, duplicates as i64, error_count as i64, status, batch_id],
    )?;

    Ok(ImportReport {
        batch_id,
        status: status.to_string(),
        total_records: total,
        accepted_records: accepted,
        duplicate_records: duplicates,
        error_records: error_count,
        errors,
    })
}

fn parse_brief_markdown(md: &str, file_name: &str) -> (String, String, String, String, String, Option<f64>, Option<f64>, Option<String>) {
    let lines: Vec<&str> = md.lines().map(|l| l.trim()).collect();
    let title = lines
        .iter()
        .find(|l| l.starts_with("# "))
        .map(|l| l.trim_start_matches("# ").trim().to_string())
        .unwrap_or_else(|| file_name.trim_end_matches(".md").to_string());
    let brand = title.split('·').next().unwrap_or(&title).trim().to_string();
    let campaign_id = lines
        .iter()
        .find(|l| l.contains("Campaign ID") && l.contains('`'))
        .and_then(|l| l.split('`').nth(1))
        .unwrap_or("")
        .to_string();

    let mut section = "";
    let mut about_lines = Vec::new();
    let mut primary_metric = String::new();
    let mut qualifying = String::new();
    let mut total_budget: Option<f64> = None;
    let mut testing_allowance: Option<f64> = None;
    let mut deadline_rule: Option<String> = None;

    for l in &lines {
        if l.starts_with("## ") {
            section = l.trim_start_matches("## ").trim();
            continue;
        }
        if l.is_empty() {
            continue;
        }
        if section.eq_ignore_ascii_case("What the campaign is about") {
            about_lines.push(*l);
        } else if l.contains("**Primary metric**") {
            primary_metric = l.replace("- **Primary metric**", "").trim().to_string();
        } else if l.contains("**Qualifying outcome**") {
            qualifying = l.replace("- **Qualifying outcome**", "").trim().to_string();
        } else if l.contains("**Total budget**") {
            let num_str: String = l.chars().filter(|c| c.is_ascii_digit() || *c == '.').collect();
            total_budget = num_str.trim_end_matches('.').parse().ok();
        } else if l.contains("**Testing allowance**") {
            let num_str: String = l.chars().filter(|c| c.is_ascii_digit() || *c == '.').collect();
            testing_allowance = num_str.trim_end_matches('.').parse().ok();
        } else if l.contains("**Decision deadline**") {
            deadline_rule = Some(l.replace("- **Decision deadline**", "").trim().to_string());
        }
    }

    (
        campaign_id,
        title,
        brand,
        about_lines.join(" "),
        primary_metric,
        total_budget,
        testing_allowance,
        deadline_rule.or(if qualifying.is_empty() { None } else { Some(qualifying.clone()) }),
    )
}

pub fn ingest_hackerrank_dataset(
    conn: &mut Connection,
    tenant_id: &str,
    dataset_dir: &Path,
) -> Result<ImportReport, IngestError> {
    ensure_tenant(conn, tenant_id, "MarketMind Agency Workspace")?;
    let mut total_accepted = 0usize;

    // 1. Campaign briefs (30 briefs -> clients + campaigns)
    let briefs_dir = dataset_dir.join("campaign_briefs");
    if briefs_dir.exists() {
        for entry in fs::read_dir(&briefs_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let file_name = path.file_name().unwrap().to_string_lossy().to_string();
            let md = fs::read_to_string(&path)?;
            let (cid, title, brand, about, primary_metric, budget, testing, deadline_rule) =
                parse_brief_markdown(&md, &file_name);
            if cid.is_empty() {
                continue;
            }
            let client_id = format!("client_{}", file_name.trim_end_matches(".md"));
            conn.execute(
                "INSERT OR IGNORE INTO clients (client_id, tenant_id, name, industry, default_currency)
                 VALUES (?1, ?2, ?3, 'Marketing Client', 'USD')",
                params![client_id, tenant_id, brand],
            )?;
            let qual = md
                .lines()
                .find(|l| l.contains("**Qualifying outcome**"))
                .map(|l| l.replace("- **Qualifying outcome**", "").trim().to_string())
                .unwrap_or_default();
            conn.execute(
                "INSERT OR REPLACE INTO campaigns (
                    campaign_id, tenant_id, client_id, title, brand, brief_summary, brief_markdown,
                    objective_summary, qualifying_outcome_definition, total_budget_usd, testing_allowance_usd,
                    currency, decision_deadline_rule, source_file
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'USD', ?12, ?13)",
                params![
                    cid, tenant_id, client_id, title, brand, about, md, primary_metric, qual,
                    budget, testing, deadline_rule, format!("campaign_briefs/{file_name}")
                ],
            )?;
            total_accepted += 1;
        }
    }

    // 2. Ads & Creative Versions from ads.sqlite
    let ads_db = Connection::open(dataset_dir.join("ads.sqlite"))?;
    {
        let mut stmt = ads_db.prepare("SELECT ad_id, campaign_id, ad_copy, cta, media_path, ad_source, brand FROM ads")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })?;
        for row in rows {
            let (ad_id, campaign_id, ad_copy, cta, media_path, ad_source, brand) = row?;
            let paths: Vec<String> = media_path
                .lines()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let media_type = if paths.is_empty() {
                "text_only"
            } else if paths.len() > 1 {
                "carousel"
            } else if paths[0].ends_with(".mp4") {
                "video"
            } else {
                "image"
            };
            conn.execute(
                "INSERT OR REPLACE INTO ads (ad_id, tenant_id, campaign_id, ad_source, brand, cta_label)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![ad_id, tenant_id, campaign_id, ad_source, brand, cta],
            )?;
            let chash = sha256_hex(format!("{ad_id}|{ad_copy:?}|{cta:?}|{paths:?}").as_bytes());
            conn.execute(
                "INSERT OR IGNORE INTO creative_versions (
                    creative_version_id, tenant_id, ad_id, version_number, ad_copy, cta_label,
                    media_type, media_paths, creative_tags, content_hash
                ) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, '[]', ?8)",
                params![
                    format!("cv_{ad_id}_v1"),
                    tenant_id,
                    ad_id,
                    ad_copy,
                    cta,
                    media_type,
                    serde_json::to_string(&paths)?,
                    chash
                ],
            )?;
            total_accepted += 1;
        }
    }

    // 3. Marketing requests (sample + scored)
    let sample_csv = fs::read_to_string(dataset_dir.join("sample_marketing_requests.csv"))?;
    let rep1 = ingest_csv_requests(conn, tenant_id, "sample_marketing_requests.csv", &sample_csv, "sample")?;
    total_accepted += rep1.accepted_records;

    let scored_csv = fs::read_to_string(dataset_dir.join("marketing_requests.csv"))?;
    let rep2 = ingest_csv_requests(conn, tenant_id, "marketing_requests.csv", &scored_csv, "scored")?;
    total_accepted += rep2.accepted_records;

    // 4. Case Scopes & Canonical Markets from case_scopes.sqlite
    let scopes_db = Connection::open(dataset_dir.join("case_scopes.sqlite"))?;
    {
        let mut stmt = scopes_db.prepare(
            "SELECT scope_id, case_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend_usd FROM case_scopes",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, Option<i64>>(11)?,
                r.get::<_, Option<f64>>(12)?,
            ))
        })?;
        for row in rows {
            let (scope_id, case_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend) = row?;
            let market_key = format!(
                "{}|{}|{}|{}|{}|{}",
                country,
                region.as_deref().unwrap_or(""),
                platform,
                channel,
                language.as_deref().unwrap_or(""),
                audience
            );
            let market_id = format!("mkt_{}", &sha256_hex(market_key.as_bytes())[..12]);
            conn.execute(
                "INSERT OR IGNORE INTO markets (market_id, tenant_id, country_code, region_name, language_code, platform, channel, device, os, age_band, audience_description)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![market_id, tenant_id, country, region, language, platform, channel, device, os, age_band, audience],
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO case_scopes (scope_id, tenant_id, case_id, market_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend_usd)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![scope_id, tenant_id, case_id, market_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend],
            )?;
            total_accepted += 1;
        }
    }

    // 5. Deliveries
    let del_db = Connection::open(dataset_dir.join("delivery_report.sqlite"))?;
    let mut delivery_map: HashMap<String, (String, String, String, f64)> = HashMap::new();
    {
        let mut stmt = del_db.prepare("SELECT delivery_id, scope_id, delivery_date, impressions, clicks, interactions, video_starts, spend_usd, ad_id FROM delivery_report")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, Option<i64>>(5)?,
                r.get::<_, Option<i64>>(6)?,
                r.get::<_, f64>(7)?,
                r.get::<_, String>(8)?,
            ))
        })?;
        for row in rows {
            let (delivery_id, scope_id, delivery_date, impressions, clicks, interactions, video_starts, spend_usd, ad_id) = row?;
            delivery_map.insert(delivery_id.clone(), (scope_id.clone(), ad_id.clone(), delivery_date.clone(), spend_usd));
            conn.execute(
                "INSERT OR REPLACE INTO raw_deliveries (delivery_id, tenant_id, scope_id, ad_id, delivery_date, impressions, clicks, interactions, video_starts, spend_usd)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![delivery_id, tenant_id, scope_id, ad_id, delivery_date, impressions, clicks, interactions, video_starts, spend_usd],
            )?;
            let obs_id = format!("obs_del_{delivery_id}");
            let payload = json!({
                "delivery_id": delivery_id, "scope_id": scope_id, "ad_id": ad_id,
                "delivery_date": delivery_date, "impressions": impressions,
                "clicks": clicks, "interactions": interactions,
                "video_starts": video_starts, "spend_usd": spend_usd
            });
            conn.execute(
                "INSERT OR IGNORE INTO performance_observations (
                    observation_id, tenant_id, source_table, source_id, ad_id, scope_id,
                    delivery_id, metric_key, raw_value, normalized_value, numerator, denominator,
                    unit, currency, reporting_period_start, reporting_period_end, reported_on,
                    status, raw_payload
                ) VALUES (?1, ?2, 'delivery_report', ?3, ?4, ?5, ?6, 'spend_usd', ?7, ?7, ?7, ?8, 'USD', 'USD', ?9, ?9, ?9, 'confirmed', ?10)",
                params![obs_id, tenant_id, delivery_id, ad_id, scope_id, delivery_id, spend_usd, impressions as f64, delivery_date, payload.to_string()],
            )?;
            total_accepted += 1;
        }
    }

    // 6. Outcome reports
    let out_db = Connection::open(dataset_dir.join("outcome_reports.sqlite"))?;
    {
        let mut stmt = out_db.prepare("SELECT report_id, delivery_id, event, stage, count, reported_on, settles_on, measurement_definition FROM outcome_reports")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?;
        for row in rows {
            let (report_id, delivery_id, event, stage, count, reported_on, settles_on, meas_def) = row?;
            if let Some((scope_id, ad_id, delivery_date, spend_usd)) = delivery_map.get(&delivery_id) {
                let status = if count.is_none() || settles_on.is_some() { "pending" } else { "confirmed" };
                let count_f = count.map(|c| c as f64);
                let cpo = count.and_then(|c| if c > 0 { Some((spend_usd / c as f64 * 100.0).round() / 100.0) } else { None });
                let obs_id = format!("obs_out_{report_id}");
                let payload = json!({
                    "report_id": report_id, "delivery_id": delivery_id, "event": event,
                    "stage": stage, "count": count, "reported_on": reported_on,
                    "settles_on": settles_on, "measurement_definition": meas_def
                });
                conn.execute(
                    "INSERT OR IGNORE INTO metric_definitions (metric_key, tenant_id, platform, display_name, unit, numerator_definition, denominator_definition, currency, description)
                     VALUES (?1, ?2, 'canonical', ?1, 'count', ?3, 'delivery spend', 'USD', ?4)",
                    params![event, tenant_id, meas_def.as_deref().unwrap_or(&event), format!("Stage: {stage}")],
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO performance_observations (
                        observation_id, tenant_id, source_table, source_id, ad_id, scope_id,
                        delivery_id, metric_key, raw_value, normalized_value, numerator, denominator,
                        unit, currency, reporting_period_start, reporting_period_end, reported_on,
                        settles_on, status, measurement_definition, raw_payload
                    ) VALUES (?1, ?2, 'outcome_reports', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?8, ?10, 'count', 'USD', ?11, ?12, ?12, ?13, ?14, ?15, ?16)",
                    params![
                        obs_id, tenant_id, report_id, ad_id, scope_id, delivery_id, event,
                        count_f, cpo.or(count_f), spend_usd, delivery_date, reported_on,
                        settles_on, status, meas_def, payload.to_string()
                    ],
                )?;
                total_accepted += 1;
            }
        }
    }

    // 7. Secondary reports
    let sec_db = Connection::open(dataset_dir.join("secondary_reports.sqlite"))?;
    {
        let mut stmt = sec_db.prepare("SELECT report_id, delivery_id, metric, numerator, denominator, window_days, reported_on, settles_on FROM secondary_reports")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?;
        for row in rows {
            let (report_id, delivery_id, metric, numerator, denominator, window_days, reported_on, settles_on) = row?;
            if let Some((scope_id, ad_id, delivery_date, _)) = delivery_map.get(&delivery_id) {
                let pct = match (numerator, denominator) {
                    (Some(n), Some(d)) if d > 0 => Some(((n as f64 / d as f64) * 10000.0).round() / 100.0),
                    _ => None,
                };
                let status = if pct.is_some() && settles_on.is_none() {
                    "confirmed"
                } else if settles_on.is_some() {
                    "pending"
                } else {
                    "unavailable"
                };
                let obs_id = format!("obs_sec_{report_id}");
                let payload = json!({
                    "report_id": report_id, "delivery_id": delivery_id, "metric": metric,
                    "numerator": numerator, "denominator": denominator, "window_days": window_days,
                    "reported_on": reported_on, "settles_on": settles_on
                });
                conn.execute(
                    "INSERT OR IGNORE INTO metric_definitions (metric_key, tenant_id, platform, display_name, unit, numerator_definition, denominator_definition, attribution_window_days, description)
                     VALUES (?1, ?2, 'canonical', ?1, 'percent', ?3, 'reviewed cohort denominator', ?4, 'Secondary constraint metric')",
                    params![metric, tenant_id, metric, window_days],
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO performance_observations (
                        observation_id, tenant_id, source_table, source_id, ad_id, scope_id,
                        delivery_id, metric_key, raw_value, normalized_value, numerator, denominator,
                        unit, attribution_window_days, reporting_period_start, reporting_period_end,
                        reported_on, settles_on, status, raw_payload
                    ) VALUES (?1, ?2, 'secondary_reports', ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, 'percent', ?11, ?12, ?13, ?13, ?14, ?15, ?16)",
                    params![
                        obs_id, tenant_id, report_id, ad_id, scope_id, delivery_id, metric,
                        pct, numerator.map(|v| v as f64), denominator.map(|v| v as f64), window_days,
                        delivery_date, reported_on, settles_on, status, payload.to_string()
                    ],
                )?;
                total_accepted += 1;
            }
        }
    }

    // 8. Ad limits, A/B tests, video segments
    let lim_db = Connection::open(dataset_dir.join("ad_limits.sqlite"))?;
    {
        let mut stmt = lim_db.prepare("SELECT limit_id, scope_id, ad_id, max_spend_usd, remaining_capacity, effective_on, reported_on, reason FROM ad_limits")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<f64>>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?, r.get::<_, String>(7)?))
        })?;
        for row in rows {
            let (lid, sid, aid, max_s, rem_c, eff, rep, reason) = row?;
            conn.execute(
                "INSERT OR REPLACE INTO raw_ad_limits (limit_id, tenant_id, scope_id, ad_id, max_spend_usd, remaining_capacity, effective_on, reported_on, reason)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![lid, tenant_id, sid, aid, max_s, rem_c, eff, rep, reason],
            )?;
        }
    }

    let ab_db = Connection::open(dataset_dir.join("ab_tests.sqlite"))?;
    {
        let mut stmt = ab_db.prepare("SELECT comparison_id, arm_id, delivery_id, assignment_method, changed_element, held_fixed, reported_on FROM ab_tests")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?))
        })?;
        for row in rows {
            let (cid, arm, did, assign, chg, fixed, rep) = row?;
            let id = format!("{cid}_{arm}_{did}");
            conn.execute(
                "INSERT OR IGNORE INTO raw_ab_tests (id, tenant_id, comparison_id, arm_id, delivery_id, assignment_method, changed_element, held_fixed, reported_on)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![id, tenant_id, cid, arm, did, assign, chg, fixed, rep],
            )?;
        }
    }

    let vid_db = Connection::open(dataset_dir.join("video_segment_metrics.sqlite"))?;
    {
        let mut stmt = vid_db.prepare("SELECT segment_report_id, delivery_id, segment_start_ms, segment_end_ms, playbacks_at_start, playbacks_at_end, cta_clicks, reported_on FROM video_segment_metrics")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?, r.get::<_, i64>(5)?, r.get::<_, Option<i64>>(6)?, r.get::<_, String>(7)?))
        })?;
        for row in rows {
            let (srid, did, s_ms, e_ms, p_start, p_end, cta_clicks, rep) = row?;
            conn.execute(
                "INSERT OR REPLACE INTO raw_video_segments (segment_report_id, tenant_id, delivery_id, segment_start_ms, segment_end_ms, playbacks_at_start, playbacks_at_end, cta_clicks, reported_on)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![srid, tenant_id, did, s_ms, e_ms, p_start, p_end, cta_clicks, rep],
            )?;
        }
    }

    // 9. Worked sample plans (sample_output.csv) + root output.csv if present -> Decisions + Provenance + Audits
    let mut output_files = vec![dataset_dir.join("sample_output.csv")];
    if let Some(repo_root) = dataset_dir.parent() {
        let scored_out = repo_root.join("output.csv");
        if scored_out.exists() {
            output_files.push(scored_out);
        }
    }

    for out_path in output_files {
        if !out_path.exists() {
            continue;
        }
        let mut rdr = csv::Reader::from_path(&out_path)?;
        for rec in rdr.records() {
            let rec = rec?;
            let case_id = rec.get(0).unwrap_or("").trim().to_string();
            if case_id.is_empty() {
                continue;
            }
            let already_has_decision: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM decision_records WHERE tenant_id = ?1 AND case_id = ?2)",
                    params![tenant_id, case_id],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if already_has_decision {
                continue;
            }
            let req_meta: Option<(String, String, String, f64)> = conn
                .query_row(
                    "SELECT campaign_id, question, as_of_date, budget_usd FROM marketing_requests WHERE tenant_id = ?1 AND case_id = ?2",
                    params![tenant_id, case_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .ok();
            let Some((campaign_id, question, as_of_date, budget_usd)) = req_meta else {
                continue;
            };

            let allocs_str = rec.get(1).unwrap_or("[]");
            let unallocated_usd: f64 = rec.get(2).unwrap_or("0").parse().unwrap_or(0.0);
            let metrics_str = rec.get(3).unwrap_or("[]");
            let creative_str = rec.get(4).unwrap_or("[]");
            let comparisons_str = rec.get(5).unwrap_or("[]");
            let evidence_str = rec.get(6).unwrap_or("[]");
            let rationale = rec.get(7).unwrap_or("").to_string();

            let allocs_val: Vec<Value> = serde_json::from_str(allocs_str).unwrap_or_default();
            let creative_val: Vec<Value> = serde_json::from_str(creative_str).unwrap_or_default();
            let comparisons_val: Vec<Value> = serde_json::from_str(comparisons_str).unwrap_or_default();
            let evidence_val: Vec<Value> = serde_json::from_str(evidence_str).unwrap_or_default();

            let ev_inputs: Vec<EvidenceItemInput> = evidence_val
                .iter()
                .map(|ev| {
                    let src_id = ev["source_id"].as_str().unwrap_or("unknown").to_string();
                    let src_table = if src_id.starts_with("outcome-report") {
                        "outcome_reports"
                    } else if src_id.starts_with("secondary-report") {
                        "secondary_reports"
                    } else if src_id.starts_with("delivery") {
                        "delivery_report"
                    } else if src_id.starts_with("ab-test") {
                        "ab_tests"
                    } else if src_id.starts_with("ad-limit") {
                        "ad_limits"
                    } else if src_id.starts_with("scope") {
                        "case_scopes"
                    } else if src_id.starts_with("video-segment") {
                        "video_segment_metrics"
                    } else {
                        "marketing_requests"
                    }
                    .to_string();
                    EvidenceItemInput {
                        source_id: src_id,
                        source_table: src_table,
                        original_value: ev.clone(),
                        normalized_value: ev.clone(),
                        transformation: "canonical_cutoff_snapshot".into(),
                        reporting_period_start: None,
                        reporting_period_end: Some(as_of_date.clone()),
                        metric_definition: None,
                        comparison_limitations: None,
                        statistical_method: Some("cohort_ratio_at_cutoff".into()),
                        support_note: ev["detail"].as_str().unwrap_or("").to_string(),
                    }
                })
                .collect();

            let snap = create_or_reuse_snapshot(conn, tenant_id, &case_id, &as_of_date, &ev_inputs)?;
            let category = if allocs_val.is_empty() && unallocated_usd >= budget_usd - 1e-6 && !creative_val.is_empty() {
                "test_new_creative"
            } else if allocs_val.is_empty() && unallocated_usd >= budget_usd - 1e-6 {
                if rationale.to_lowercase().contains("pending") || rationale.to_lowercase().contains("insufficient") {
                    "insufficient_evidence"
                } else {
                    "keep_budget_unallocated"
                }
            } else if allocs_val.len() > 1 {
                "reallocate_budget"
            } else if !creative_val.is_empty() || !comparisons_val.is_empty() {
                "test_new_creative"
            } else if unallocated_usd > 0.0 {
                "monitor_performance"
            } else {
                "increase_budget"
            };

            let decision_id = format!("dec_{}", Uuid::new_v4().simple());
            let summary = if allocs_val.is_empty() {
                format!("Hold ${unallocated_usd:.0} unallocated pending evidence")
            } else {
                format!(
                    "Allocate ${:.0} across {} placement{}",
                    (budget_usd - unallocated_usd).max(0.0),
                    allocs_val.len(),
                    if allocs_val.len() == 1 { "" } else { "s" }
                )
            };

            conn.execute(
                "INSERT INTO decision_records (
                    decision_id, tenant_id, case_id, campaign_id, version_number, snapshot_id,
                    model_version, category, status, summary, situation_summary, rationale,
                    unallocated_budget_usd, decision_metrics_json, creative_recommendations, comparisons
                ) VALUES (?1, ?2, ?3, ?4, 1, ?5, 'orchestrate-plan-v1', ?6, 'pending_review', ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    decision_id, tenant_id, case_id, campaign_id, snap.snapshot_id, category,
                    summary, question, rationale, unallocated_usd, metrics_str, creative_str, comparisons_str
                ],
            )?;

            let mut alloc_inputs = Vec::new();
            for a in &allocs_val {
                let ad_id = a["ad_variant_id"].as_str().unwrap_or("").to_string();
                let scope_id = a["scope"]["scope_id"].as_str().unwrap_or("").to_string();
                let amount = a["allocation_usd"].as_f64().unwrap_or(0.0);
                if !ad_id.is_empty() && !scope_id.is_empty() {
                    conn.execute(
                        "INSERT INTO allocation_records (allocation_id, tenant_id, decision_id, ad_id, scope_id, allocation_usd, currency, allocation_kind)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'USD', 'recommended')",
                        params![format!("alc_{}", Uuid::new_v4().simple()), tenant_id, decision_id, ad_id, scope_id, amount],
                    )?;
                    alloc_inputs.push(crate::canonical::AllocationInput {
                        ad_id,
                        scope_id,
                        allocation_usd: amount,
                    });
                }
            }

            if let Ok(val_report) = validate_allocations(conn, tenant_id, &case_id, &alloc_inputs) {
                for check in val_report.checks {
                    conn.execute(
                        "INSERT INTO constraint_validation_records (
                            validation_id, tenant_id, decision_id, constraint_name, constraint_type,
                            operator, threshold_value, observed_value, passed, status, detail
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![
                            format!("val_{}", Uuid::new_v4().simple()),
                            tenant_id,
                            decision_id,
                            check.constraint_name,
                            check.constraint_type,
                            check.operator,
                            check.threshold_value,
                            check.observed_value,
                            check.passed.map(|b| if b { 1 } else { 0 }),
                            check.status,
                            check.detail
                        ],
                    )?;
                }
            }

            conn.execute(
                "INSERT INTO decision_audit_records (
                    audit_id, tenant_id, decision_id, case_id, from_status, to_status,
                    actor_id, actor_role, event_type, notes
                ) VALUES (?1, ?2, ?3, ?4, 'generated', 'pending_review', 'marketmind_planner', 'planner', 'recommendation_created', ?5)",
                params![format!("aud_{}", Uuid::new_v4().simple()), tenant_id, decision_id, case_id, summary],
            )?;

            total_accepted += 1;
        }
    }

    Ok(ImportReport {
        batch_id: format!("dataset_{}", Uuid::new_v4().simple()),
        status: "completed".into(),
        total_records: total_accepted,
        accepted_records: total_accepted,
        duplicate_records: 0,
        error_records: 0,
        errors: vec![],
    })
}
