# MarketMind Production Engineering Report

**Product principle:** Every dollar needs evidence.  
**Related specifications:**
- Database Architecture & Recovery Runbook: `docs/DATABASE_ARCHITECTURE_REPORT.md`
- Official Challenge CSV Contract: `docs/OFFICIAL_CSV_CONTRACT.md`
- Environment Configuration Template: `.env.example`

---

## 1. Executive Summary

MarketMind has been hardened for production deployment across three pillars without altering frontend UX or core Bayesian/statistical allocation algorithms:

1. **Database Persistence & Schema Integrity**: Implemented `PostgresWorkspaceRepository` (`pg.Pool`, parameterized SQL, ACID transactions, `SELECT FOR UPDATE`, RLS tenant/role context via `set_config`, versioned migrations `0001`–`0006`) alongside full schema/constraint parity in `SqliteWorkspaceRepository` (WAL mode, `PRAGMA foreign_keys = ON`, `BEGIN IMMEDIATE`, CHECK/UNIQUE/FK constraints) and fail-fast production startup guards preventing silent fallback to ephemeral SQLite.
2. **Application & API Security**: Added native HS256 JWT authentication with secret rotation (`alg: none` / tampered / expired rejected), optional Supabase Auth verification, `scrypt` hashed credentials & API keys, strict RBAC (`viewer < analyst < approver < admin`), BOLA client/campaign isolation, explicit CORS allowlist, defensive HTTP security headers, payload size & mass-assignment guards, rate limiting (`429` + `Retry-After`), database-backed idempotency (`409` on key/payload conflict), and append-only security audit logging.
3. **Official HackerRank Orchestrate CSV Compliance**: Implemented strict 13-column CSV ingestion (UTF-8 BOM, RFC 4180 quotes/multiline, calendar date validation, duplicate detection, zero silent row drops), exact 8-column official output export (`OFFICIAL_HACKERRANK_OUTPUT_HEADERS`), BigInt micro-USD (`10_000n`) financial reconciliation, spreadsheet formula-injection neutralization on human text fields without mutating numeric/JSON columns, independent re-parse verification, and separated analytics CSV downloads.

---

## 2. Database Persistence Test Report

**Test suite:** `marketmind-engine/tests/production_db.test.ts`  
**Command:** `npm test` (`tsx --test marketmind-engine/tests/*.test.ts`)  
**Result:** **5 / 5 passed** (part of **56 / 56** total suite pass, 0 failed, 36.9s).

### Verified Persistence Checks
| Test Case | Verified Behavior | Result |
|---|---|---|
| SQL Migrations (`0001`–`0006` + rollback) | Verified all versioned migration SQL files and `0006_rollback.sql` exist and declare PKs, FKs, CHECK invariants, indexes, and RLS policies. | PASS |
| Production Fail-Fast Validation | Verified `assertProductionEnvironmentSafe` throws when `DATABASE_URL`, `MARKETMIND_JWT_SECRET`, or explicit `CORS_ALLOWED_ORIGINS` is missing, or when `SQLite` / wildcard `*` CORS is configured in production. | PASS |
| ACID Transactions, Rollback, Concurrency & Constraints | Verified atomic multi-table updates, full rollback on induced failure, optimistic/lock-guarded concurrency conflict handling, FK rejection, and non-negative budget CHECK constraints. | PASS |
| Full Close & Restart Durability | Closed SQLite repository completely, reopened against the same database file, and verified decisions, audit logs, outcomes, scenarios, evaluations, import batches, and security audit logs survived intact. | PASS |
| PostgreSQL Repository Guard & Health Degradation | Verified `PostgresWorkspaceRepository` requires a valid `postgresql://` URI and reports `healthy: false` with sanitized diagnostics (never silently switching to SQLite) when unreachable. | PASS |

> **Transparency Note on PostgreSQL Verification:** No local PostgreSQL daemon is installed inside this sandbox container. Live relational ACID, FK, CHECK, rollback, concurrency, and restart-durability tests executed against `SqliteWorkspaceRepository` (which mirrors the exact PostgreSQL schema and constraints). PostgreSQL migration SQL (`0001`–`0006`), `pg.Pool` connection/SSL/transaction code, RLS context plumbing, production fail-fast guards, and unreachable-DB health degradation were verified in code and automated tests; running `npm run db:migrate` against a live PostgreSQL/Supabase instance is required as part of deployment (Section 7).

---

## 3. Security Test Report

**Test suite:** `marketmind-engine/tests/security.test.ts`  
**Dependency audit:** `npm audit --omit=dev` -> **0 vulnerabilities** (`info: 0, low: 0, moderate: 0, high: 0, critical: 0`).  
**Result:** **PASS** (full live HTTP security suite in `npm test`, 2.78s).

### Verified Security Controls
| Control | Verification Performed | Result |
|---|---|---|
| Authentication (401) | Unauthenticated mutations and CSV exports return `401`; tampered, expired, and `alg: none` JWTs rejected; `scrypt` admin login and hashed API keys verified. | PASS |
| Authorization / RBAC (403) | `viewer` blocked from running/approving/exporting; `analyst` blocked from approving/rejecting; `approver` and `admin` permitted per role hierarchy. | PASS |
| BOLA / Client Isolation (403) | Client-scoped principal blocked from reading or mutating campaigns/decisions outside their authorized client scope. | PASS |
| Input Validation & Injection (400 / 413) | SQLi-shaped IDs and path traversal rejected (`400`); malformed JSON (`400`), unexpected mass-assignment keys (`400`), `__proto__`/`constructor` keys (`400`), and oversized payloads (`>512KB` -> `413`) rejected. | PASS |
| CORS Allowlist & Security Headers | Allowed origin receives explicit `Access-Control-Allow-Origin`; untrusted origin blocked (`403`); `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, and API `Content-Security-Policy` verified. | PASS |
| Method Allowlist (405) | Disallowed HTTP methods (e.g., `DELETE /api/v1/decisions/:caseId`) return `405` with `Allow` header. | PASS |
| Idempotency (200 replay / 409 conflict) | Repeated mutation with identical `Idempotency-Key` + payload replays cached response (`X-Idempotency-Replayed: true`); reusing same key with a different payload returns `409`. | PASS |
| Rate Limiting (429) | Exceeding configured auth/export/mutation threshold returns `429` with `Retry-After` and `X-RateLimit-*` headers. | PASS |
| Security Audit Trail | Auth failures, role denials, approvals, and exports persist sanitized records (without raw secrets) to `mm_ws_security_audit_logs`. | PASS |

---

## 4. Official CSV Validation Report

**Test suite:** `marketmind-engine/tests/official_csv.test.ts` + CLI `validate` / `run`  
**Result:** **7 / 7 automated CSV tests passed** + real challenge CLI validation passed.

### Verified CSV Compliance
- **Input Schema (13 exact columns)**: Validated against real `dataset/marketing_requests.csv` (500 rows) and `dataset/sample_marketing_requests.csv` (37 rows) with zero silent drops; invalid dates, duplicate `case_id`s, negative budgets, and malformed rows produce structured row-level errors.
- **Output Schema (8 exact columns)**: `case_id,allocations_json,unallocated_budget_usd,decision_metrics_json,creative_recommendations_json,comparisons_json,evidence_refs_json,rationale`.
- **Official Reference File Validation**:
  - `npm run marketmind -- validate --input dataset/sample_output.csv --requests dataset/sample_marketing_requests.csv --format official` -> **exit 0, `valid: true`, 37/37 rows, 0 errors**.
- **Full 500-Row Deterministic CLI Generation**:
  - `npm run marketmind -- run --input dataset/marketing_requests.csv --output data/.verify_official_500.csv --format official` -> **exit 0, 500/500 rows generated and independently re-parsed/validated**.
- **Financial & Safety Guarantees**:
  - BigInt micro-USD (`10_000n`) reconciliation prevents IEEE-754 floating-point drift on allocated + unallocated totals.
  - Spreadsheet formula injection (`=`, `+`, `-`, `@`, tab/CR prefixes) neutralized strictly on human-readable text (`rationale` / analytics text) without mutating JSON payloads or numeric columns.
  - Large-file stress test (2,500 rows written to disk, reopened, and validated) passed cleanly.

---

## 5. End-to-End Execution & Live Verification Report

- **E2E Pipeline (`marketmind-engine/tests/e2e_pipeline.test.ts`)**: Verified full lifecycle — CSV request import -> `POST /api/v1/decisions/run` -> `POST /api/v1/decisions/:caseId/approve` -> implement -> outcome -> evaluation -> close and restart server against the same DB -> verify persisted state & evidence snapshot -> authenticated `GET /api/v1/export/csv?scope=scored` (500 rows) -> write to disk and independently validate -> deterministic 500-row CLI run. **PASS**.
- **Full Test Suite (`npm test`)**: **56 / 56 passed, 0 failed** (36.9s).
- **TypeScript & Production Build**: `compile_applet` (`vite build`) and `lint_applet` (`tsc --noEmit`) **both passed with 0 errors**.
- **Live Dev Server (Port 3000)**:
  - Fixed port binding in `server.ts` and `envConfig.ts` to bind port `3000` (honoring `MARKETMIND_PORT` and `DEFAULT_APP_PORT` rather than colliding with nginx on `PORT=8080`).
  - `GET http://127.0.0.1:3000/api/v1/health` -> `200 OK` (`status: ok`, `totalCampaigns: 30`, `totalRequests: 537`, `persistedDecisionsCount: 67`, `databaseHealthy: true`).
  - `GET http://127.0.0.1:3000/api/v1/database/health` -> `200 OK` (`healthy: true`, `appliedMigrations: ["0001","0002","0003","0005","0006"]`).
  - `GET http://127.0.0.1:3000/` -> `200 OK` with defensive security headers and Vite SPA HTML.

---

## 6. Created & Modified Files

### Created Files
- `docs/DATABASE_ARCHITECTURE_REPORT.md`
- `docs/OFFICIAL_CSV_CONTRACT.md`
- `PRODUCTION_ENGINEERING_REPORT.md`
- `supabase/migrations/0006_production_hardening.sql`
- `supabase/migrations/0006_rollback.sql`
- `marketmind-engine/modules/statistics/decimalMath.ts`
- `marketmind-engine/modules/storage/envConfig.ts`
- `marketmind-engine/modules/storage/database.ts`
- `marketmind-engine/modules/storage/migrate.ts`
- `marketmind-engine/modules/security/auth.ts`
- `marketmind-engine/modules/security/httpSecurity.ts`
- `marketmind-engine/modules/ingestion/csvIngestion.ts`
- `marketmind-engine/modules/export/officialCsvExporter.ts`
- `marketmind-engine/tests/production_db.test.ts`
- `marketmind-engine/tests/security.test.ts`
- `marketmind-engine/tests/official_csv.test.ts`
- `marketmind-engine/tests/e2e_pipeline.test.ts`

### Modified Files
- `.env.example`
- `package.json`
- `app.ts`
- `server.ts`
- `marketmind-engine/cli.ts`
- `marketmind-engine/modules/api/workspaceRouter.ts`
- `marketmind-engine/modules/api/router.ts`
- `marketmind-engine/modules/ingestion/csvParser.ts`
- `marketmind-engine/modules/ingestion/hackerrankBridge.ts`

---

## 7. Remaining Limitations & Production Deployment Instructions

### Remaining Limitations
1. **Live PostgreSQL Integration**: Migrations `0001`–`0006` and `PostgresWorkspaceRepository` have not yet been executed against a live external PostgreSQL/Supabase instance from this container; run `npm run db:migrate` and verify `GET /api/v1/database/health` immediately upon provisioning.
2. **In-Memory Rate Limiter**: `createRateLimiter` stores sliding-window counters in process memory. For horizontally scaled multi-instance deployments, front the API with an edge/Redis-backed rate limiter.
3. **Dataset Read-Only Source**: Historical evidence tables (`dataset/*.sqlite`) remain read-only reference datasets; operational workspace state (decisions, approvals, outcomes, scenarios, evaluations, import batches, idempotency, security audit logs) persists in PostgreSQL.

### Production Deployment Steps
1. Provision a managed PostgreSQL (or Supabase Postgres) database with TLS enabled (`sslmode=require`) and automated PITR backups.
2. Configure environment variables from `.env.example` in your secrets manager (never commit `.env`):
   - `NODE_ENV=production`
   - `DATABASE_URL=postgresql://...` (and `DATABASE_MIGRATION_URL` if using a separate migration role)
   - `MARKETMIND_JWT_SECRET` (minimum 32 random bytes)
   - `CORS_ALLOWED_ORIGINS=https://your-production-domain.example`
   - `MARKETMIND_ADMIN_USERNAME` and `MARKETMIND_ADMIN_PASSWORD_HASH` (scrypt hash) or Supabase Auth credentials
3. Run database migrations:
   ```bash
   npm run db:migrate
   ```
4. Build and start the server:
   ```bash
   npm run build
   npm start
   ```
5. Verify readiness:
   - Confirm `GET /api/v1/database/health` returns `200` with `"mode": "postgres"`, `"healthy": true`, and `"appliedMigrations"` containing `"0006"`.
   - Confirm unauthenticated `GET /api/v1/export/csv` returns `401` and authenticated requests succeed according to role and client scope.
