# MarketMind Database Architecture Audit & Production Persistence Report

## 1. Pre-Remediation Database Audit Findings

An inspection of the existing MarketMind repository (`app.ts`, `server.ts`, `marketmind-engine/modules/api/workspaceRouter.ts`, `marketmind-engine/modules/memory/decisionMemory.ts`, `marketmind-engine/modules/storage/supabaseSync.ts`, and `supabase/migrations/0001`–`0005`) identified the following production-blocking defects:

| Audit Area | Findings Before Remediation | Production Risk |
| :--- | :--- | :--- |
| **Primary Engine & Runtime** | `workspaceRouter.ts` opened local SQLite (`node:sqlite` `DatabaseSync`) at `data/marketmind_workspace.db` locally and `/tmp/marketmind_data/marketmind_workspace.db` on Vercel (`process.env.VERCEL`). | **Critical**: Serverless `/tmp` is wiped on cold starts and redeployments; approvals, rejections, modifications, outcomes, and scenarios disappear silently. |
| **Supabase / PostgreSQL Integration** | `SupabaseWorkspaceBridge` used `@supabase/supabase-js` ONLY as a fire-and-forget write mirror (`void supabaseBridge.syncDecisionAndAudit(...)`) with empty `catch {}` blocks. It never read from PostgreSQL, had no `pg.Pool`, and had no transaction support. | **Critical**: PostgreSQL was effectively disconnected from the read path and hid all write failures behind silent catch blocks. |
| **Decision Memory Persistence** | `DecisionMemoryStore` persisted a flat JSON file (`data/decision_memory.json` or `/tmp/...`) with silent `catch {}` on read/write failure. | **High**: Not transactional, vulnerable to concurrent write corruption, ephemeral on serverless hosts. |
| **Transactions & Atomicity** | `persistDecisionAndAudit` executed `INSERT INTO ws_decisions` and `INSERT INTO ws_audit` (and `INSERT INTO ws_outcomes`) as separate non-transactional queries without `BEGIN/COMMIT/ROLLBACK`. | **Critical**: Partial writes left orphaned decisions without audit trails or outcomes without version updates. |
| **Concurrency Safety** | Reviews computed `versionNumber = decision.versionNumber + 1` in application memory without row locks (`SELECT ... FOR UPDATE`), transactions, or idempotency keys. | **High**: Concurrent approval/modification requests could race, collide on `(case_id, version_number)`, or duplicate mutations on retry. |
| **Schema & Constraints** | SQLite tables lacked `PRAGMA foreign_keys = ON`, had no financial CHECK constraints (`allocated + unallocated = budget`), no `tenant_id` / `client_id` isolation columns on `ws_*` / `mm_ws_*`, no `evaluation_records`, no `request_import_batches` / `request_import_errors`, no `idempotency_records`, and no `security_audit_logs`. | **High**: Referential integrity, financial invariants, and client isolation were not enforced at the database layer. |
| **RLS Policies** | `0005_workspace_sync.sql` enabled RLS on `mm_ws_*` tables without defining tenant/client policies; `0003_rls_and_indexes.sql` omitted `WITH CHECK` clauses and client-level filtering. | **High**: Direct non-service-role PostgreSQL/PostgREST access lacked explicit tenant + client isolation policies. |
| **Failure Visibility** | When PostgreSQL/Supabase was unreachable or unconfigured in production, the app silently fell back to an empty local SQLite database and re-seeded defaults. | **Critical**: Masked production database outages and risked serving stale/reset state as authoritative. |

---

## 2. Production PostgreSQL Architecture

MarketMind now implements a clean, environment-aware persistence architecture in `marketmind-engine/modules/storage/`:

### 2.1 Clear Production vs. Development Separation
- **Production (`postgres` mode)**:
  - Driven by `DATABASE_URL` (or `POSTGRES_URL` / `SUPABASE_DB_URL`) using `pg.Pool` with configurable pool bounds (`DB_POOL_MAX`, `DB_IDLE_TIMEOUT_MS`, `DB_CONNECTION_TIMEOUT_MS`, `DB_SSL_MODE`).
  - Uses parameterized queries (`$1, $2, ...`) exclusively across every read and write.
  - Wraps every multi-table mutation (decision creation, review/approval/rejection, implementation, outcome recording, batch request import, evaluation recording) in explicit `BEGIN` / `COMMIT` / `ROLLBACK` transactions with `SELECT ... FOR UPDATE` concurrency locking and `SET LOCAL app.current_tenant_id` / `SET LOCAL app.current_client_id` for PostgreSQL RLS enforcement.
  - **Fail-Fast Production Guard**: In production (`NODE_ENV=production` or `VERCEL_ENV=production`), if `DATABASE_URL` is missing or PostgreSQL is unreachable (unless `ALLOW_SQLITE_IN_PRODUCTION=true` is explicitly opted into for non-production preview runs), MarketMind **refuses to silently switch to an empty ephemeral database**. Startup fails safely or returns `503 Service Unavailable` with explicit diagnostics on `/api/v1/database/health`.
- **Development / Local Test (`sqlite` mode)**:
  - Uses `node:sqlite` (`DatabaseSync`) with `PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;` and explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` transactions.
  - Mirrors the exact normalized production schema, foreign keys, CHECK constraints, unique constraints, idempotency table, import error ledger, evaluation records, and security audit log so all automated tests exercise identical relational constraints locally.

### 2.2 Normalized Schema & Migration Versioning (`supabase/migrations/`)
Migrations are versioned sequentially and tracked in `schema_migrations` with SHA-256 checksums:
1. `0001_canonical_schema.sql` — `tenants`, `clients`, `campaigns`, `markets`, `ads`, `creative_versions`, `metric_definitions`, `marketing_requests`, `case_scopes`, `performance_observations`, `raw_ingestion_batches`, `raw_records`, `import_errors`.
2. `0002_provenance_and_decisions.sql` — `evidence_snapshots`, `evidence_records`, `agent_execution_records`, `decision_records`, `allocation_records`, `constraint_validation_records`, `decision_audit_records`, `approval_feedback`, `actual_outcome_records`.
3. `0003_rls_and_indexes.sql` — Performance indexes and tenant-scoped RLS across canonical tables.
4. `0005_workspace_sync.sql` — Workspace operational tables (`mm_ws_decisions`, `mm_ws_audit`, `mm_ws_scenarios`, `mm_ws_outcomes`).
5. `0006_production_hardening.sql` (NEW) — Production hardening across workspace and governance tables:
   - Adds `tenant_id`, `client_id`, `model_version`, `optimizer_version`, `request_budget_usd`, `allocated_budget_usd`, `idempotency_key`, `UNIQUE (tenant_id, case_id, version_number)`, `UNIQUE (tenant_id, idempotency_key)`, and monetary CHECK constraints (`allocated_budget_usd >= 0`, `unallocated_budget_usd >= 0`, `allocated_budget_usd <= request_budget_usd + 0.01`, `ABS(allocated_budget_usd + unallocated_budget_usd - request_budget_usd) <= 0.01`) to `mm_ws_decisions`.
   - Enforces foreign keys from `mm_ws_audit` and `mm_ws_outcomes` to `mm_ws_decisions(decision_id)` and immutable evidence snapshot hashes.
   - Adds `evaluation_records` (versioned dataset + model evaluation runs and metrics).
   - Adds `request_import_batches`, `ingested_marketing_requests`, and `request_import_errors` (preserving raw CSV input rows, duplicate detection, and per-row validation errors without silent drops).
   - Adds `idempotency_records` (preventing duplicate/replayed mutations).
   - Adds `security_audit_logs` (immutable record of sensitive mutations, exports, and authorization decisions).
   - Adds strict PostgreSQL RLS (`USING` + `WITH CHECK`) with tenant AND client-level isolation (`app.current_tenant_id`, `app.current_client_id`, or verified JWT claims).
   - Paired with `0006_rollback.sql` for deterministic downgrade.

---

## 3. Backup, Recovery & Secret Rotation Strategy

### 3.1 Backup & Point-in-Time Recovery (PITR)
- **Automated Daily Snapshots**: Enable managed PostgreSQL / Supabase daily automated backups with at least 30-day retention and WAL archiving (PITR with 1-minute RPO).
- **Pre-Migration Backup Gate**: Before executing `npm run db:migrate` in production, take a logical `pg_dump --format=custom --no-owner --no-privileges` snapshot to encrypted object storage (`AES-256`, region-replicated).
- **Restore Verification Drill**: Quarterly restore test into an isolated staging database verifying row counts, `schema_migrations` checksums, and financial invariant checks (`SELECT COUNT(*) FROM mm_ws_decisions WHERE ABS(allocated_budget_usd + unallocated_budget_usd - request_budget_usd) > 0.01` must equal `0`).
- **Append-Only Audit Protection**: Application runtime role (`marketmind_app`) receives `SELECT, INSERT` on `mm_ws_audit`, `security_audit_logs`, `evaluation_records`, and `mm_ws_decisions` (no `DELETE`/`TRUNCATE` in production); schema migrations run under a separate dedicated `marketmind_migrator` role.

### 3.2 Secret Rotation Runbook
1. **Database Credentials (`DATABASE_URL`)**: Create a new least-privilege PostgreSQL role password, update secret store (Vercel / cloud secret manager), perform rolling redeploy, verify `/api/v1/database/health` reports `healthy: true`, then revoke the previous password.
2. **JWT Signing Secret (`MARKETMIND_JWT_SECRET` / `SUPABASE_JWT_SECRET`)**: Populate `MARKETMIND_JWT_SECRET_PREVIOUS` with the retiring key while setting `MARKETMIND_JWT_SECRET` to the new 256-bit key (`openssl rand -hex 32`). After the maximum token TTL expires (default 1 hour), clear `MARKETMIND_JWT_SECRET_PREVIOUS`.
3. **API Keys (`MARKETMIND_API_KEYS_JSON`)**: Add new scrypt-hashed key entries alongside expiring keys, migrate consumers, verify audit logs show zero usage of the old key ID, and remove the retired entry.
