-- Rollback for Migration 0006: Production Persistence Hardening

BEGIN;

DROP TABLE IF EXISTS security_audit_logs CASCADE;
DROP TABLE IF EXISTS idempotency_records CASCADE;
DROP TABLE IF EXISTS evaluation_records CASCADE;
DROP TABLE IF EXISTS request_import_errors CASCADE;
DROP TABLE IF EXISTS ingested_marketing_requests CASCADE;
DROP TABLE IF EXISTS request_import_batches CASCADE;
DROP TABLE IF EXISTS mm_ws_evidence_snapshots CASCADE;

ALTER TABLE mm_ws_outcomes
    DROP CONSTRAINT IF EXISTS fk_mm_ws_outcomes_decision,
    DROP CONSTRAINT IF EXISTS chk_mm_ws_outcomes_nonneg;

ALTER TABLE mm_ws_audit
    DROP CONSTRAINT IF EXISTS fk_mm_ws_audit_decision;

ALTER TABLE mm_ws_decisions
    DROP CONSTRAINT IF EXISTS uq_mm_ws_decisions_tenant_case_ver,
    DROP CONSTRAINT IF EXISTS chk_mm_ws_decisions_budget_nonneg;

DELETE FROM schema_migrations WHERE version = '0006';

COMMIT;
