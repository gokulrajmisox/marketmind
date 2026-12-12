use crate::canonical::{AllocationInput, DecisionStatus};
use crate::db::DbPool;
use crate::decisions::{
    review_decision, transition_status_with_outcome, validate_allocations, OutcomeInput,
    ReviewRequest,
};
use crate::ingest::{ingest_csv_requests, ingest_json_observations};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use tower_http::cors::CorsLayer;
use tower_http::services::ServeDir;
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    pub db: DbPool,
    pub media_dir: PathBuf,
}

fn tenant_from_headers(headers: &HeaderMap) -> String {
    headers
        .get("x-tenant-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "default".to_string())
}

pub fn router(state: AppState) -> Router {
    let media_service = ServeDir::new(&state.media_dir);
    Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/overview", get(get_overview))
        .route("/api/v1/campaigns", get(list_campaigns))
        .route("/api/v1/campaigns/{id}", get(get_campaign_detail))
        .route("/api/v1/decisions", get(list_decisions))
        .route("/api/v1/decisions/{case_id}", get(get_decision_detail))
        .route("/api/v1/decisions/{case_id}/review", post(post_review_decision))
        .route("/api/v1/decisions/{case_id}/implement", post(post_implement_decision))
        .route("/api/v1/decisions/{case_id}/outcome", post(post_record_outcome))
        .route("/api/v1/budget-planner", get(get_budget_planner))
        .route("/api/v1/budget-planner/validate", post(post_validate_budget))
        .route("/api/v1/evidence", get(list_evidence))
        .route("/api/v1/history", get(list_history))
        .route("/api/v1/ingest", post(post_ingest))
        .nest_service("/api/v1/media", media_service)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn health() -> impl IntoResponse {
    Json(json!({ "status": "ok", "service": "marketmind" }))
}

async fn get_overview(State(state): State<AppState>, headers: HeaderMap) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let data = state.db.with_conn(|conn| {
        let total_campaign_budget: f64 = conn
            .query_row(
                "SELECT COALESCE(SUM(total_budget_usd), 0.0) FROM campaigns WHERE tenant_id = ?1",
                params![tenant],
                |r| r.get(0),
            )
            .unwrap_or(0.0);

        let total_campaigns: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM campaigns WHERE tenant_id = ?1",
                params![tenant],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let total_requests: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM marketing_requests WHERE tenant_id = ?1",
                params![tenant],
                |r| r.get(0),
            )
            .unwrap_or(0);

        // Latest decision per case
        let mut stmt = conn.prepare(
            "SELECT d.decision_id, d.case_id, d.campaign_id, c.brand, d.category, d.status,
                    d.summary, d.unallocated_budget_usd, r.budget_usd, r.as_of_date, r.decision_deadline,
                    r.secondary_metric, r.secondary_operator, r.secondary_limit_pct
             FROM decision_records d
             JOIN (
               SELECT case_id, MAX(version_number) AS max_ver
               FROM decision_records WHERE tenant_id = ?1 GROUP BY case_id
             ) latest ON d.case_id = latest.case_id AND d.version_number = latest.max_ver
             JOIN campaigns c ON c.campaign_id = d.campaign_id AND c.tenant_id = d.tenant_id
             JOIN marketing_requests r ON r.case_id = d.case_id AND r.tenant_id = d.tenant_id
             WHERE d.tenant_id = ?1
             ORDER BY r.decision_deadline ASC, d.case_id ASC",
        )?;

        let mut total_request_budget = 0.0_f64;
        let mut total_unallocated = 0.0_f64;
        let mut pending_count = 0_i64;
        let mut approved_count = 0_i64;
        let mut rejected_count = 0_i64;
        let mut warning_count = 0_i64;
        let mut pending_items = Vec::new();
        let mut warnings = Vec::new();

        let rows = stmt.query_map(params![tenant], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, f64>(7)?,
                r.get::<_, f64>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, f64>(13)?,
            ))
        })?;

        for row in rows {
            let (dec_id, case_id, camp_id, brand, cat, status, summary, unalloc, budget, as_of, deadline, sec_m, sec_op, sec_lim) = row?;
            total_request_budget += budget;
            total_unallocated += unalloc;
            match status.as_str() {
                "pending_review" | "generated" => pending_count += 1,
                "approved" | "implemented" | "outcome_recorded" | "evaluated" => approved_count += 1,
                "rejected" => rejected_count += 1,
                _ => {}
            }
            if pending_items.len() < 8 && matches!(status.as_str(), "pending_review" | "generated") {
                pending_items.push(json!({
                    "decision_id": dec_id,
                    "case_id": case_id,
                    "campaign_id": camp_id,
                    "brand": brand,
                    "category": cat,
                    "status": status,
                    "summary": summary,
                    "budget_usd": budget,
                    "allocated_usd": (budget - unalloc).max(0.0),
                    "unallocated_budget_usd": unalloc,
                    "as_of_date": as_of,
                    "decision_deadline": deadline
                }));
            }
            if unalloc > 0.0 || matches!(cat.as_str(), "insufficient_evidence" | "keep_budget_unallocated") {
                warning_count += 1;
                if warnings.len() < 6 {
                    warnings.push(json!({
                        "case_id": case_id,
                        "brand": brand,
                        "campaign_id": camp_id,
                        "kind": if cat == "insufficient_evidence" { "pending_evidence" } else { "unallocated_reserve" },
                        "message": format!("{brand}: {summary} (guardrail: {sec_m} {sec_op} {sec_lim}%)"),
                        "unallocated_budget_usd": unalloc
                    }));
                }
            }
        }

        // Recent decision activity
        let mut astmt = conn.prepare(
            "SELECT a.audit_id, a.case_id, a.from_status, a.to_status, a.event_type, a.notes, a.created_at, c.brand
             FROM decision_audit_records a
             JOIN marketing_requests r ON r.case_id = a.case_id AND r.tenant_id = a.tenant_id
             JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = a.tenant_id
             WHERE a.tenant_id = ?1
             ORDER BY a.created_at DESC, a.rowid DESC LIMIT 10",
        )?;
        let recent_activity: Vec<Value> = astmt
            .query_map(params![tenant], |r| {
                Ok(json!({
                    "audit_id": r.get::<_, String>(0)?,
                    "case_id": r.get::<_, String>(1)?,
                    "from_status": r.get::<_, Option<String>>(2)?,
                    "to_status": r.get::<_, String>(3)?,
                    "event_type": r.get::<_, String>(4)?,
                    "notes": r.get::<_, Option<String>>(5)?,
                    "created_at": r.get::<_, String>(6)?,
                    "brand": r.get::<_, String>(7)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Campaign health summary (top campaigns by request count & constraint status)
        let mut cstmt = conn.prepare(
            "SELECT c.campaign_id, c.brand, c.title, COALESCE(c.total_budget_usd, 0),
                    COUNT(DISTINCT r.case_id) as req_cnt,
                    COUNT(DISTINCT a.ad_id) as ad_cnt
             FROM campaigns c
             LEFT JOIN marketing_requests r ON r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id
             LEFT JOIN ads a ON a.campaign_id = c.campaign_id AND a.tenant_id = c.tenant_id AND a.ad_source = 'campaign'
             WHERE c.tenant_id = ?1
             GROUP BY c.campaign_id
             ORDER BY c.campaign_id ASC LIMIT 12",
        )?;
        let campaign_health: Vec<Value> = cstmt
            .query_map(params![tenant], |r| {
                Ok(json!({
                    "campaign_id": r.get::<_, String>(0)?,
                    "brand": r.get::<_, String>(1)?,
                    "title": r.get::<_, String>(2)?,
                    "total_budget_usd": r.get::<_, f64>(3)?,
                    "request_count": r.get::<_, i64>(4)?,
                    "creative_count": r.get::<_, i64>(5)?,
                    "status": "active"
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        Ok::<Value, rusqlite::Error>(json!({
            "metrics": {
                "total_campaigns": total_campaigns,
                "total_campaign_budget_usd": (total_campaign_budget * 100.0).round() / 100.0,
                "active_review_budget_usd": (total_request_budget * 100.0).round() / 100.0,
                "recommended_allocated_usd": ((total_request_budget - total_unallocated).max(0.0) * 100.0).round() / 100.0,
                "unallocated_budget_usd": (total_unallocated * 100.0).round() / 100.0,
                "pending_decisions": pending_count,
                "approved_decisions": approved_count,
                "rejected_decisions": rejected_count,
                "total_requests": total_requests,
                "warning_count": warning_count
            },
            "pending_decisions": pending_items,
            "warnings": warnings,
            "campaign_health": campaign_health,
            "recent_activity": recent_activity
        }))
    });

    match data {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

async fn list_campaigns(State(state): State<AppState>, headers: HeaderMap) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT c.campaign_id, c.brand, c.title, c.brief_summary, c.objective_summary,
                    c.total_budget_usd, c.testing_allowance_usd, c.currency, c.decision_deadline_rule,
                    (SELECT COUNT(*) FROM ads a WHERE a.campaign_id = c.campaign_id AND a.tenant_id = c.tenant_id AND a.ad_source = 'campaign') as camp_ads,
                    (SELECT COUNT(*) FROM ads a WHERE a.campaign_id = c.campaign_id AND a.tenant_id = c.tenant_id AND a.ad_source = 'peer') as peer_ads,
                    (SELECT COUNT(*) FROM marketing_requests r WHERE r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id) as req_cnt,
                    (SELECT r.objective FROM marketing_requests r WHERE r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id LIMIT 1) as primary_obj,
                    (SELECT r.success_event FROM marketing_requests r WHERE r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id LIMIT 1) as success_ev,
                    (SELECT r.secondary_metric || ' ' || r.secondary_operator || ' ' || r.secondary_limit_pct || '%' FROM marketing_requests r WHERE r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id LIMIT 1) as sec_rule,
                    (SELECT MIN(r.as_of_date) || ' — ' || MAX(r.decision_deadline) FROM marketing_requests r WHERE r.campaign_id = c.campaign_id AND r.tenant_id = c.tenant_id) as period_span,
                    (SELECT cv.media_paths FROM ads a JOIN creative_versions cv ON cv.ad_id = a.ad_id WHERE a.campaign_id = c.campaign_id AND a.tenant_id = c.tenant_id AND a.ad_source = 'campaign' AND cv.media_type = 'image' LIMIT 1) as hero_media
             FROM campaigns c
             WHERE c.tenant_id = ?1
             ORDER BY c.campaign_id ASC",
        )?;

        let items: Vec<Value> = stmt
            .query_map(params![tenant], |r| {
                let hero_json: Option<String> = r.get(16)?;
                let hero_paths: Vec<String> = hero_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_default();
                Ok(json!({
                    "campaign_id": r.get::<_, String>(0)?,
                    "brand": r.get::<_, String>(1)?,
                    "title": r.get::<_, String>(2)?,
                    "brief_summary": r.get::<_, String>(3)?,
                    "objective_summary": r.get::<_, String>(4)?,
                    "total_budget_usd": r.get::<_, Option<f64>>(5)?,
                    "testing_allowance_usd": r.get::<_, Option<f64>>(6)?,
                    "currency": r.get::<_, String>(7)?,
                    "decision_deadline_rule": r.get::<_, Option<String>>(8)?,
                    "campaign_ads_count": r.get::<_, i64>(9)?,
                    "peer_ads_count": r.get::<_, i64>(10)?,
                    "request_count": r.get::<_, i64>(11)?,
                    "primary_objective": r.get::<_, Option<String>>(12)?,
                    "primary_success_event": r.get::<_, Option<String>>(13)?,
                    "secondary_constraint": r.get::<_, Option<String>>(14)?,
                    "reporting_period": r.get::<_, Option<String>>(15)?,
                    "preview_image": hero_paths.first().cloned(),
                    "status": "active"
                }))
            })?
            .filter_map(Result::ok)
            .collect();
        Ok::<Value, rusqlite::Error>(json!({ "campaigns": items }))
    });
    match res {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

async fn get_campaign_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(campaign_id): Path<String>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let campaign: Option<Value> = conn
            .query_row(
                "SELECT campaign_id, client_id, title, brand, brief_summary, brief_markdown,
                        objective_summary, qualifying_outcome_definition, total_budget_usd,
                        testing_allowance_usd, currency, decision_deadline_rule, source_file
                 FROM campaigns WHERE tenant_id = ?1 AND campaign_id = ?2",
                params![tenant, campaign_id],
                |r| {
                    Ok(json!({
                        "campaign_id": r.get::<_, String>(0)?,
                        "client_id": r.get::<_, String>(1)?,
                        "title": r.get::<_, String>(2)?,
                        "brand": r.get::<_, String>(3)?,
                        "brief_summary": r.get::<_, String>(4)?,
                        "brief_markdown": r.get::<_, String>(5)?,
                        "objective_summary": r.get::<_, String>(6)?,
                        "qualifying_outcome_definition": r.get::<_, String>(7)?,
                        "total_budget_usd": r.get::<_, Option<f64>>(8)?,
                        "testing_allowance_usd": r.get::<_, Option<f64>>(9)?,
                        "currency": r.get::<_, String>(10)?,
                        "decision_deadline_rule": r.get::<_, Option<String>>(11)?,
                        "source_file": r.get::<_, Option<String>>(12)?
                    }))
                },
            )
            .ok();

        let Some(camp) = campaign else {
            return Ok::<Option<Value>, rusqlite::Error>(None);
        };

        // Creatives
        let mut ad_stmt = conn.prepare(
            "SELECT a.ad_id, a.ad_source, a.brand, a.cta_label, cv.ad_copy, cv.media_type, cv.media_paths
             FROM ads a
             JOIN creative_versions cv ON cv.ad_id = a.ad_id AND cv.tenant_id = a.tenant_id
             WHERE a.tenant_id = ?1 AND a.campaign_id = ?2
             ORDER BY a.ad_source ASC, a.ad_id ASC",
        )?;
        let creatives: Vec<Value> = ad_stmt
            .query_map(params![tenant, campaign_id], |r| {
                let paths: Vec<String> = serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default();
                Ok(json!({
                    "ad_id": r.get::<_, String>(0)?,
                    "ad_source": r.get::<_, String>(1)?,
                    "brand": r.get::<_, String>(2)?,
                    "cta_label": r.get::<_, Option<String>>(3)?,
                    "ad_copy": r.get::<_, Option<String>>(4)?,
                    "media_type": r.get::<_, String>(5)?,
                    "media_paths": paths
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Deliveries & market-level performance
        let mut del_stmt = conn.prepare(
            "SELECT d.delivery_id, d.ad_id, a.ad_source, d.scope_id, s.country, s.region, s.platform, s.channel, s.audience,
                    s.eligible, s.max_spend_usd, d.delivery_date, d.impressions, d.clicks, d.interactions, d.video_starts, d.spend_usd
             FROM raw_deliveries d
             JOIN ads a ON a.ad_id = d.ad_id AND a.tenant_id = d.tenant_id
             JOIN case_scopes s ON s.scope_id = d.scope_id AND s.tenant_id = d.tenant_id
             WHERE d.tenant_id = ?1 AND a.campaign_id = ?2
             ORDER BY d.delivery_date DESC LIMIT 120",
        )?;
        let deliveries: Vec<Value> = del_stmt
            .query_map(params![tenant, campaign_id], |r| {
                Ok(json!({
                    "delivery_id": r.get::<_, String>(0)?,
                    "ad_id": r.get::<_, String>(1)?,
                    "ad_source": r.get::<_, String>(2)?,
                    "scope_id": r.get::<_, String>(3)?,
                    "country": r.get::<_, String>(4)?,
                    "region": r.get::<_, Option<String>>(5)?,
                    "platform": r.get::<_, String>(6)?,
                    "channel": r.get::<_, String>(7)?,
                    "audience": r.get::<_, String>(8)?,
                    "eligible": r.get::<_, Option<i64>>(9)?.map(|v| v == 1),
                    "max_spend_usd": r.get::<_, Option<f64>>(10)?,
                    "delivery_date": r.get::<_, String>(11)?,
                    "impressions": r.get::<_, i64>(12)?,
                    "clicks": r.get::<_, i64>(13)?,
                    "interactions": r.get::<_, Option<i64>>(14)?,
                    "video_starts": r.get::<_, Option<i64>>(15)?,
                    "spend_usd": r.get::<_, f64>(16)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Observations (outcomes & secondary constraints)
        let mut obs_stmt = conn.prepare(
            "SELECT o.source_id, o.source_table, o.ad_id, o.scope_id, o.delivery_id, o.metric_key,
                    o.raw_value, o.normalized_value, o.numerator, o.denominator, o.unit,
                    o.reported_on, o.settles_on, o.status, o.measurement_definition
             FROM performance_observations o
             JOIN ads a ON a.ad_id = o.ad_id AND a.tenant_id = o.tenant_id
             WHERE o.tenant_id = ?1 AND a.campaign_id = ?2 AND o.source_table IN ('outcome_reports', 'secondary_reports')
             ORDER BY o.reported_on DESC LIMIT 160",
        )?;
        let observations: Vec<Value> = obs_stmt
            .query_map(params![tenant, campaign_id], |r| {
                Ok(json!({
                    "source_id": r.get::<_, String>(0)?,
                    "source_table": r.get::<_, String>(1)?,
                    "ad_id": r.get::<_, String>(2)?,
                    "scope_id": r.get::<_, String>(3)?,
                    "delivery_id": r.get::<_, Option<String>>(4)?,
                    "metric_key": r.get::<_, String>(5)?,
                    "raw_value": r.get::<_, Option<f64>>(6)?,
                    "normalized_value": r.get::<_, Option<f64>>(7)?,
                    "numerator": r.get::<_, Option<f64>>(8)?,
                    "denominator": r.get::<_, Option<f64>>(9)?,
                    "unit": r.get::<_, String>(10)?,
                    "reported_on": r.get::<_, String>(11)?,
                    "settles_on": r.get::<_, Option<String>>(12)?,
                    "status": r.get::<_, String>(13)?,
                    "measurement_definition": r.get::<_, Option<String>>(14)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // A/B comparisons
        let mut ab_stmt = conn.prepare(
            "SELECT t.comparison_id, t.arm_id, t.delivery_id, d.ad_id, t.assignment_method, t.changed_element, t.held_fixed, t.reported_on
             FROM raw_ab_tests t
             JOIN raw_deliveries d ON d.delivery_id = t.delivery_id AND d.tenant_id = t.tenant_id
             JOIN ads a ON a.ad_id = d.ad_id AND a.tenant_id = t.tenant_id
             WHERE t.tenant_id = ?1 AND a.campaign_id = ?2
             ORDER BY t.comparison_id ASC, t.arm_id ASC",
        )?;
        let ab_tests: Vec<Value> = ab_stmt
            .query_map(params![tenant, campaign_id], |r| {
                Ok(json!({
                    "comparison_id": r.get::<_, String>(0)?,
                    "arm_id": r.get::<_, String>(1)?,
                    "delivery_id": r.get::<_, String>(2)?,
                    "ad_id": r.get::<_, String>(3)?,
                    "assignment_method": r.get::<_, String>(4)?,
                    "changed_element": r.get::<_, String>(5)?,
                    "held_fixed": r.get::<_, String>(6)?,
                    "reported_on": r.get::<_, String>(7)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Video segments
        let mut vid_stmt = conn.prepare(
            "SELECT v.segment_report_id, v.delivery_id, d.ad_id, v.segment_start_ms, v.segment_end_ms,
                    v.playbacks_at_start, v.playbacks_at_end, v.cta_clicks, v.reported_on
             FROM raw_video_segments v
             JOIN raw_deliveries d ON d.delivery_id = v.delivery_id AND d.tenant_id = v.tenant_id
             JOIN ads a ON a.ad_id = d.ad_id AND a.tenant_id = v.tenant_id
             WHERE v.tenant_id = ?1 AND a.campaign_id = ?2
             ORDER BY v.delivery_id ASC, v.segment_start_ms ASC",
        )?;
        let video_segments: Vec<Value> = vid_stmt
            .query_map(params![tenant, campaign_id], |r| {
                Ok(json!({
                    "segment_report_id": r.get::<_, String>(0)?,
                    "delivery_id": r.get::<_, String>(1)?,
                    "ad_id": r.get::<_, String>(2)?,
                    "segment_start_ms": r.get::<_, i64>(3)?,
                    "segment_end_ms": r.get::<_, i64>(4)?,
                    "playbacks_at_start": r.get::<_, i64>(5)?,
                    "playbacks_at_end": r.get::<_, i64>(6)?,
                    "cta_clicks": r.get::<_, Option<i64>>(7)?,
                    "reported_on": r.get::<_, String>(8)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Associated requests & latest decisions
        let mut req_stmt = conn.prepare(
            "SELECT r.case_id, r.dataset_split, r.question, r.as_of_date, r.decision_deadline,
                    r.budget_usd, r.objective, r.success_event, r.secondary_metric,
                    r.secondary_operator, r.secondary_limit_pct,
                    d.decision_id, d.category, d.status, d.summary, d.unallocated_budget_usd
             FROM marketing_requests r
             LEFT JOIN decision_records d ON d.case_id = r.case_id AND d.tenant_id = r.tenant_id
               AND d.version_number = (SELECT MAX(d2.version_number) FROM decision_records d2 WHERE d2.case_id = r.case_id AND d2.tenant_id = r.tenant_id)
             WHERE r.tenant_id = ?1 AND r.campaign_id = ?2
             ORDER BY CASE WHEN r.dataset_split = 'sample' THEN 0 ELSE 1 END, r.as_of_date DESC",
        )?;
        let requests: Vec<Value> = req_stmt
            .query_map(params![tenant, campaign_id], |r| {
                Ok(json!({
                    "case_id": r.get::<_, String>(0)?,
                    "dataset_split": r.get::<_, String>(1)?,
                    "question": r.get::<_, String>(2)?,
                    "as_of_date": r.get::<_, String>(3)?,
                    "decision_deadline": r.get::<_, String>(4)?,
                    "budget_usd": r.get::<_, f64>(5)?,
                    "objective": r.get::<_, String>(6)?,
                    "success_event": r.get::<_, String>(7)?,
                    "secondary_metric": r.get::<_, String>(8)?,
                    "secondary_operator": r.get::<_, String>(9)?,
                    "secondary_limit_pct": r.get::<_, f64>(10)?,
                    "decision_id": r.get::<_, Option<String>>(11)?,
                    "category": r.get::<_, Option<String>>(12)?,
                    "status": r.get::<_, Option<String>>(13)?,
                    "summary": r.get::<_, Option<String>>(14)?,
                    "unallocated_budget_usd": r.get::<_, Option<f64>>(15)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        Ok(Some(json!({
            "campaign": camp,
            "creatives": creatives,
            "deliveries": deliveries,
            "observations": observations,
            "ab_tests": ab_tests,
            "video_segments": video_segments,
            "requests": requests
        })))
    });

    match res {
        Ok(Some(v)) => (StatusCode::OK, Json(v)),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({ "error": "Campaign not found" }))),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct DecisionQuery {
    status: Option<String>,
    category: Option<String>,
    campaign_id: Option<String>,
    split: Option<String>,
    q: Option<String>,
    limit: Option<i64>,
}

async fn list_decisions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<DecisionQuery>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let limit = query.limit.unwrap_or(100).min(550);
    let res = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT r.case_id, r.campaign_id, c.brand, c.title, r.dataset_split, r.question,
                    r.as_of_date, r.decision_deadline, r.budget_usd, r.objective, r.success_event,
                    r.secondary_metric, r.secondary_operator, r.secondary_limit_pct,
                    d.decision_id, d.version_number, d.category, d.status, d.summary,
                    d.unallocated_budget_usd,
                    (SELECT COUNT(*) FROM evidence_records er WHERE er.snapshot_id = d.snapshot_id) as ev_count,
                    (SELECT COUNT(*) FROM constraint_validation_records cv WHERE cv.decision_id = d.decision_id AND cv.passed = 0) as failed_checks,
                    (SELECT COUNT(*) FROM constraint_validation_records cv WHERE cv.decision_id = d.decision_id AND cv.status = 'pending') as pending_checks
             FROM marketing_requests r
             JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = r.tenant_id
             LEFT JOIN decision_records d ON d.case_id = r.case_id AND d.tenant_id = r.tenant_id
               AND d.version_number = (SELECT MAX(d2.version_number) FROM decision_records d2 WHERE d2.case_id = r.case_id AND d2.tenant_id = r.tenant_id)
             WHERE r.tenant_id = ?1
             ORDER BY CASE WHEN d.decision_id IS NOT NULL THEN 0 ELSE 1 END,
                      CASE WHEN r.dataset_split = 'sample' THEN 0 ELSE 1 END,
                      r.case_id ASC",
        )?;

        let q_lower = query.q.as_deref().map(|s| s.to_lowercase());
        let rows = stmt.query_map(params![tenant], |r| {
            let case_id: String = r.get(0)?;
            let campaign_id: String = r.get(1)?;
            let brand: String = r.get(2)?;
            let title: String = r.get(3)?;
            let split: String = r.get(4)?;
            let question: String = r.get(5)?;
            let as_of: String = r.get(6)?;
            let deadline: String = r.get(7)?;
            let budget_usd: f64 = r.get(8)?;
            let objective: String = r.get(9)?;
            let success_event: String = r.get(10)?;
            let sec_m: String = r.get(11)?;
            let sec_op: String = r.get(12)?;
            let sec_lim: f64 = r.get(13)?;
            let decision_id: Option<String> = r.get(14)?;
            let version_number: Option<i64> = r.get(15)?;
            let category: Option<String> = r.get(16)?;
            let status: Option<String> = r.get(17)?;
            let summary: Option<String> = r.get(18)?;
            let unalloc: Option<f64> = r.get(19)?;
            let ev_count: i64 = r.get(20)?;
            let failed_checks: i64 = r.get(21)?;
            let pending_checks: i64 = r.get(22)?;
            Ok(json!({
                "case_id": case_id,
                "campaign_id": campaign_id,
                "brand": brand,
                "campaign_title": title,
                "dataset_split": split,
                "question": question,
                "as_of_date": as_of,
                "decision_deadline": deadline,
                "budget_usd": budget_usd,
                "objective": objective,
                "success_event": success_event,
                "secondary_metric": sec_m,
                "secondary_operator": sec_op,
                "secondary_limit_pct": sec_lim,
                "decision_id": decision_id,
                "version_number": version_number,
                "category": category.unwrap_or_else(|| "monitor_performance".into()),
                "status": status.unwrap_or_else(|| "awaiting_analysis".into()),
                "summary": summary.unwrap_or_else(|| "Awaiting recommendation run".into()),
                "unallocated_budget_usd": unalloc.unwrap_or(budget_usd),
                "evidence_count": ev_count,
                "constraint_status": if failed_checks > 0 { "violation" } else if pending_checks > 0 { "pending" } else { "compliant" }
            }))
        })?;

        let mut filtered = Vec::new();
        for row in rows.flatten() {
            if let Some(ref st) = query.status {
                if !st.is_empty() && st != "all" && row["status"].as_str() != Some(st.as_str()) {
                    continue;
                }
            }
            if let Some(ref cat) = query.category {
                if !cat.is_empty() && cat != "all" && row["category"].as_str() != Some(cat.as_str()) {
                    continue;
                }
            }
            if let Some(ref cid) = query.campaign_id {
                if !cid.is_empty() && cid != "all" && row["campaign_id"].as_str() != Some(cid.as_str()) {
                    continue;
                }
            }
            if let Some(ref sp) = query.split {
                if !sp.is_empty() && sp != "all" && row["dataset_split"].as_str() != Some(sp.as_str()) {
                    continue;
                }
            }
            if let Some(ref ql) = q_lower {
                if !ql.is_empty() {
                    let hay = format!(
                        "{} {} {} {} {}",
                        row["case_id"].as_str().unwrap_or(""),
                        row["brand"].as_str().unwrap_or(""),
                        row["summary"].as_str().unwrap_or(""),
                        row["question"].as_str().unwrap_or(""),
                        row["campaign_id"].as_str().unwrap_or("")
                    )
                    .to_lowercase();
                    if !hay.contains(ql) {
                        continue;
                    }
                }
            }
            filtered.push(row);
            if filtered.len() >= limit as usize {
                break;
            }
        }
        Ok::<Value, rusqlite::Error>(json!({ "decisions": filtered }))
    });

    match res {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

async fn get_decision_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(case_id): Path<String>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let req_row: Option<Value> = conn
            .query_row(
                "SELECT r.case_id, r.campaign_id, c.brand, c.title, c.qualifying_outcome_definition,
                        r.dataset_split, r.question, r.as_of_date, r.decision_deadline, r.budget_usd,
                        r.currency, r.objective, r.success_event, r.outcome_value_usd, r.incentive_cost_usd,
                        r.secondary_metric, r.secondary_operator, r.secondary_limit_pct
                 FROM marketing_requests r
                 JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = r.tenant_id
                 WHERE r.tenant_id = ?1 AND r.case_id = ?2",
                params![tenant, case_id],
                |r| {
                    Ok(json!({
                        "case_id": r.get::<_, String>(0)?,
                        "campaign_id": r.get::<_, String>(1)?,
                        "brand": r.get::<_, String>(2)?,
                        "campaign_title": r.get::<_, String>(3)?,
                        "qualifying_outcome_definition": r.get::<_, String>(4)?,
                        "dataset_split": r.get::<_, String>(5)?,
                        "question": r.get::<_, String>(6)?,
                        "as_of_date": r.get::<_, String>(7)?,
                        "decision_deadline": r.get::<_, String>(8)?,
                        "budget_usd": r.get::<_, f64>(9)?,
                        "currency": r.get::<_, String>(10)?,
                        "objective": r.get::<_, String>(11)?,
                        "success_event": r.get::<_, String>(12)?,
                        "outcome_value_usd": r.get::<_, Option<f64>>(13)?,
                        "incentive_cost_usd": r.get::<_, Option<f64>>(14)?,
                        "secondary_metric": r.get::<_, String>(15)?,
                        "secondary_operator": r.get::<_, String>(16)?,
                        "secondary_limit_pct": r.get::<_, f64>(17)?
                    }))
                },
            )
            .ok();

        let Some(request) = req_row else {
            return Ok::<Option<Value>, rusqlite::Error>(None);
        };
        let campaign_id = request["campaign_id"].as_str().unwrap_or("").to_string();
        let as_of_date = request["as_of_date"].as_str().unwrap_or("").to_string();

        // Latest decision record
        let dec_row: Option<Value> = conn
            .query_row(
                "SELECT d.decision_id, d.version_number, d.parent_decision_id, d.snapshot_id, s.snapshot_sha256,
                        d.category, d.status, d.summary, d.situation_summary, d.rationale,
                        d.unallocated_budget_usd, d.decision_metrics_json, d.creative_recommendations, d.comparisons, d.created_at
                 FROM decision_records d
                 JOIN evidence_snapshots s ON s.snapshot_id = d.snapshot_id
                 WHERE d.tenant_id = ?1 AND d.case_id = ?2
                 ORDER BY d.version_number DESC LIMIT 1",
                params![tenant, case_id],
                |r| {
                    let metrics: Value = serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or(json!([]));
                    let creatives: Value = serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or(json!([]));
                    let comparisons: Value = serde_json::from_str(&r.get::<_, String>(13)?).unwrap_or(json!([]));
                    Ok(json!({
                        "decision_id": r.get::<_, String>(0)?,
                        "version_number": r.get::<_, i64>(1)?,
                        "parent_decision_id": r.get::<_, Option<String>>(2)?,
                        "snapshot_id": r.get::<_, String>(3)?,
                        "snapshot_sha256": r.get::<_, String>(4)?,
                        "category": r.get::<_, String>(5)?,
                        "status": r.get::<_, String>(6)?,
                        "summary": r.get::<_, String>(7)?,
                        "situation_summary": r.get::<_, String>(8)?,
                        "rationale": r.get::<_, String>(9)?,
                        "unallocated_budget_usd": r.get::<_, f64>(10)?,
                        "decision_metrics": metrics,
                        "creative_recommendations": creatives,
                        "comparisons": comparisons,
                        "created_at": r.get::<_, String>(14)?
                    }))
                },
            )
            .ok();

        let (allocations, validations, evidence_records) = if let Some(ref d) = dec_row {
            let dec_id = d["decision_id"].as_str().unwrap_or("");
            let snap_id = d["snapshot_id"].as_str().unwrap_or("");

            let mut al_stmt = conn.prepare(
                "SELECT ar.allocation_id, ar.ad_id, ar.scope_id, ar.allocation_usd, ar.allocation_kind,
                        s.country, s.region, s.platform, s.channel, s.audience, s.max_spend_usd, s.eligible,
                        cv.ad_copy, cv.cta_label, cv.media_type, cv.media_paths
                 FROM allocation_records ar
                 JOIN case_scopes s ON s.scope_id = ar.scope_id AND s.tenant_id = ar.tenant_id
                 LEFT JOIN creative_versions cv ON cv.ad_id = ar.ad_id AND cv.tenant_id = ar.tenant_id
                 WHERE ar.tenant_id = ?1 AND ar.decision_id = ?2",
            )?;
            let allocs: Vec<Value> = al_stmt
                .query_map(params![tenant, dec_id], |r| {
                    let paths: Vec<String> = r
                        .get::<_, Option<String>>(15)?
                        .and_then(|s| serde_json::from_str(&s).ok())
                        .unwrap_or_default();
                    Ok(json!({
                        "allocation_id": r.get::<_, String>(0)?,
                        "ad_id": r.get::<_, String>(1)?,
                        "scope_id": r.get::<_, String>(2)?,
                        "allocation_usd": r.get::<_, f64>(3)?,
                        "allocation_kind": r.get::<_, String>(4)?,
                        "country": r.get::<_, String>(5)?,
                        "region": r.get::<_, Option<String>>(6)?,
                        "platform": r.get::<_, String>(7)?,
                        "channel": r.get::<_, String>(8)?,
                        "audience": r.get::<_, String>(9)?,
                        "scope_max_spend_usd": r.get::<_, Option<f64>>(10)?,
                        "eligible": r.get::<_, Option<i64>>(11)?.map(|v| v == 1),
                        "ad_copy": r.get::<_, Option<String>>(12)?,
                        "cta_label": r.get::<_, Option<String>>(13)?,
                        "media_type": r.get::<_, Option<String>>(14)?,
                        "media_paths": paths
                    }))
                })?
                .filter_map(Result::ok)
                .collect();

            let mut v_stmt = conn.prepare(
                "SELECT constraint_name, constraint_type, operator, threshold_value, observed_value, passed, status, detail
                 FROM constraint_validation_records WHERE tenant_id = ?1 AND decision_id = ?2",
            )?;
            let vals: Vec<Value> = v_stmt
                .query_map(params![tenant, dec_id], |r| {
                    Ok(json!({
                        "constraint_name": r.get::<_, String>(0)?,
                        "constraint_type": r.get::<_, String>(1)?,
                        "operator": r.get::<_, Option<String>>(2)?,
                        "threshold_value": r.get::<_, Option<f64>>(3)?,
                        "observed_value": r.get::<_, Option<f64>>(4)?,
                        "passed": r.get::<_, Option<i64>>(5)?.map(|v| v == 1),
                        "status": r.get::<_, String>(6)?,
                        "detail": r.get::<_, String>(7)?
                    }))
                })?
                .filter_map(Result::ok)
                .collect();

            let mut e_stmt = conn.prepare(
                "SELECT evidence_record_id, source_id, source_table, original_value, normalized_value,
                        transformation, reporting_period_start, reporting_period_end,
                        retrieval_timestamp, metric_definition, comparison_limitations, statistical_method, support_note
                 FROM evidence_records WHERE tenant_id = ?1 AND snapshot_id = ?2",
            )?;
            let evs: Vec<Value> = e_stmt
                .query_map(params![tenant, snap_id], |r| {
                    Ok(json!({
                        "evidence_record_id": r.get::<_, String>(0)?,
                        "source_id": r.get::<_, String>(1)?,
                        "source_table": r.get::<_, String>(2)?,
                        "original_value": serde_json::from_str::<Value>(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
                        "normalized_value": serde_json::from_str::<Value>(&r.get::<_, String>(4)?).unwrap_or(Value::Null),
                        "transformation": r.get::<_, String>(5)?,
                        "reporting_period_start": r.get::<_, Option<String>>(6)?,
                        "reporting_period_end": r.get::<_, Option<String>>(7)?,
                        "retrieval_timestamp": r.get::<_, String>(8)?,
                        "metric_definition": r.get::<_, Option<String>>(9)?,
                        "comparison_limitations": r.get::<_, Option<String>>(10)?,
                        "statistical_method": r.get::<_, Option<String>>(11)?,
                        "support_note": r.get::<_, String>(12)?
                    }))
                })?
                .filter_map(Result::ok)
                .collect();
            (allocs, vals, evs)
        } else {
            (vec![], vec![], vec![])
        };

        // Case scopes + historical deliveries for alternatives & planner
        let mut sc_stmt = conn.prepare(
            "SELECT scope_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend_usd
             FROM case_scopes WHERE tenant_id = ?1 AND case_id = ?2",
        )?;
        let scopes: Vec<Value> = sc_stmt
            .query_map(params![tenant, case_id], |r| {
                Ok(json!({
                    "scope_id": r.get::<_, String>(0)?,
                    "country": r.get::<_, String>(1)?,
                    "region": r.get::<_, Option<String>>(2)?,
                    "audience": r.get::<_, String>(3)?,
                    "platform": r.get::<_, String>(4)?,
                    "channel": r.get::<_, String>(5)?,
                    "device": r.get::<_, Option<String>>(6)?,
                    "os": r.get::<_, Option<String>>(7)?,
                    "language": r.get::<_, Option<String>>(8)?,
                    "age_band": r.get::<_, Option<String>>(9)?,
                    "eligible": r.get::<_, Option<i64>>(10)?.map(|v| v == 1),
                    "max_spend_usd": r.get::<_, Option<f64>>(11)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Campaign creatives (including peer benchmarks)
        let mut cr_stmt = conn.prepare(
            "SELECT a.ad_id, a.ad_source, a.brand, a.cta_label, cv.ad_copy, cv.media_type, cv.media_paths
             FROM ads a
             JOIN creative_versions cv ON cv.ad_id = a.ad_id AND cv.tenant_id = a.tenant_id
             WHERE a.tenant_id = ?1 AND a.campaign_id = ?2
             ORDER BY a.ad_source ASC, a.ad_id ASC",
        )?;
        let creatives: Vec<Value> = cr_stmt
            .query_map(params![tenant, campaign_id], |r| {
                let paths: Vec<String> = serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default();
                Ok(json!({
                    "ad_id": r.get::<_, String>(0)?,
                    "ad_source": r.get::<_, String>(1)?,
                    "brand": r.get::<_, String>(2)?,
                    "cta_label": r.get::<_, Option<String>>(3)?,
                    "ad_copy": r.get::<_, Option<String>>(4)?,
                    "media_type": r.get::<_, String>(5)?,
                    "media_paths": paths
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Comparable ad performance across case scopes up to as_of_date
        let mut perf_stmt = conn.prepare(
            "SELECT d.delivery_id, d.ad_id, d.scope_id, d.delivery_date, d.impressions, d.clicks, d.spend_usd,
                    s.country, s.region, s.eligible, s.max_spend_usd,
                    (SELECT o.normalized_value FROM performance_observations o WHERE o.delivery_id = d.delivery_id AND o.source_table = 'outcome_reports' AND o.reported_on <= ?3 AND o.metric_key != 'attributed_new_install' ORDER BY o.reported_on DESC LIMIT 1) as cpo,
                    (SELECT o.numerator FROM performance_observations o WHERE o.delivery_id = d.delivery_id AND o.source_table = 'outcome_reports' AND o.reported_on <= ?3 ORDER BY o.reported_on DESC LIMIT 1) as outcomes,
                    (SELECT o.normalized_value FROM performance_observations o WHERE o.delivery_id = d.delivery_id AND o.source_table = 'secondary_reports' AND o.reported_on <= ?3 ORDER BY o.reported_on DESC LIMIT 1) as sec_pct,
                    (SELECT o.status FROM performance_observations o WHERE o.delivery_id = d.delivery_id AND o.source_table = 'secondary_reports' AND o.reported_on <= ?3 ORDER BY o.reported_on DESC LIMIT 1) as sec_status,
                    (SELECT l.max_spend_usd FROM raw_ad_limits l WHERE l.ad_id = d.ad_id AND l.scope_id = d.scope_id AND l.effective_on <= ?3 ORDER BY l.reported_on DESC LIMIT 1) as ad_cap
             FROM raw_deliveries d
             JOIN case_scopes s ON s.scope_id = d.scope_id AND s.tenant_id = d.tenant_id
             WHERE d.tenant_id = ?1 AND s.case_id = ?2 AND d.delivery_date <= ?3
             ORDER BY d.scope_id ASC, d.ad_id ASC",
        )?;
        let comparable_performance: Vec<Value> = perf_stmt
            .query_map(params![tenant, case_id, as_of_date], |r| {
                Ok(json!({
                    "delivery_id": r.get::<_, String>(0)?,
                    "ad_id": r.get::<_, String>(1)?,
                    "scope_id": r.get::<_, String>(2)?,
                    "delivery_date": r.get::<_, String>(3)?,
                    "impressions": r.get::<_, i64>(4)?,
                    "clicks": r.get::<_, i64>(5)?,
                    "spend_usd": r.get::<_, f64>(6)?,
                    "country": r.get::<_, String>(7)?,
                    "region": r.get::<_, Option<String>>(8)?,
                    "eligible": r.get::<_, Option<i64>>(9)?.map(|v| v == 1),
                    "scope_max_spend_usd": r.get::<_, Option<f64>>(10)?,
                    "cost_per_outcome_usd": r.get::<_, Option<f64>>(11)?,
                    "outcomes_count": r.get::<_, Option<f64>>(12)?,
                    "secondary_pct": r.get::<_, Option<f64>>(13)?,
                    "secondary_status": r.get::<_, Option<String>>(14)?,
                    "ad_max_spend_usd": r.get::<_, Option<f64>>(15)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        // Audit history + feedback + outcomes
        let mut aud_stmt = conn.prepare(
            "SELECT audit_id, decision_id, from_status, to_status, actor_id, event_type, notes, created_at
             FROM decision_audit_records WHERE tenant_id = ?1 AND case_id = ?2 ORDER BY created_at ASC, rowid ASC",
        )?;
        let audit_trail: Vec<Value> = aud_stmt
            .query_map(params![tenant, case_id], |r| {
                Ok(json!({
                    "audit_id": r.get::<_, String>(0)?,
                    "decision_id": r.get::<_, String>(1)?,
                    "from_status": r.get::<_, Option<String>>(2)?,
                    "to_status": r.get::<_, String>(3)?,
                    "actor_id": r.get::<_, String>(4)?,
                    "event_type": r.get::<_, String>(5)?,
                    "notes": r.get::<_, Option<String>>(6)?,
                    "created_at": r.get::<_, String>(7)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        let mut out_stmt = conn.prepare(
            "SELECT actual_outcome_id, decision_id, observed_spend_usd, qualifying_outcomes, observed_primary_value,
                    observed_secondary_pct, met_secondary_limit, observation_window_start, observation_window_end, notes, recorded_at
             FROM actual_outcome_records WHERE tenant_id = ?1 AND case_id = ?2 ORDER BY recorded_at DESC",
        )?;
        let actual_outcomes: Vec<Value> = out_stmt
            .query_map(params![tenant, case_id], |r| {
                Ok(json!({
                    "actual_outcome_id": r.get::<_, String>(0)?,
                    "decision_id": r.get::<_, String>(1)?,
                    "observed_spend_usd": r.get::<_, f64>(2)?,
                    "qualifying_outcomes": r.get::<_, i64>(3)?,
                    "observed_primary_value": r.get::<_, Option<f64>>(4)?,
                    "observed_secondary_pct": r.get::<_, Option<f64>>(5)?,
                    "met_secondary_limit": r.get::<_, Option<i64>>(6)?.map(|v| v == 1),
                    "observation_window_start": r.get::<_, String>(7)?,
                    "observation_window_end": r.get::<_, String>(8)?,
                    "notes": r.get::<_, Option<String>>(9)?,
                    "recorded_at": r.get::<_, String>(10)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        Ok(Some(json!({
            "request": request,
            "decision": dec_row,
            "allocations": allocations,
            "validations": validations,
            "evidence_records": evidence_records,
            "scopes": scopes,
            "creatives": creatives,
            "comparable_performance": comparable_performance,
            "audit_trail": audit_trail,
            "actual_outcomes": actual_outcomes
        })))
    });

    match res {
        Ok(Some(v)) => (StatusCode::OK, Json(v)),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({ "error": "Case not found" }))),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

async fn post_review_decision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(case_id): Path<String>,
    Json(payload): Json<ReviewRequest>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state
        .db
        .with_conn(|conn| review_decision(conn, &tenant, &case_id, &payload));
    match res {
        Ok(new_id) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "decision_id": new_id, "status": payload.action })),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e.to_string() })),
        ),
    }
}

async fn post_implement_decision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(case_id): Path<String>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        transition_status_with_outcome(
            conn,
            &tenant,
            &case_id,
            None,
            DecisionStatus::Implemented,
            "marketing_lead",
            Some("Budget change confirmed for execution".into()),
        )
    });
    match res {
        Ok(id) => (StatusCode::OK, Json(json!({ "ok": true, "decision_id": id, "status": "implemented" }))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e.to_string() }))),
    }
}

async fn post_record_outcome(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(case_id): Path<String>,
    Json(payload): Json<OutcomeInput>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        transition_status_with_outcome(
            conn,
            &tenant,
            &case_id,
            Some(&payload),
            DecisionStatus::OutcomeRecorded,
            "marketing_ops",
            payload.notes.clone(),
        )
    });
    match res {
        Ok(id) => (StatusCode::OK, Json(json!({ "ok": true, "decision_id": id, "status": "outcome_recorded" }))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct PlannerQuery {
    case_id: Option<String>,
}

async fn get_budget_planner(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<PlannerQuery>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let mut cases_stmt = conn.prepare(
            "SELECT r.case_id, r.campaign_id, c.brand, r.budget_usd, r.objective,
                    r.secondary_metric, r.secondary_operator, r.secondary_limit_pct, r.as_of_date,
                    d.unallocated_budget_usd, d.decision_id
             FROM marketing_requests r
             JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = r.tenant_id
             JOIN decision_records d ON d.case_id = r.case_id AND d.tenant_id = r.tenant_id
               AND d.version_number = (SELECT MAX(d2.version_number) FROM decision_records d2 WHERE d2.case_id = r.case_id AND d2.tenant_id = r.tenant_id)
             WHERE r.tenant_id = ?1
             ORDER BY CASE WHEN r.dataset_split = 'sample' THEN 0 ELSE 1 END, r.case_id ASC LIMIT 45",
        )?;
        let cases: Vec<Value> = cases_stmt
            .query_map(params![tenant], |r| {
                Ok(json!({
                    "case_id": r.get::<_, String>(0)?,
                    "campaign_id": r.get::<_, String>(1)?,
                    "brand": r.get::<_, String>(2)?,
                    "budget_usd": r.get::<_, f64>(3)?,
                    "objective": r.get::<_, String>(4)?,
                    "secondary_metric": r.get::<_, String>(5)?,
                    "secondary_operator": r.get::<_, String>(6)?,
                    "secondary_limit_pct": r.get::<_, f64>(7)?,
                    "as_of_date": r.get::<_, String>(8)?,
                    "unallocated_budget_usd": r.get::<_, f64>(9)?,
                    "decision_id": r.get::<_, String>(10)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        let active_case = q
            .case_id
            .or_else(|| cases.first().and_then(|c| c["case_id"].as_str().map(|s| s.to_string())))
            .unwrap_or_else(|| "case_01".into());

        let mut scen_stmt = conn.prepare(
            "SELECT scenario_id, name, scenario_kind, allocations_json, unallocated_budget_usd, notes, created_at
             FROM budget_scenarios WHERE tenant_id = ?1 AND case_id = ?2 ORDER BY created_at DESC",
        )?;
        let scenarios: Vec<Value> = scen_stmt
            .query_map(params![tenant, active_case], |r| {
                Ok(json!({
                    "scenario_id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "scenario_kind": r.get::<_, String>(2)?,
                    "allocations": serde_json::from_str::<Value>(&r.get::<_, String>(3)?).unwrap_or(json!([])),
                    "unallocated_budget_usd": r.get::<_, f64>(4)?,
                    "notes": r.get::<_, Option<String>>(5)?,
                    "created_at": r.get::<_, String>(6)?
                }))
            })?
            .filter_map(Result::ok)
            .collect();

        Ok::<Value, rusqlite::Error>(json!({
            "active_case_id": active_case,
            "cases": cases,
            "scenarios": scenarios
        }))
    });
    match res {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct ValidateBudgetRequest {
    case_id: String,
    allocations: Vec<AllocationInput>,
    save_scenario_name: Option<String>,
    notes: Option<String>,
}

async fn post_validate_budget(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ValidateBudgetRequest>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let report = validate_allocations(conn, &tenant, &payload.case_id, &payload.allocations)?;
        if report.valid {
            if let Some(ref name) = payload.save_scenario_name {
                if !name.trim().is_empty() {
                    let sid = format!("scn_{}", Uuid::new_v4().simple());
                    conn.execute(
                        "INSERT INTO budget_scenarios (scenario_id, tenant_id, case_id, name, scenario_kind, allocations_json, unallocated_budget_usd, notes)
                         VALUES (?1, ?2, ?3, ?4, 'hypothetical', ?5, ?6, ?7)",
                        params![
                            sid,
                            tenant,
                            payload.case_id,
                            name.trim(),
                            serde_json::to_string(&payload.allocations).unwrap_or_else(|_| "[]".into()),
                            report.unallocated_budget_usd,
                            payload.notes
                        ],
                    )?;
                }
            }
        }
        Ok::<_, crate::decisions::DecisionError>(report)
    });

    match res {
        Ok(report) => (StatusCode::OK, Json(json!(report))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct EvidenceQuery {
    campaign_id: Option<String>,
    source_table: Option<String>,
    q: Option<String>,
    limit: Option<i64>,
}

async fn list_evidence(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<EvidenceQuery>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let limit = query.limit.unwrap_or(150).min(400);
    let res = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT er.evidence_record_id, er.source_id, er.source_table, er.support_note,
                    er.reporting_period_start, er.reporting_period_end, er.retrieval_timestamp,
                    er.statistical_method, er.original_value, er.normalized_value,
                    s.case_id, r.campaign_id, c.brand, d.decision_id
             FROM evidence_records er
             JOIN evidence_snapshots s ON s.snapshot_id = er.snapshot_id AND s.tenant_id = er.tenant_id
             JOIN marketing_requests r ON r.case_id = s.case_id AND r.tenant_id = s.tenant_id
             JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = r.tenant_id
             LEFT JOIN decision_records d ON d.snapshot_id = s.snapshot_id AND d.tenant_id = s.tenant_id
             WHERE er.tenant_id = ?1
             ORDER BY s.case_id ASC, er.source_id ASC",
        )?;

        let ql = query.q.as_deref().map(|s| s.to_lowercase());
        let mut out = Vec::new();
        let rows = stmt.query_map(params![tenant], |r| {
            Ok(json!({
                "evidence_record_id": r.get::<_, String>(0)?,
                "source_id": r.get::<_, String>(1)?,
                "source_table": r.get::<_, String>(2)?,
                "support_note": r.get::<_, String>(3)?,
                "reporting_period_start": r.get::<_, Option<String>>(4)?,
                "reporting_period_end": r.get::<_, Option<String>>(5)?,
                "retrieval_timestamp": r.get::<_, String>(6)?,
                "statistical_method": r.get::<_, Option<String>>(7)?,
                "original_value": serde_json::from_str::<Value>(&r.get::<_, String>(8)?).unwrap_or(Value::Null),
                "normalized_value": serde_json::from_str::<Value>(&r.get::<_, String>(9)?).unwrap_or(Value::Null),
                "case_id": r.get::<_, String>(10)?,
                "campaign_id": r.get::<_, String>(11)?,
                "brand": r.get::<_, String>(12)?,
                "decision_id": r.get::<_, Option<String>>(13)?
            }))
        })?;

        for row in rows.flatten() {
            if let Some(ref cid) = query.campaign_id {
                if !cid.is_empty() && cid != "all" && row["campaign_id"].as_str() != Some(cid.as_str()) {
                    continue;
                }
            }
            if let Some(ref st) = query.source_table {
                if !st.is_empty() && st != "all" && row["source_table"].as_str() != Some(st.as_str()) {
                    continue;
                }
            }
            if let Some(ref qstr) = ql {
                if !qstr.is_empty() {
                    let hay = format!(
                        "{} {} {} {} {}",
                        row["source_id"].as_str().unwrap_or(""),
                        row["source_table"].as_str().unwrap_or(""),
                        row["support_note"].as_str().unwrap_or(""),
                        row["brand"].as_str().unwrap_or(""),
                        row["case_id"].as_str().unwrap_or("")
                    )
                    .to_lowercase();
                    if !hay.contains(qstr) {
                        continue;
                    }
                }
            }
            out.push(row);
            if out.len() >= limit as usize {
                break;
            }
        }
        Ok::<Value, rusqlite::Error>(json!({ "evidence": out }))
    });
    match res {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct HistoryQuery {
    campaign_id: Option<String>,
    status: Option<String>,
    date: Option<String>,
}

async fn list_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HistoryQuery>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT a.audit_id, a.decision_id, a.case_id, r.campaign_id, c.brand, d.version_number,
                    a.from_status, a.to_status, a.actor_id, a.event_type, a.notes, a.created_at,
                    d.summary, d.unallocated_budget_usd, r.budget_usd, r.as_of_date,
                    fb.reason_code, fb.reason_text,
                    ao.observed_spend_usd, ao.qualifying_outcomes, ao.observed_primary_value,
                    ao.observed_secondary_pct, ao.met_secondary_limit, ao.observation_window_start, ao.observation_window_end
             FROM decision_audit_records a
             JOIN decision_records d ON d.decision_id = a.decision_id AND d.tenant_id = a.tenant_id
             JOIN marketing_requests r ON r.case_id = a.case_id AND r.tenant_id = a.tenant_id
             JOIN campaigns c ON c.campaign_id = r.campaign_id AND c.tenant_id = a.tenant_id
             LEFT JOIN approval_feedback fb ON fb.decision_id = a.decision_id AND fb.tenant_id = a.tenant_id
             LEFT JOIN actual_outcome_records ao ON ao.decision_id = a.decision_id AND ao.tenant_id = a.tenant_id
             WHERE a.tenant_id = ?1
             ORDER BY a.created_at DESC, a.rowid DESC LIMIT 200",
        )?;

        let mut events = Vec::new();
        let rows = stmt.query_map(params![tenant], |r| {
            let outcome = r.get::<_, Option<f64>>(18)?.map(|spend| {
                json!({
                    "observed_spend_usd": spend,
                    "qualifying_outcomes": r.get::<_, Option<i64>>(19).unwrap_or(None),
                    "observed_primary_value": r.get::<_, Option<f64>>(20).unwrap_or(None),
                    "observed_secondary_pct": r.get::<_, Option<f64>>(21).unwrap_or(None),
                    "met_secondary_limit": r.get::<_, Option<i64>>(22).unwrap_or(None).map(|v| v == 1),
                    "window_start": r.get::<_, Option<String>>(23).unwrap_or(None),
                    "window_end": r.get::<_, Option<String>>(24).unwrap_or(None)
                })
            });
            Ok(json!({
                "audit_id": r.get::<_, String>(0)?,
                "decision_id": r.get::<_, String>(1)?,
                "case_id": r.get::<_, String>(2)?,
                "campaign_id": r.get::<_, String>(3)?,
                "brand": r.get::<_, String>(4)?,
                "version_number": r.get::<_, i64>(5)?,
                "from_status": r.get::<_, Option<String>>(6)?,
                "to_status": r.get::<_, String>(7)?,
                "actor_id": r.get::<_, String>(8)?,
                "event_type": r.get::<_, String>(9)?,
                "notes": r.get::<_, Option<String>>(10)?,
                "created_at": r.get::<_, String>(11)?,
                "summary": r.get::<_, String>(12)?,
                "unallocated_budget_usd": r.get::<_, f64>(13)?,
                "budget_usd": r.get::<_, f64>(14)?,
                "as_of_date": r.get::<_, String>(15)?,
                "feedback_reason_code": r.get::<_, Option<String>>(16)?,
                "feedback_reason_text": r.get::<_, Option<String>>(17)?,
                "actual_outcome": outcome
            }))
        })?;

        for row in rows.flatten() {
            if let Some(ref cid) = query.campaign_id {
                if !cid.is_empty() && cid != "all" && row["campaign_id"].as_str() != Some(cid.as_str()) {
                    continue;
                }
            }
            if let Some(ref st) = query.status {
                if !st.is_empty() && st != "all" && row["to_status"].as_str() != Some(st.as_str()) {
                    continue;
                }
            }
            if let Some(ref d) = query.date {
                if !d.is_empty() && !row["as_of_date"].as_str().unwrap_or("").starts_with(d)
                    && !row["created_at"].as_str().unwrap_or("").starts_with(d)
                {
                    continue;
                }
            }
            events.push(row);
        }
        Ok::<Value, rusqlite::Error>(json!({ "history": events }))
    });
    match res {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))),
    }
}

#[derive(Deserialize)]
struct IngestPayload {
    format: String, // "csv" | "json"
    source_name: String,
    data: String,
}

async fn post_ingest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<IngestPayload>,
) -> impl IntoResponse {
    let tenant = tenant_from_headers(&headers);
    let res = state.db.with_conn(|conn| match payload.format.as_str() {
        "csv" => ingest_csv_requests(conn, &tenant, &payload.source_name, &payload.data, "custom"),
        "json" => ingest_json_observations(conn, &tenant, &payload.source_name, &payload.data),
        other => Err(crate::ingest::IngestError::Schema(format!(
            "Unsupported format: {other}"
        ))),
    });
    match res {
        Ok(rep) => (StatusCode::OK, Json(json!(rep))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))),
    }
}
