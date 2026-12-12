-- Migration 0003: Indexes and Database-Enforced Tenant Isolation (RLS)

BEGIN;

CREATE INDEX IF NOT EXISTS idx_clients_tenant ON clients (tenant_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_tenant_client ON campaigns (tenant_id, client_id);
CREATE INDEX IF NOT EXISTS idx_ads_tenant_campaign ON ads (tenant_id, campaign_id);
CREATE INDEX IF NOT EXISTS idx_creative_versions_ad ON creative_versions (tenant_id, ad_id);
CREATE INDEX IF NOT EXISTS idx_requests_tenant_campaign ON marketing_requests (tenant_id, campaign_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_scopes_tenant_case ON case_scopes (tenant_id, case_id);
CREATE INDEX IF NOT EXISTS idx_obs_tenant_ad_scope ON performance_observations (tenant_id, ad_id, scope_id, reported_on DESC);
CREATE INDEX IF NOT EXISTS idx_obs_pending ON performance_observations (tenant_id, status) WHERE status IN ('pending', 'partial_window');
CREATE INDEX IF NOT EXISTS idx_snapshots_case ON evidence_snapshots (tenant_id, case_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_records_snapshot ON evidence_records (tenant_id, snapshot_id);
CREATE INDEX IF NOT EXISTS idx_decisions_tenant_status ON decision_records (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_case_version ON decision_records (tenant_id, case_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_allocations_decision ON allocation_records (tenant_id, decision_id);
CREATE INDEX IF NOT EXISTS idx_audit_decision ON decision_audit_records (tenant_id, decision_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_outcomes_decision ON actual_outcome_records (tenant_id, decision_id, recorded_at DESC);

-- Enable & Force Row-Level Security across all tenant-scoped tables
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'clients', 'campaigns', 'markets', 'ads', 'creative_versions',
        'metric_definitions', 'marketing_requests', 'case_scopes',
        'performance_observations', 'raw_ingestion_batches', 'raw_records',
        'import_errors', 'evidence_snapshots', 'evidence_records',
        'agent_execution_records', 'decision_records', 'allocation_records',
        'constraint_validation_records', 'decision_audit_records',
        'approval_feedback', 'actual_outcome_records'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation_policy ON %I USING (tenant_id = COALESCE(current_setting(''app.current_tenant_id'', true), ((select auth.jwt()) ->> ''tenant_id'')));',
            tbl
        );
    END LOOP;
END $$;

INSERT INTO schema_migrations (version, description, checksum)
VALUES ('0003', 'Performance indexes and database-enforced tenant RLS policies', 'mm-0003-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
