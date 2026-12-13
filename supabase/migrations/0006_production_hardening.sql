-- Migration 0006: Production Persistence Hardening, Governance Tables, Financial Constraints & Tenant/Client RLS
-- Backward-compatible with Migrations 0001-0005.

BEGIN;

-- 1. Harden mm_ws_decisions with tenant/client isolation, model/optimizer versioning,
--    idempotency key, and monetary reconciliation constraints.
ALTER TABLE mm_ws_decisions
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    ADD COLUMN IF NOT EXISTS client_id TEXT NOT NULL DEFAULT 'unknown_client',
    ADD COLUMN IF NOT EXISTS model_version TEXT NOT NULL DEFAULT 'marketmind-v2.0',
    ADD COLUMN IF NOT EXISTS optimizer_version TEXT NOT NULL DEFAULT 'concave-marginal-v2',
    ADD COLUMN IF NOT EXISTS request_budget_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS allocated_budget_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'uq_mm_ws_decisions_tenant_case_ver'
    ) THEN
        ALTER TABLE mm_ws_decisions
            ADD CONSTRAINT uq_mm_ws_decisions_tenant_case_ver UNIQUE (tenant_id, case_id, version_number);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mm_ws_decisions_budget_nonneg'
    ) THEN
        ALTER TABLE mm_ws_decisions
            ADD CONSTRAINT chk_mm_ws_decisions_budget_nonneg
            CHECK (
                request_budget_usd >= 0
                AND allocated_budget_usd >= 0
                AND unallocated_budget_usd >= 0
                AND (request_budget_usd = 0 OR allocated_budget_usd <= request_budget_usd + 0.01)
                AND (request_budget_usd = 0 OR ABS((allocated_budget_usd + unallocated_budget_usd) - request_budget_usd) <= 0.01)
            );
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mm_ws_decisions_idempotency
    ON mm_ws_decisions (tenant_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mm_ws_decisions_tenant_client_case
    ON mm_ws_decisions (tenant_id, client_id, case_id, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_mm_ws_decisions_tenant_campaign
    ON mm_ws_decisions (tenant_id, campaign_id, created_at DESC);

-- 2. Harden mm_ws_audit, mm_ws_scenarios, and mm_ws_outcomes with tenant_id, client_id, and FK integrity.
ALTER TABLE mm_ws_audit
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    ADD COLUMN IF NOT EXISTS client_id TEXT NOT NULL DEFAULT 'unknown_client',
    ADD COLUMN IF NOT EXISTS actor_role TEXT NOT NULL DEFAULT 'analyst',
    ADD COLUMN IF NOT EXISTS metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_mm_ws_audit_decision'
    ) THEN
        ALTER TABLE mm_ws_audit
            ADD CONSTRAINT fk_mm_ws_audit_decision
            FOREIGN KEY (decision_id) REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mm_ws_audit_tenant_client_time
    ON mm_ws_audit (tenant_id, client_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mm_ws_audit_tenant_campaign
    ON mm_ws_audit (tenant_id, campaign_id, created_at DESC);

ALTER TABLE mm_ws_scenarios
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    ADD COLUMN IF NOT EXISTS client_id TEXT NOT NULL DEFAULT 'unknown_client',
    ADD COLUMN IF NOT EXISTS campaign_id TEXT NOT NULL DEFAULT 'unknown_campaign',
    ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'system';

CREATE INDEX IF NOT EXISTS idx_mm_ws_scenarios_tenant_client
    ON mm_ws_scenarios (tenant_id, client_id, case_id, created_at DESC);

ALTER TABLE mm_ws_outcomes
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    ADD COLUMN IF NOT EXISTS client_id TEXT NOT NULL DEFAULT 'unknown_client',
    ADD COLUMN IF NOT EXISTS campaign_id TEXT NOT NULL DEFAULT 'unknown_campaign',
    ADD COLUMN IF NOT EXISTS recorded_by TEXT NOT NULL DEFAULT 'system';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_mm_ws_outcomes_decision'
    ) THEN
        ALTER TABLE mm_ws_outcomes
            ADD CONSTRAINT fk_mm_ws_outcomes_decision
            FOREIGN KEY (decision_id) REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_mm_ws_outcomes_nonneg'
    ) THEN
        ALTER TABLE mm_ws_outcomes
            ADD CONSTRAINT chk_mm_ws_outcomes_nonneg
            CHECK (observed_spend_usd >= 0 AND qualifying_outcomes >= 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mm_ws_outcomes_tenant_case
    ON mm_ws_outcomes (tenant_id, client_id, case_id, recorded_at DESC);

-- 3. Immutable Decision Evidence Snapshots for workspace decisions
CREATE TABLE IF NOT EXISTS mm_ws_evidence_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    client_id TEXT NOT NULL,
    decision_id TEXT NOT NULL REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT,
    case_id TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    source_observation_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    reporting_periods_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence_payload_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    statistical_assumptions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    uncertainty_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, decision_id)
);

CREATE INDEX IF NOT EXISTS idx_mm_ws_evidence_tenant_case
    ON mm_ws_evidence_snapshots (tenant_id, client_id, case_id, created_at DESC);

-- 4. Request Ingestion Batches, Preserved Input Requests, and Validation Error Ledger
CREATE TABLE IF NOT EXISTS request_import_batches (
    batch_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    source_name TEXT NOT NULL,
    dataset_version TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    imported_by TEXT NOT NULL,
    total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
    valid_rows INTEGER NOT NULL CHECK (valid_rows >= 0),
    invalid_rows INTEGER NOT NULL CHECK (invalid_rows >= 0),
    duplicate_rows INTEGER NOT NULL CHECK (duplicate_rows >= 0),
    rejected_rows INTEGER NOT NULL CHECK (rejected_rows >= 0),
    processing_duration_ms INTEGER NOT NULL CHECK (processing_duration_ms >= 0),
    status TEXT NOT NULL CHECK (status IN ('completed', 'completed_with_errors', 'failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_request_import_batches_tenant_time
    ON request_import_batches (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ingested_marketing_requests (
    request_pk TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    batch_id TEXT NOT NULL REFERENCES request_import_batches(batch_id) ON DELETE CASCADE,
    case_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    dataset_version TEXT NOT NULL,
    budget_usd NUMERIC(14, 4) NOT NULL CHECK (budget_usd >= 0),
    primary_objective TEXT NOT NULL CHECK (primary_objective IN ('cost_per_outcome', 'net_value', 'max_confirmed_outcomes')),
    secondary_constraint TEXT NOT NULL,
    as_of_date DATE NOT NULL,
    decision_deadline DATE NOT NULL CHECK (decision_deadline >= as_of_date),
    processing_status TEXT NOT NULL DEFAULT 'validated' CHECK (processing_status IN ('validated', 'processed', 'failed', 'duplicate')),
    original_request_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, batch_id, case_id)
);

CREATE INDEX IF NOT EXISTS idx_ingested_requests_tenant_client_case
    ON ingested_marketing_requests (tenant_id, client_id, case_id);

CREATE TABLE IF NOT EXISTS request_import_errors (
    error_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    batch_id TEXT NOT NULL REFERENCES request_import_batches(batch_id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL CHECK (row_number >= 1),
    case_id TEXT,
    error_code TEXT NOT NULL,
    error_message TEXT NOT NULL,
    raw_row_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_request_import_errors_batch
    ON request_import_errors (tenant_id, batch_id, row_number ASC);

-- 5. Evaluation Records (persistent audit scorecards)
CREATE TABLE IF NOT EXISTS evaluation_records (
    evaluation_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    dataset_version TEXT NOT NULL,
    model_version TEXT NOT NULL,
    optimizer_version TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('scored', 'sample', 'all', 'custom')),
    total_cases INTEGER NOT NULL CHECK (total_cases >= 0),
    passed_cases INTEGER NOT NULL CHECK (passed_cases >= 0),
    failed_cases INTEGER NOT NULL CHECK (failed_cases >= 0),
    metrics_json JSONB NOT NULL,
    validation_results_json JSONB NOT NULL,
    executed_by TEXT NOT NULL DEFAULT 'system',
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_evaluation_records_tenant_time
    ON evaluation_records (tenant_id, executed_at DESC);

-- 6. Idempotency Store (replay & duplicate mutation protection)
CREATE TABLE IF NOT EXISTS idempotency_records (
    idempotency_key TEXT NOT NULL,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    route TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    response_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (tenant_id, route, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires
    ON idempotency_records (expires_at);

-- 7. Security & Export Audit Log
CREATE TABLE IF NOT EXISTS security_audit_logs (
    audit_log_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'mm_default',
    client_id TEXT,
    actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT,
    http_method TEXT NOT NULL,
    route TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    ip_hash TEXT,
    idempotency_key TEXT,
    detail_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_tenant_time
    ON security_audit_logs (tenant_id, created_at DESC);

-- 8. Database-Enforced Tenant + Optional Client Row-Level Security on Workspace & Governance Tables
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'mm_ws_decisions',
        'mm_ws_audit',
        'mm_ws_scenarios',
        'mm_ws_outcomes',
        'mm_ws_evidence_snapshots',
        'ingested_marketing_requests'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS mm_tenant_client_isolation ON %I;', tbl);
        EXECUTE format(
            $pol$
            CREATE POLICY mm_tenant_client_isolation ON %I
            USING (
                tenant_id = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), ((select auth.jwt()) ->> 'tenant_id'))
                AND (
                    COALESCE(NULLIF(current_setting('app.current_client_id', true), ''), ((select auth.jwt()) ->> 'client_id'), '*') = '*'
                    OR client_id = COALESCE(NULLIF(current_setting('app.current_client_id', true), ''), ((select auth.jwt()) ->> 'client_id'))
                )
            )
            WITH CHECK (
                tenant_id = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), ((select auth.jwt()) ->> 'tenant_id'))
                AND (
                    COALESCE(NULLIF(current_setting('app.current_client_id', true), ''), ((select auth.jwt()) ->> 'client_id'), '*') = '*'
                    OR client_id = COALESCE(NULLIF(current_setting('app.current_client_id', true), ''), ((select auth.jwt()) ->> 'client_id'))
                )
            );
            $pol$,
            tbl
        );
    END LOOP;

    FOREACH tbl IN ARRAY ARRAY[
        'request_import_batches',
        'request_import_errors',
        'evaluation_records',
        'idempotency_records',
        'security_audit_logs'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS mm_tenant_only_isolation ON %I;', tbl);
        EXECUTE format(
            $pol$
            CREATE POLICY mm_tenant_only_isolation ON %I
            USING (
                tenant_id = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), ((select auth.jwt()) ->> 'tenant_id'))
            )
            WITH CHECK (
                tenant_id = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), ((select auth.jwt()) ->> 'tenant_id'))
            );
            $pol$,
            tbl
        );
    END LOOP;
END $$;

INSERT INTO schema_migrations (version, description, checksum)
VALUES ('0006', 'Production persistence hardening, evaluation/import/idempotency/audit tables, financial constraints, and tenant/client RLS', 'mm-0006-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
