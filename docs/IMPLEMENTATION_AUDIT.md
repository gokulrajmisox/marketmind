# MarketMind Implementation Audit

**Product:** MarketMind (*Every dollar needs evidence.*)  
**Audit Date:** 2026-12-13  

---

## 1. Repository Component Inventory

| Layer | Directory / Files | Verified Responsibilities |
| --- | --- | --- |
| **Quantitative Decision Engine** | `marketmind-engine/modules/` | 21 domain modules covering ingestion, retrieval, normalization, statistics, Bayesian estimation, 12-dimension comparability, Hill/Log response modeling, constrained marginal optimization, counterfactual analysis, creative fatigue, Power/VoI experiments, 12-point independent auditor, decision memory, evaluator, ablation runner, and official CSV exporter. |
| **Workspace & Engine API Server** | `server.ts`, `marketmind-engine/modules/api/workspaceRouter.ts`, `router.ts` | Express server mounting `hackerrank-orchestrate-december26` data (30 campaigns, 537 requests, 2,155 deliveries, 4,571 outcome reports, 2,193 secondary checks, 221 creatives), SQLite persistence (`data/marketmind_workspace.db`), live health, portfolio/budget intelligence, counterfactual simulator, deterministic replay, independent evaluation, and pre-flight validated CSV exports. |
| **Rust Data Foundation** | `backend/src/` (`lib.rs`, `main.rs`, `api.rs`, `canonical.rs`, `connectors.rs`, `db.rs`, `decisions.rs`, `ingest.rs`, `provenance.rs`) | Axum + bundled SQLite (`rusqlite`) service providing idempotent CSV/JSON ingestion, duplicate suppression, schema/currency/attribution/staleness checks, SHA-256 snapshot hashing, and append-only decision versioning. |
| **PostgreSQL / Supabase Schemas** | `supabase/migrations/` (`0001`–`0004`) | Canonical multi-tenant relational tables, row-level security (RLS) policies, `NUMERIC(14,4)` monetary types, and rollback migration. |
| **Frontend Product Workspace** | `frontend/src/` (Next.js 16 App Router, TypeScript, Tailwind CSS v4, Motion, GSAP, Three.js / R3F, Lenis) | Editorial product story (`/`), Executive Overview + Budget Intelligence + Independent Evaluation & Export (`/overview`), Campaign Intelligence (`/campaigns`, `/campaigns/[id]`), Recommendation Inbox & Review (`/recommendations`, `/recommendations/[caseId]`), Decision Simulator (`/budget`), Evidence Explorer (`/evidence`), and Decision History (`/history`). |

---

## 2. Dataset & Contract Verification

The workspace mounts the HackerRank Orchestrate December 2026 dataset via `marketmind-engine/modules/ingestion/hackerrankBridge.ts`:
- **30 client campaigns** and **221 ad creatives** (with verified image/video media served via `/api/v1/*`).
- **37 sample requests** + **500 scored requests** (**537 total**), with zero duplicate `case_id` keys and zero inverted cutoff/deadline windows (`Phase 1 Data Inventory`).
- **Official Challenge Export Schema (`output.csv`):**
  `case_id,allocations_json,unallocated_budget_usd,decision_metrics_json,creative_recommendations_json,comparisons_json,evidence_refs_json,rationale`

---

## 3. Defects Caught and Remediated During Audit

1. **Legacy Pre-Computed Constraint Breaches (`case_209` & `case_513`):**
   - **Finding:** Running `GET /api/v1/export/validate?scope=scored` flagged two pre-existing worked plans in the raw challenge CSV:
     - `case_209`: allocated `$130` to `ad_54` (`scope_425`, Northeast) with observed `target_company_share_of_booked_demos = 77.5%` (`93/120`), violating the required floor `>= 80%`.
     - `case_513`: allocated `$135` to `ad_101` (`scope_1323`, Los Angeles) with observed `paid_pickup_cancellation_rate = 8.91%` (`31/348`), violating the cap `<= 8%`.
   - **Fix Applied (`workspaceRouter.ts`):** `buildInitialDecisionForRequest` and `buildOfficialOutputCsvAndValidate` now validate any legacy pre-computed plan against `validateAllocations()`. Invalid pre-computed plans automatically fall back to `runDecisionEngine()` so no constraint-violating plan leaks into initial recommendations or `output.csv` export.
2. **Counterfactual Simulator Backend Integration:**
   - **Finding:** `/api/v1/budget-planner/validate` previously validated hard constraints and caps without returning counterfactual outcome/uncertainty predictions.
   - **Fix Applied (`workspaceRouter.ts`, `/budget/page.tsx`):** Upgraded `/api/v1/budget-planner/validate` to run `evaluateOptionAtSpend()` and Bayesian relative standard error bounds, returning modeled expected outcomes, uncertainty interval bounds (`outcomeLow`, `outcomeHigh`), net value estimate, delta vs. recommended baseline, and explicit `"modeled_estimate"` epistemic disclaimer.
3. **Export Validation Schema Alignment:**
   - **Finding:** Backend `/api/v1/export/validate` returned `string[]` arrays for `budgetReconciliationErrors` and `constraintViolations` while frontend TypeScript expected numeric counts.
   - **Fix Applied (`types.ts`, `EvaluationExportPanel.tsx`):** Aligned types on `string[]` so the UI displays both exact violation counts and line-by-line failing case diagnostics.

---

## 4. Known Boundaries & Remaining Limitations

- **Supabase Cloud Sync:** SQL migrations exist under `supabase/migrations/`; local execution uses bundled SQLite (`data/marketmind_workspace.db` and `backend/` `rusqlite`) unless external Supabase credentials are configured in `.env`.
- **Single-Client Trend Series:** When filtering Budget Intelligence to a single client with fewer than 2 distinct `as_of` cutoff dates, MarketMind intentionally renders an honest empty state instead of fabricating synthetic time-series points.
- **ROAS & Net Value Availability:** Only campaigns defining `outcome_value_usd` report ROAS and Net Value; campaigns optimizing `cost_per_outcome` or `max_confirmed_outcomes` without unit revenue explicitly display `N/A`.
- **3D Assets:** Landing-page spatial storytelling uses procedural Three.js/R3F geometry and layered cards rather than custom `.glb`/`.gltf` files.
