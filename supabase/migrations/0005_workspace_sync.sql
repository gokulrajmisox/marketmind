-- Migration 0005: MarketMind Workspace Real-Time Persistence Tables
-- Syncs append-only decision versions, audit entries, hypothetical scenarios, and observed outcomes.

BEGIN;

CREATE TABLE IF NOT EXISTS mm_ws_decisions (
    decision_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    parent_decision_id TEXT,
    status TEXT NOT NULL,
    category TEXT NOT NULL,
    summary TEXT NOT NULL,
    rationale TEXT NOT NULL,
    allocations_json JSONB NOT NULL,
    unallocated_budget_usd NUMERIC(14, 4) NOT NULL,
    decision_metrics_json JSONB NOT NULL,
    creative_recommendations_json JSONB NOT NULL,
    comparisons_json JSONB NOT NULL,
    evidence_refs_json JSONB NOT NULL,
    snapshot_hash TEXT NOT NULL,
    checks_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mm_ws_decisions_case_ver
    ON mm_ws_decisions (case_id, version_number DESC);

CREATE TABLE IF NOT EXISTS mm_ws_audit (
    audit_id TEXT PRIMARY KEY,
    decision_id TEXT NOT NULL,
    case_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    brand TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    actor TEXT NOT NULL,
    event_type TEXT NOT NULL,
    reason_code TEXT,
    reason_text TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mm_ws_audit_case_time
    ON mm_ws_audit (case_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mm_ws_scenarios (
    scenario_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    name TEXT NOT NULL,
    scenario_kind TEXT NOT NULL,
    allocations_json JSONB NOT NULL,
    unallocated_budget_usd NUMERIC(14, 4) NOT NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mm_ws_scenarios_case
    ON mm_ws_scenarios (case_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mm_ws_outcomes (
    outcome_id TEXT PRIMARY KEY,
    decision_id TEXT NOT NULL,
    case_id TEXT NOT NULL,
    observed_spend_usd NUMERIC(14, 4) NOT NULL,
    qualifying_outcomes INTEGER NOT NULL,
    observed_primary_value NUMERIC(14, 4),
    observed_secondary_pct NUMERIC(8, 4),
    met_secondary_limit BOOLEAN,
    window_start DATE NOT NULL,
    window_end DATE NOT NULL,
    notes TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable RLS (service_role bypasses cleanly on backend while locking down public anon key)
ALTER TABLE mm_ws_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mm_ws_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mm_ws_scenarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE mm_ws_outcomes ENABLE ROW LEVEL SECURITY;

INSERT INTO schema_migrations (version, description, checksum)
VALUES ('0005', 'MarketMind workspace live sync tables for decisions, audit, scenarios, outcomes', 'mm-0005-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
