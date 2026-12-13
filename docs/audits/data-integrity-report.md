# MarketMind Data Integrity & Numerical Correctness Report

**Audit Date:** `2026-12-13`  
**Scope:** Challenge dataset inventory, temporal anti-leakage, semantic constraint separation, exact financial reconciliation, independent audit recomputation, and official 8-column CSV contract validation.

---

## 1. Real Challenge Dataset Inventory (`dataset/`)

| Artifact | Verified Row / File Count | SHA-256 / Provenance Notes |
| --- | ---: | --- |
| `dataset/marketing_requests.csv` | **500** scored requests | `SHA-256: d45e308cdb368401...` (`as_of` range `2026-01-13` to `2026-12-20`) |
| `dataset/sample_marketing_requests.csv` | **37** worked reference requests | Paired with `dataset/sample_output.csv` (35 allocatable, 2 abstain) |
| `dataset/ads.sqlite` | **30** campaigns, **221** creatives | Real brand creative specs & approvals |
| `dataset/case_scopes.sqlite` | **1,239** case scopes | Covers all **537** unique `case_id`s (37 sample + 500 scored) |
| `dataset/delivery_report.sqlite` | **2,155** deliveries, **4,571** outcomes, **2,193** secondaries | Strict temporal cutoff `<= request.as_of` enforced in `buildCaseEvidenceStore()` |
| `dataset/ab_tests.sqlite` | **210** test arms | Paired A/B experimental arms |
| `dataset/ad_limits.sqlite` | **792** ad limits | Dated creative/scope caps filtered strictly to `effective_date <= as_of` |
| `dataset/video_segments.sqlite` | **594** video segments | Creative retention & video segment metadata |
| `dataset/campaign_briefs/*.md` | **30** markdown briefs | Authoritative brand guardrails and objective rules |
| `dataset/media/` | Real brand creative images/videos | Served via `/api/v1/media/*` (`0` broken images in browser verification) |

---

## 2. Numerical & Semantic Correctness Verification

### A. Explicit Separation of Observed vs. Posterior vs. Hard Feasibility
Previously, passing observed secondary rates (e.g., `4.16% <= 6%`) could be misclassified as `'infeasible'` / `meets_limit = false` when small sample sizes pushed Bayesian `P(compliant)` below `0.90`.

**Fixed & Verified (`constraintEngine.ts`, `types.ts`, `officialCsvExporter.ts`, `adversarial.test.ts` Scenarios 21–28):**
- `observedPointEstimatePct`: exact observed ratio (`numerator / denominator * 100`).
- `observedPointCheckPassed`: exact comparison against operator (`<=`, `<`, `>=`, `>`, `=`).
- `posteriorMeanPct` & `posteriorComplianceProbability`: Beta-Binomial posterior estimates.
- `hardConstraintFeasible`: strictly reflects observed hard feasibility (never falsely fails a passing observed ratio like `4.16% <= 6%`).
- `riskConfidenceStatus`: explicitly flags `low_confidence_caution` when observed ratio passes but posterior compliance `< 0.90`.
- `meets_limit` in official CSV output reflects `hardConstraintFeasible`.

### B. Exact Financial Reconciliation (BigInt Micro-USD)
- Implemented in `modules/validation/financialMath.ts` (`reconcileBudgetExact`, `1 USD = 1_000_000n` micro-USD) and enforced inside `independentAuditor.ts` Check #8 (`maxToleranceMicroUsd: 100n`).
- Guarantees `sum(allocations_usd) + unallocated_usd === budget_usd` with zero floating-point drift across all 500 scored requests.

### C. Independent 12-Point Auditor Recomputation
- `independentAuditor.ts` Check #7 independently recomputes observed secondary ratios directly from raw `normalizedRecords` rather than trusting optimizer-populated booleans.
- Verified by `adversarial.test.ts` Scenario 28: injecting a forged `constraintCheck` claiming compliance on a violating raw record is caught and rejected by the auditor.

### D. Temporal Anti-Leakage Proof
- Verified across all 500 scored requests (`benchmarkLab.ts`):
  - `zeroFutureDataLeakage: true` (`0` post-`as_of` records admitted)
  - `zeroEvaluationOutcomeFeatureLeakage: true`
  - `zeroWorkedPlanLookupDuringInference: true`

---

## 3. Official 8-Column CSV Export Contract Verification

Verified by `official_csv.test.ts`, `benchmark_lab.test.ts`, and `npm run marketmind -- benchmark run`:
- **Columns:** `case_id, allocations_json, unallocated_budget_usd, decision_metrics_json, creative_recommendations_json, comparisons_json, evidence_refs_json, rationale` (exact 8-column challenge contract verified against `dataset/sample_output.csv`).
- **Scored Export Validation (`n = 500`):**
  - `valid: true`
  - `scoredRowsExported: 500`
  - `schemaErrorCount: 0`
  - `budgetReconciliationErrorCount: 0`
  - `constraintViolationCount: 0`
  - `exportAndValidateMs: 217.41 ms`
  - `SHA-256: 36fe60b260f5584bac15f9b5cf9cce01100e221902461e31ae3c35f658042f9d`

---

## 4. Persistence & Transaction Integrity

- **SQLite WAL Parity (`persistence.test.ts`):** Verified ACID transactions, automatic rollback on error, optimistic concurrency locks, idempotency replay protection, and survival across full DB close + restart.
- **PostgreSQL Migrations (`supabase/migrations/0001–0006`):** Structurally verified foreign keys, unique constraints, CHECK constraints (`allocated + unallocated = budget`), indexes, and RLS policies. Live PostgreSQL migration execution remains required in staging prior to production cutover.
