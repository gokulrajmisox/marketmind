use marketmind_backend::canonical::{AllocationInput, DecisionStatus};
use marketmind_backend::db::DbPool;
use marketmind_backend::decisions::{
    review_decision, transition_status_with_outcome, validate_allocations, DecisionError,
    OutcomeInput, ReviewRequest,
};
use marketmind_backend::ingest::{
    ensure_tenant, ingest_csv_requests, ingest_json_observations,
};
use marketmind_backend::provenance::{create_or_reuse_snapshot, EvidenceItemInput};
use rusqlite::params;
use serde_json::json;
use std::sync::Arc;
use std::thread;

fn seed_campaign_and_scope(db: &DbPool, tenant_id: &str, campaign_id: &str, currency: &str) {
    db.with_conn(|conn| {
        ensure_tenant(conn, tenant_id, tenant_id).unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO clients (client_id, tenant_id, name, default_currency) VALUES (?1, ?2, ?3, ?4)",
            params![format!("client_{campaign_id}"), tenant_id, "Test Brand", currency],
        )
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO campaigns (campaign_id, tenant_id, client_id, title, brand, currency)
             VALUES (?1, ?2, ?3, 'Test Campaign', 'Test Brand', ?4)",
            params![campaign_id, tenant_id, format!("client_{campaign_id}"), currency],
        )
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO ads (ad_id, tenant_id, campaign_id, ad_source, brand) VALUES ('ad_01', ?1, ?2, 'campaign', 'Test Brand')",
            params![tenant_id, campaign_id],
        )
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO case_scopes (scope_id, tenant_id, country, audience, platform, channel, eligible, max_spend_usd)
             VALUES ('scope_01', ?1, 'US', 'developers', 'Meta', 'feed', 1, 100.0)",
            params![tenant_id],
        )
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO metric_definitions (metric_key, tenant_id, platform, display_name, unit, numerator_definition, attribution_window_days)
             VALUES ('uninstall_rate', ?1, 'canonical', '7d Uninstall Rate', 'percent', 'uninstalls', 7)",
            params![tenant_id],
        )
        .unwrap();
    });
}

#[test]
fn test_duplicate_imports_and_repeated_ingestion_idempotency() {
    let db = DbPool::open_in_memory().unwrap();
    db.run_migrations().unwrap();
    seed_campaign_and_scope(&db, "tenant_a", "campaign_01", "USD");

    let csv_payload = "\
case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,secondary_metric,secondary_operator,secondary_limit_pct
case_01,campaign_01,Where to spend?,2026-06-05,2026-06-07,150,cost_per_outcome,orders,uninstall_rate,<=,10
case_01,campaign_01,Duplicate row in same batch,2026-06-05,2026-06-07,150,cost_per_outcome,orders,uninstall_rate,<=,10
";

    let rep1 = db
        .with_conn(|conn| ingest_csv_requests(conn, "tenant_a", "batch1.csv", csv_payload, "custom"))
        .unwrap();
    assert_eq!(rep1.accepted_records, 1);
    assert_eq!(rep1.duplicate_records, 1);

    // Repeated ingestion of exact same batch must be idempotent
    let rep2 = db
        .with_conn(|conn| ingest_csv_requests(conn, "tenant_a", "batch1.csv", csv_payload, "custom"))
        .unwrap();
    assert_eq!(rep2.status, "duplicate_batch_skipped");
    assert_eq!(rep2.batch_id, rep1.batch_id);
}

#[test]
fn test_missing_fields_invalid_metrics_currency_and_attribution_mismatches() {
    let db = DbPool::open_in_memory().unwrap();
    db.run_migrations().unwrap();
    seed_campaign_and_scope(&db, "tenant_a", "campaign_01", "USD");

    // 1. CSV missing fields & currency mismatch
    let bad_csv = "\
case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,secondary_metric,secondary_operator,secondary_limit_pct,currency
,campaign_01,Missing case id,2026-06-05,2026-06-07,100,cost_per_outcome,orders,uninstall_rate,<=,10,USD
case_eur,campaign_01,Wrong currency,2026-06-05,2026-06-07,100,cost_per_outcome,orders,uninstall_rate,<=,10,EUR
";
    let csv_rep = db
        .with_conn(|conn| ingest_csv_requests(conn, "tenant_a", "bad.csv", bad_csv, "custom"))
        .unwrap();
    assert_eq!(csv_rep.accepted_records, 0);
    assert_eq!(csv_rep.error_records, 2);
    assert_eq!(csv_rep.errors[0].error_code, "MISSING_REQUIRED_FIELD");
    assert_eq!(csv_rep.errors[1].error_code, "CURRENCY_MISMATCH");

    // 2. JSON invalid metric (>100%), attribution mismatch (14d vs 7d), stale/post-cutoff
    let obs_json = json!([
        {
            "source_id": "obs_bad_metric",
            "ad_id": "ad_01",
            "scope_id": "scope_01",
            "metric_key": "uninstall_rate",
            "raw_value": 142.5,
            "unit": "percent",
            "reported_on": "2026-06-04"
        },
        {
            "source_id": "obs_attr_mismatch",
            "ad_id": "ad_01",
            "scope_id": "scope_01",
            "metric_key": "uninstall_rate",
            "raw_value": 4.2,
            "unit": "percent",
            "attribution_window_days": 14,
            "reported_on": "2026-06-04"
        },
        {
            "source_id": "obs_stale",
            "ad_id": "ad_01",
            "scope_id": "scope_01",
            "metric_key": "uninstall_rate",
            "raw_value": 4.0,
            "unit": "percent",
            "reporting_period_start": "2026-01-01",
            "reporting_period_end": "2026-01-05",
            "reported_on": "2026-01-05",
            "stale_before_date": "2026-05-01"
        }
    ])
    .to_string();

    let json_rep = db
        .with_conn(|conn| ingest_json_observations(conn, "tenant_a", "obs.json", &obs_json))
        .unwrap();
    assert_eq!(json_rep.accepted_records, 0);
    assert_eq!(json_rep.error_records, 3);
    let codes: Vec<&str> = json_rep.errors.iter().map(|e| e.error_code.as_str()).collect();
    assert_eq!(
        codes,
        vec!["INVALID_METRIC_VALUE", "ATTRIBUTION_MISMATCH", "STALE_OBSERVATION"]
    );
}

#[test]
fn test_concurrent_imports() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("concurrent.db");
    let db = DbPool::open(&db_path).unwrap();
    db.run_migrations().unwrap();
    seed_campaign_and_scope(&db, "tenant_c", "campaign_01", "USD");

    let shared_db = Arc::new(db);
    let mut handles = Vec::new();
    for i in 0..6 {
        let pool = Arc::clone(&shared_db);
        handles.push(thread::spawn(move || {
            let csv = format!(
                "case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,secondary_metric,secondary_operator,secondary_limit_pct\ncase_c_{i},campaign_01,Q{i},2026-06-05,2026-06-07,100,cost_per_outcome,orders,uninstall_rate,<=,10\n"
            );
            pool.with_conn(|conn| {
                ingest_csv_requests(conn, "tenant_c", &format!("f_{i}.csv"), &csv, "custom")
            })
            .unwrap()
        }));
    }
    for h in handles {
        let rep = h.join().unwrap();
        assert_eq!(rep.accepted_records, 1);
    }
    let count: i64 = shared_db.with_conn(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM marketing_requests WHERE tenant_id = 'tenant_c'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert_eq!(count, 6);
}

#[test]
fn test_decision_versioning_evidence_reproducibility_and_tenant_isolation() {
    let db = DbPool::open_in_memory().unwrap();
    db.run_migrations().unwrap();
    seed_campaign_and_scope(&db, "tenant_alpha", "campaign_01", "USD");
    seed_campaign_and_scope(&db, "tenant_beta", "campaign_01", "USD");

    let csv_a = "case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,secondary_metric,secondary_operator,secondary_limit_pct\ncase_iso,campaign_01,Allocate $100,2026-06-05,2026-06-07,100,cost_per_outcome,orders,uninstall_rate,<=,10\n";
    db.with_conn(|conn| ingest_csv_requests(conn, "tenant_alpha", "a.csv", csv_a, "custom"))
        .unwrap();

    // Evidence reproducibility: identical items produce identical snapshot SHA-256 and reuse snapshot
    let items = vec![
        EvidenceItemInput {
            source_id: "rep_2".into(),
            source_table: "outcome_reports".into(),
            original_value: json!({"count": 10}),
            normalized_value: json!({"cpo": 6.0}),
            transformation: "spend/count".into(),
            reporting_period_start: Some("2026-06-01".into()),
            reporting_period_end: Some("2026-06-05".into()),
            metric_definition: Some("CPO".into()),
            comparison_limitations: None,
            statistical_method: Some("ratio".into()),
            support_note: "10 confirmed orders".into(),
        },
        EvidenceItemInput {
            source_id: "rep_1".into(),
            source_table: "secondary_reports".into(),
            original_value: json!({"num": 1, "den": 25}),
            normalized_value: json!({"rate_pct": 4.0}),
            transformation: "num/den*100".into(),
            reporting_period_start: Some("2026-06-01".into()),
            reporting_period_end: Some("2026-06-05".into()),
            metric_definition: Some("7d uninstall".into()),
            comparison_limitations: None,
            statistical_method: Some("cohort_rate".into()),
            support_note: "4% uninstall rate".into(),
        },
    ];
    let mut reversed = items.clone();
    reversed.reverse();

    let (snap1, snap2) = db.with_conn(|conn| {
        let s1 = create_or_reuse_snapshot(conn, "tenant_alpha", "case_iso", "2026-06-05", &items).unwrap();
        let s2 = create_or_reuse_snapshot(conn, "tenant_alpha", "case_iso", "2026-06-05", &reversed).unwrap();
        conn.execute(
            "INSERT INTO decision_records (decision_id, tenant_id, case_id, campaign_id, version_number, snapshot_id, model_version, category, status, summary, situation_summary, rationale, unallocated_budget_usd)
             VALUES ('dec_v1', 'tenant_alpha', 'case_iso', 'campaign_01', 1, ?1, 'v1', 'increase_budget', 'pending_review', 'Fund ad_01', 'Situation', 'Rationale', 40.0)",
            params![s1.snapshot_id],
        ).unwrap();
        conn.execute(
            "INSERT INTO allocation_records (allocation_id, tenant_id, decision_id, ad_id, scope_id, allocation_usd) VALUES ('alc_v1', 'tenant_alpha', 'dec_v1', 'ad_01', 'scope_01', 60.0)",
            [],
        ).unwrap();
        (s1, s2)
    });
    assert_eq!(snap1.snapshot_sha256, snap2.snapshot_sha256);
    assert_eq!(snap1.snapshot_id, snap2.snapshot_id);

    // Tenant isolation: tenant_beta cannot access tenant_alpha's case
    let beta_err = db
        .with_conn(|conn| validate_allocations(conn, "tenant_beta", "case_iso", &[]))
        .unwrap_err();
    assert!(matches!(beta_err, DecisionError::NotFound(_)));

    // Append-only decision versioning: modify creates v2 without overwriting v1, then approve v3, implement v4, outcome v5
    db.with_conn(|conn| {
        let v2_id = review_decision(
            conn,
            "tenant_alpha",
            "case_iso",
            &ReviewRequest {
                action: "modified".into(),
                reviewer_id: Some("alice".into()),
                reason_code: None,
                reason_text: Some("Adjusting spend to $80".into()),
                allocations: Some(vec![AllocationInput {
                    ad_id: "ad_01".into(),
                    scope_id: "scope_01".into(),
                    allocation_usd: 80.0,
                }]),
            },
        )
        .unwrap();
        assert_ne!(v2_id, "dec_v1");

        // Over-cap ($150 > $100 scope cap) must be rejected as hard constraint violation
        let over_cap = review_decision(
            conn,
            "tenant_alpha",
            "case_iso",
            &ReviewRequest {
                action: "modified".into(),
                reviewer_id: Some("alice".into()),
                reason_code: None,
                reason_text: None,
                allocations: Some(vec![AllocationInput {
                    ad_id: "ad_01".into(),
                    scope_id: "scope_01".into(),
                    allocation_usd: 150.0,
                }]),
            },
        );
        assert!(matches!(over_cap, Err(DecisionError::ConstraintViolation(_))));

        review_decision(
            conn,
            "tenant_alpha",
            "case_iso",
            &ReviewRequest {
                action: "approved".into(),
                reviewer_id: Some("alice".into()),
                reason_code: Some("approved_after_review".into()),
                reason_text: None,
                allocations: None,
            },
        )
        .unwrap();
        transition_status_with_outcome(
            conn,
            "tenant_alpha",
            "case_iso",
            None,
            DecisionStatus::Implemented,
            "ops",
            None,
        )
        .unwrap();
        transition_status_with_outcome(
            conn,
            "tenant_alpha",
            "case_iso",
            Some(&OutcomeInput {
                observed_spend_usd: 80.0,
                qualifying_outcomes: 16,
                observed_primary_value: Some(5.0),
                observed_secondary_pct: Some(3.5),
                observation_window_start: "2026-06-06".into(),
                observation_window_end: "2026-06-13".into(),
                notes: Some("Observed 16 orders at 3.5% uninstalls".into()),
            }),
            DecisionStatus::OutcomeRecorded,
            "ops",
            None,
        )
        .unwrap();

        let versions: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM decision_records WHERE tenant_id = 'tenant_alpha' AND case_id = 'case_iso'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(versions, 5);
    });
}

#[test]
fn test_database_migration_rollback() {
    let db = DbPool::open_in_memory().unwrap();
    db.run_migrations().unwrap();

    let count_applied: i64 = db.with_conn(|conn| {
        conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap()
    });
    assert_eq!(count_applied, 3);

    db.rollback_to_version("0001").unwrap();
    let remaining: i64 = db.with_conn(|conn| {
        conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap()
    });
    assert_eq!(remaining, 1);

    db.rollback_to_version("0000").unwrap();
    let table_exists: bool = db.with_conn(|conn| {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaigns')",
            [],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert!(!table_exists);
}
