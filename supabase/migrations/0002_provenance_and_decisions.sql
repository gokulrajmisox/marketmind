-- Migration 0002: Evidence Provenance, Agent Execution, and Append-Only Decision Lifecycle

BEGIN;

CREATE TABLE IF NOT EXISTS evidence_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    as_of_date DATE NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    record_count INTEGER NOT NULL CHECK (record_count >= 0),
    retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, case_id, as_of_date, snapshot_sha256)
);

CREATE TABLE IF NOT EXISTS evidence_records (
    evidence_record_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES evidence_snapshots(snapshot_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    source_table TEXT NOT NULL,
    original_value JSONB NOT NULL,
    normalized_value JSONB NOT NULL,
    transformation TEXT NOT NULL,
    reporting_period_start DATE,
    reporting_period_end DATE,
    retrieval_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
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
    prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
    completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
    latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
    status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'partial')),
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
    category TEXT NOT NULL CHECK (category IN (
        'increase_budget',
        'reduce_budget',
        'reallocate_budget',
        'test_new_creative',
        'monitor_performance',
        'insufficient_evidence',
        'keep_budget_unallocated'
    )),
    status TEXT NOT NULL CHECK (status IN (
        'generated',
        'pending_review',
        'approved',
        'rejected',
        'modified',
        'implemented',
        'outcome_recorded',
        'evaluated'
    )),
    summary TEXT NOT NULL,
    situation_summary TEXT NOT NULL,
    rationale TEXT NOT NULL,
    unallocated_budget_usd NUMERIC(14, 4) NOT NULL CHECK (unallocated_budget_usd >= 0),
    creative_recommendations JSONB NOT NULL DEFAULT '[]'::jsonb,
    comparisons JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, case_id, version_number)
);

CREATE TABLE IF NOT EXISTS allocation_records (
    allocation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    ad_id TEXT NOT NULL REFERENCES ads(ad_id) ON DELETE RESTRICT,
    scope_id TEXT NOT NULL REFERENCES case_scopes(scope_id) ON DELETE RESTRICT,
    allocation_usd NUMERIC(14, 4) NOT NULL CHECK (allocation_usd >= 0),
    currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
    allocation_kind TEXT NOT NULL DEFAULT 'recommended' CHECK (allocation_kind IN ('current', 'recommended', 'custom_scenario', 'confirmed'))
);

CREATE TABLE IF NOT EXISTS constraint_validation_records (
    validation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    constraint_name TEXT NOT NULL,
    constraint_type TEXT NOT NULL CHECK (constraint_type IN ('secondary_metric', 'budget_cap', 'scope_cap', 'ad_limit', 'eligibility', 'cutoff_date')),
    operator TEXT,
    threshold_value NUMERIC(14, 4),
    observed_value NUMERIC(14, 4),
    passed BOOLEAN,
    status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'pending', 'unavailable')),
    detail TEXT NOT NULL,
    validated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
    event_type TEXT NOT NULL CHECK (event_type IN (
        'recommendation_created',
        'evidence_reviewed',
        'decision_approved',
        'decision_rejected',
        'decision_modified',
        'budget_change_confirmed',
        'outcome_recorded',
        'decision_evaluated'
    )),
    notes TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS approval_feedback (
    feedback_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE CASCADE,
    reviewer_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('approved', 'rejected', 'modified')),
    reason_code TEXT,
    reason_text TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS actual_outcome_records (
    actual_outcome_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
    decision_id TEXT NOT NULL REFERENCES decision_records(decision_id) ON DELETE RESTRICT,
    case_id TEXT NOT NULL REFERENCES marketing_requests(case_id) ON DELETE CASCADE,
    observed_spend_usd NUMERIC(14, 4) NOT NULL CHECK (observed_spend_usd >= 0),
    qualifying_outcomes INTEGER NOT NULL CHECK (qualifying_outcomes >= 0),
    observed_primary_value NUMERIC(14, 4),
    observed_secondary_pct NUMERIC(8, 4),
    met_secondary_limit BOOLEAN,
    observation_window_start DATE NOT NULL,
    observation_window_end DATE NOT NULL,
    notes TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations (version, description, checksum)
VALUES ('0002', 'Evidence provenance, append-only decision lifecycle, and actual outcomes', 'mm-0002-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
