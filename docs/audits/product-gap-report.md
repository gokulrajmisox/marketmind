# MarketMind Product Gap Report

**Audit Date:** `2026-12-13`  
**Methodology:** Direct comparison of live application runtime, automated tests, and source code against MarketMind's core promise (*"Every dollar needs evidence"*).

---

## 1. Defects Identified & Fixed During This Audit

| Severity | Finding | Root Cause | Resolution | Verification |
| --- | --- | --- | --- | --- |
| **P0 (Fixed)** | Semantic misclassification of passing observed secondary ratios (e.g. `4.16% <= 6%`) as `'infeasible'` / `meets_limit = false` when posterior probability `< 0.90` | `constraintEngine.ts` collapsed hard point-estimate compliance and Bayesian posterior confidence into a single status | Separated `observedPointCheckPassed`, `hardConstraintFeasible`, `posteriorComplianceProbability`, and `riskConfidenceStatus` across `types.ts`, `constraintEngine.ts`, `officialCsvExporter.ts`, and `workspaceRouter.ts` | Verified by `adversarial.test.ts` Scenarios 21–28 (`37/37` passed) |
| **P0 (Fixed)** | Engine allocated `0/500` scored requests when loading HackerRank dataset via generic store | `hackerrankBridge.ts` lacked strict `case_id`-scoped evidence store (`scope.caseId === req.caseId`) and read naive `[0]` outcome row instead of latest settled report `<= as_of` | Implemented `buildCaseEvidenceStore(dataset, request)` and wired it into `officialCsvExporter.ts` and `workspaceRouter.ts` | Allocations rose to `251/500` scored (`$32,328`) and `8/37` sample (`$962`) with `0.00%` constraint violations |
| **P1 (Fixed)** | `/recommendations` displayed `$4,407` Recommended Spend while `/overview` displayed `$35,050` | `GET /api/v1/decisions` fell back to `unallocatedBudgetUsd = r.budgetUsd` for 470 unseeded cases instead of calling `resolveDecisionForRequest()` | Updated `GET /api/v1/decisions` in `workspaceRouter.ts` to use `resolveDecisionForRequest()` | Visual Playwright verification confirmed exact `$35,050` / `$40,913` match across `/overview` and `/recommendations` |
| **P1 (Fixed)** | Independent Auditor trusted precomputed `constraintCheck` booleans | `independentAuditor.ts` Check #7 did not independently recompute observed ratios from raw `normalizedRecords` | Added independent raw-record ratio recomputation (Check #7) and exact BigInt micro-USD reconciliation (Check #8) | Verified by `adversarial.test.ts` Scenario 28 catching forged `constraintCheck` flags |
| **P2 (Fixed)** | `/budget` header showed `· (case_01)` missing brand/title & threw `403` on local port `3002` | `GET /api/v1/budget-planner` omitted `brand` & `campaignTitle` on `activeDetail.request`; dev CORS defaults omitted `3002` | Enriched `activeDetail.request` in `workspaceRouter.ts` and added `3002` to non-production CORS defaults in `envConfig.ts` | Verified live on `/budget`: `0` console errors, full Starbucks header & live counterfactual simulation |

---

## 2. Remaining Open Gaps (Honest Disclosure)

### P1 — Deployment & Production Readiness Gaps
1. **Live PostgreSQL Migration Verification Pending:** While `supabase/migrations/0001–0006` and `PostgresWorkspaceRepository` are implemented and verified against SQL syntax/constraint checks and SQLite WAL parity tests, **no PostgreSQL daemon is available in the local container**. Before production cutover, `npm run db:migrate` and `persistence.test.ts` must be executed against the target staging PostgreSQL/Supabase instance (`DATABASE_URL`).
2. **Pre-Seeded SQLite Cache Row (`case_189`):** One pre-seeded SQLite row in `data/marketmind_workspace.db` (`case_189`, GitHub) carried a `pending` secondary check on a `$130` allocation, causing `/api/v1/evaluation?split=scored` to flag `499/500` (`99.8%`, `1 audit exception`). Freshly generated official CSV exports (`officialCsvExporter.ts`) pass `500/500` (`100%`). Clearing or re-seeding stale `data/marketmind_workspace.db` rows before production launch removes this legacy exception.

### P2 — Product & Modeling Tradeoffs
3. **Conservatism vs. Coverage on Small-Denominator Scopes (Track 2):** On `dataset/sample_marketing_requests.csv` (`n=37`), many historical scopes contain only `15–25` observations. Under Model E's strict `P(compliant) >= 0.90` Bayesian risk gate, Model E achieves `100%` correct abstention on unsafe cases (`n=2`) and `0%` unsupported allocations, but exhibits a `77.1%` abstention rate on the 35 allocatable reference plans compared to point-estimate Baseline B (`0%` false abstention, but `32.4%` unsupported allocations). Offering an explicit, auditable risk-tolerance preset (e.g., *Strict 90%* vs *Balanced 75%*) in future releases would let teams calibrate this tradeoff explicitly without hiding uncertainty.
4. **No Live Post-Launch Ad Platform Connector:** Realized post-intervention outcomes must currently be submitted via `POST /api/v1/decisions/:caseId/outcome`; automated Meta/Google Ads spend-and-outcome ingestion is out of scope for the current challenge dataset.

### P3 — Repository Maintenance & Simplification
5. **Dual Frontend Shells & Parallel Rust Crate:** The repository retains root `src/App.tsx` (a lightweight Vite API status page served by `server.ts` on port `3000`) alongside the full Next.js 16 workspace in `frontend/`, plus an independent Rust crate in `backend/`. These are documented clearly in `docs/architecture/repository-structure.md` rather than deleted destructively so existing scripts and deployments remain intact.
6. **Legacy CSV Fixture Reference:** `public/assets/aistudio/marketing_requests_d45e308c.csv` is retained because legacy unit/benchmark tests reference it directly.
