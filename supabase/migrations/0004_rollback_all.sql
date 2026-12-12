-- Rollback script for MarketMind schema migrations (0003 -> 0002 -> 0001)
BEGIN;

DROP TABLE IF EXISTS actual_outcome_records CASCADE;
DROP TABLE IF EXISTS approval_feedback CASCADE;
DROP TABLE IF EXISTS decision_audit_records CASCADE;
DROP TABLE IF EXISTS constraint_validation_records CASCADE;
DROP TABLE IF EXISTS allocation_records CASCADE;
DROP TABLE IF EXISTS decision_records CASCADE;
DROP TABLE IF EXISTS agent_execution_records CASCADE;
DROP TABLE IF EXISTS evidence_records CASCADE;
DROP TABLE IF EXISTS evidence_snapshots CASCADE;
DROP TABLE IF EXISTS import_errors CASCADE;
DROP TABLE IF EXISTS raw_records CASCADE;
DROP TABLE IF EXISTS raw_ingestion_batches CASCADE;
DROP TABLE IF EXISTS performance_observations CASCADE;
DROP TABLE IF EXISTS case_scopes CASCADE;
DROP TABLE IF EXISTS marketing_requests CASCADE;
DROP TABLE IF EXISTS metric_definitions CASCADE;
DROP TABLE IF EXISTS creative_versions CASCADE;
DROP TABLE IF EXISTS ads CASCADE;
DROP TABLE IF EXISTS markets CASCADE;
DROP TABLE IF EXISTS campaigns CASCADE;
DROP TABLE IF EXISTS clients CASCADE;
DROP TABLE IF EXISTS tenants CASCADE;
DROP TABLE IF EXISTS schema_migrations CASCADE;

COMMIT;
