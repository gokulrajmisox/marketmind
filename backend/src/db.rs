use rusqlite::{Connection, Result as SqlResult};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct DbPool {
    conn: Arc<Mutex<Connection>>,
}

pub const MIGRATION_0001_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    checksum TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
    tenant_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clients (
    client_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    industry TEXT,
    default_currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(default_currency) = 3),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
    campaign_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES clients(client_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    brand TEXT NOT NULL,
    brief_summary TEXT NOT NULL DEFAULT '',
    brief_markdown TEXT NOT NULL DEFAULT '',
    objective_summary TEXT NOT NULL DEFAULT '',
    qualifying_outcome_definition TEXT NOT NULL DEFAULT '',
    total_budget_usd REAL,
    testing_allowance_usd REAL,
    currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
    decision_deadline_rule TEXT,
    source_file TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS markets (
    market_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    country_code TEXT NOT NULL,
    region_name TEXT,
    language_code TEXT,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    device TEXT,
    os TEXT,
    age_band TEXT,
    audience_description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ads (
    ad_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
    ad_source TEXT NOT NULL CHECK (ad_source IN ('campaign', 'peer')),
    brand TEXT NOT NULL,
    platform TEXT,
    cta_label TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS creative_versions (
    creative_version_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL DEFAULT 1,
    ad_copy TEXT,
    cta_label TEXT,
    media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video', 'carousel', 'text_only')),
    media_paths TEXT NOT NULL DEFAULT '[]',
    creative_tags TEXT NOT NULL DEFAULT '[]',
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (ad_id, version_number)
);

CREATE TABLE IF NOT EXISTS metric_definitions (
    metric_key TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    platform TEXT NOT NULL DEFAULT 'canonical',
    display_name TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (unit IN ('USD', 'percent', 'count', 'ratio', 'ms')),
    numerator_definition TEXT NOT NULL,
    denominator_definition TEXT,
    attribution_window_days INTEGER,
    currency TEXT,
    description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS marketing_requests (
    case_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
    dataset_split TEXT NOT NULL CHECK (dataset_split IN ('sample', 'scored', 'custom')),
    question TEXT NOT NULL,
    as_of_date TEXT NOT NULL,
    decision_deadline TEXT NOT NULL,
    budget_usd REAL NOT NULL CHECK (budget_usd >= 0),
    currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
    objective TEXT NOT NULL CHECK (objective IN ('cost_per_outcome', 'net_value', 'max_confirmed_outcomes')),
    success_event TEXT NOT NULL,
    outcome_value_usd REAL,
    incentive_cost_usd REAL,
    secondary_metric TEXT NOT NULL,
    secondary_operator TEXT NOT NULL CHECK (secondary_operator IN ('<=', '>=')),
    secondary_limit_pct REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS case_scopes (
    scope_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT REFERENCES marketing_requests(case_id) ON DELETE SET NULL,
    market_id TEXT REFERENCES markets(market_id) ON DELETE SET NULL,
    country TEXT NOT NULL,
    region TEXT,
    audience TEXT NOT NULL,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    device TEXT,
    os TEXT,
    language TEXT,
    age_band TEXT,
    eligible INTEGER,
    max_spend_usd REAL
);

CREATE TABLE IF NOT EXISTS performance_observations (
    observation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_id TEXT NOT NULL,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES case_scopes(scope_id) ON DELETE CASCADE,
    delivery_id TEXT,
    metric_key TEXT NOT NULL,
    raw_value REAL,
    normalized_value REAL,
    numerator REAL,
    denominator REAL,
    unit TEXT NOT NULL,
    currency TEXT,
    attribution_window_days INTEGER,
    reporting_period_start TEXT NOT NULL,
    reporting_period_end TEXT NOT NULL,
    reported_on TEXT NOT NULL,
    settles_on TEXT,
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'pending', 'unavailable', 'partial_window', 'projected')),
    measurement_definition TEXT,
    raw_payload TEXT NOT NULL,
    ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (tenant_id, source_table, source_id)
);

CREATE TABLE IF NOT EXISTS raw_deliveries (
    delivery_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES case_scopes(scope_id) ON DELETE CASCADE,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE CASCADE,
    delivery_date TEXT NOT NULL,
    impressions INTEGER NOT NULL,
    clicks INTEGER NOT NULL,
    interactions INTEGER,
    video_starts INTEGER,
    spend_usd REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_ab_tests (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    comparison_id TEXT NOT NULL,
    arm_id TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    assignment_method TEXT NOT NULL,
    changed_element TEXT NOT NULL,
    held_fixed TEXT NOT NULL,
    reported_on TEXT NOT NULL,
    UNIQUE (tenant_id, comparison_id, arm_id, delivery_id)
);

CREATE TABLE IF NOT EXISTS raw_ad_limits (
    limit_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL,
    ad_id TEXT NOT NULL,
    max_spend_usd REAL,
    remaining_capacity INTEGER,
    effective_on TEXT NOT NULL,
    reported_on TEXT NOT NULL,
    reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_video_segments (
    segment_report_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    delivery_id TEXT NOT NULL,
    segment_start_ms INTEGER NOT NULL,
    segment_end_ms INTEGER NOT NULL,
    playbacks_at_start INTEGER NOT NULL,
    playbacks_at_end INTEGER NOT NULL,
    cta_clicks INTEGER,
    reported_on TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_ingestion_batches (
    batch_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    source_name TEXT NOT NULL,
    source_format TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    total_records INTEGER NOT NULL DEFAULT 0,
    accepted_records INTEGER NOT NULL DEFAULT 0,
    duplicate_records INTEGER NOT NULL DEFAULT 0,
    error_records INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    UNIQUE (tenant_id, source_name, content_sha256)
);

CREATE TABLE IF NOT EXISTS raw_records (
    raw_record_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL REFERENCES raw_ingestion_batches(batch_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    record_hash TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (tenant_id, source_table, source_id, record_hash)
);

CREATE TABLE IF NOT EXISTS import_errors (
    error_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL REFERENCES raw_ingestion_batches(batch_id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_row_ref TEXT NOT NULL,
    error_code TEXT NOT NULL,
    error_message TEXT NOT NULL,
    raw_payload TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"#;

pub const MIGRATION_0002_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS evidence_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    as_of_date TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    record_count INTEGER NOT NULL,
    retrieved_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (tenant_id, case_id, as_of_date, snapshot_sha256)
);

CREATE TABLE IF NOT EXISTS evidence_records (
    evidence_record_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES evidence_snapshots(snapshot_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    source_table TEXT NOT NULL,
    original_value TEXT NOT NULL,
    normalized_value TEXT NOT NULL,
    transformation TEXT NOT NULL,
    reporting_period_start TEXT,
    reporting_period_end TEXT,
    retrieval_timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    metric_definition TEXT,
    comparison_limitations TEXT,
    statistical_method TEXT,
    support_note TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_execution_records (
    execution_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES evidence_snapshots(snapshot_id) ON DELETE RESTRICT,
    model_provider TEXT NOT NULL,
    model_version TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    executed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS decision_records (
    decision_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    parent_decision_id TEXT REFERENCES decision_records(decision_id),
    execution_id TEXT REFERENCES agent_execution_records(execution_id),
    snapshot_id TEXT NOT NULL REFERENCES evidence_snapshots(snapshot_id) ON DELETE RESTRICT,
    model_version TEXT NOT NULL,
    category TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
        'generated', 'pending_review', 'approved', 'rejected',
        'modified', 'implemented', 'outcome_recorded', 'evaluated'
    )),
    summary TEXT NOT NULL,
    situation_summary TEXT NOT NULL,
    rationale TEXT NOT NULL,
    unallocated_budget_usd REAL NOT NULL CHECK (unallocated_budget_usd >= 0),
    decision_metrics_json TEXT NOT NULL DEFAULT '[]',
    creative_recommendations TEXT NOT NULL DEFAULT '[]',
    comparisons TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (tenant_id, case_id, version_number)
);

CREATE TABLE IF NOT EXISTS allocation_records (
    allocation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE RESTRICT,
    scope_id TEXT NOT NULL REFERENCES case_scopes(scope_id) ON DELETE RESTRICT,
    allocation_usd REAL NOT NULL CHECK (allocation_usd >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    allocation_kind TEXT NOT NULL DEFAULT 'recommended'
);

CREATE TABLE IF NOT EXISTS constraint_validation_records (
    validation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    constraint_name TEXT NOT NULL,
    constraint_type TEXT NOT NULL,
    operator TEXT,
    threshold_value REAL,
    observed_value REAL,
    passed INTEGER,
    status TEXT NOT NULL,
    detail TEXT NOT NULL,
    validated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS decision_audit_records (
    audit_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL DEFAULT 'marketing_manager',
    event_type TEXT NOT NULL,
    notes TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS approval_feedback (
    feedback_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    reviewer_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('approved', 'rejected', 'modified')),
    reason_code TEXT,
    reason_text TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS actual_outcome_records (
    actual_outcome_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE RESTRICT,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    observed_spend_usd REAL NOT NULL CHECK (observed_spend_usd >= 0),
    qualifying_outcomes INTEGER NOT NULL CHECK (qualifying_outcomes >= 0),
    observed_primary_value REAL,
    observed_secondary_pct REAL,
    met_secondary_limit INTEGER,
    observation_window_start TEXT NOT NULL,
    observation_window_end TEXT NOT NULL,
    notes TEXT,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS budget_scenarios (
    scenario_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    scenario_kind TEXT NOT NULL CHECK (scenario_kind IN ('current', 'recommended', 'hypothetical')),
    allocations_json TEXT NOT NULL,
    unallocated_budget_usd REAL NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"#;

pub const MIGRATION_0003_SQL: &str = r#"
CREATE INDEX IF NOT EXISTS idx_campaigns_tenant ON campaigns (tenant_id, client_id);
CREATE INDEX IF NOT EXISTS idx_ads_tenant_campaign ON ads (tenant_id, campaign_id);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_campaign ON marketing_requests (tenant_id, campaign_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_scopes_tenant_case ON case_scopes (tenant_id, case_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_tenant_scope_ad ON raw_deliveries (tenant_id, scope_id, ad_id);
CREATE INDEX IF NOT EXISTS idx_obs_tenant_ad_scope ON performance_observations (tenant_id, ad_id, scope_id, reported_on DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_tenant_status ON decision_records (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_case_ver ON decision_records (tenant_id, case_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_audit_decision ON decision_audit_records (tenant_id, decision_id, created_at ASC);
"#;

impl DbPool {
    pub fn open<P: AsRef<Path>>(path: P) -> SqlResult<Self> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn open_in_memory() -> SqlResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn with_conn<F, R>(&self, f: F) -> R
    where
        F: FnOnce(&mut Connection) -> R,
    {
        let mut guard = self.conn.lock().expect("database mutex poisoned");
        f(&mut guard)
    }

    pub fn run_migrations(&self) -> SqlResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(MIGRATION_0001_SQL)?;
            conn.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, description, checksum) VALUES (?1, ?2, ?3)",
                ("0001", "Canonical campaign data model", "mm-0001-v1"),
            )?;
            conn.execute_batch(MIGRATION_0002_SQL)?;
            conn.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, description, checksum) VALUES (?1, ?2, ?3)",
                ("0002", "Evidence provenance and append-only decision lifecycle", "mm-0002-v1"),
            )?;
            conn.execute_batch(MIGRATION_0003_SQL)?;
            conn.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, description, checksum) VALUES (?1, ?2, ?3)",
                ("0003", "Performance indexes", "mm-0003-v1"),
            )?;
            Ok(())
        })
    }

    pub fn rollback_to_version(&self, target_version: &str) -> SqlResult<()> {
        self.with_conn(|conn| {
            if target_version < "0003" {
                conn.execute_batch(
                    "DROP INDEX IF EXISTS idx_campaigns_tenant;
                     DROP INDEX IF EXISTS idx_ads_tenant_campaign;
                     DROP INDEX IF EXISTS idx_requests_tenant_campaign;
                     DROP INDEX IF EXISTS idx_scopes_tenant_case;
                     DROP INDEX IF EXISTS idx_deliveries_tenant_scope_ad;
                     DROP INDEX IF EXISTS idx_obs_tenant_ad_scope;
                     DROP INDEX IF EXISTS idx_decisions_tenant_status;
                     DROP INDEX IF EXISTS idx_decisions_case_ver;
                     DROP INDEX IF EXISTS idx_audit_decision;
                     DELETE FROM schema_migrations WHERE version >= '0003';",
                )?;
            }
            if target_version < "0002" {
                conn.execute_batch(
                    "DROP TABLE IF EXISTS budget_scenarios;
                     DROP TABLE IF EXISTS actual_outcome_records;
                     DROP TABLE IF EXISTS approval_feedback;
                     DROP TABLE IF EXISTS decision_audit_records;
                     DROP TABLE IF EXISTS constraint_validation_records;
                     DROP TABLE IF EXISTS allocation_records;
                     DROP TABLE IF EXISTS decision_records;
                     DROP TABLE IF EXISTS agent_execution_records;
                     DROP TABLE IF EXISTS evidence_records;
                     DROP TABLE IF EXISTS evidence_snapshots;
                     DELETE FROM schema_migrations WHERE version >= '0002';",
                )?;
            }
            if target_version == "0000" {
                conn.execute_batch(
                    "DROP TABLE IF EXISTS import_errors;
                     DROP TABLE IF EXISTS raw_records;
                     DROP TABLE IF EXISTS raw_ingestion_batches;
                     DROP TABLE IF EXISTS raw_video_segments;
                     DROP TABLE IF EXISTS raw_ad_limits;
                     DROP TABLE IF EXISTS raw_ab_tests;
                     DROP TABLE IF EXISTS raw_deliveries;
                     DROP TABLE IF EXISTS performance_observations;
                     DROP TABLE IF EXISTS case_scopes;
                     DROP TABLE IF EXISTS marketing_requests;
                     DROP TABLE IF EXISTS metric_definitions;
                     DROP TABLE IF EXISTS creative_versions;
                     DROP TABLE IF EXISTS ads;
                     DROP TABLE IF EXISTS markets;
                     DROP TABLE IF EXISTS campaigns;
                     DROP TABLE IF EXISTS clients;
                     DROP TABLE IF EXISTS tenants;
                     DROP TABLE IF EXISTS schema_migrations;",
                )?;
            }
            Ok(())
        })
    }
}
