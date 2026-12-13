# MarketMind System Architecture

![MarketMind System Architecture](../media/system-architecture.svg)

## 1. Architectural Overview

MarketMind is an evidence-backed marketing budget allocation platform organized into four clean layers:

1. **Decision Workspace Frontend (`frontend/`, Next.js 16 App Router + Tailwind CSS + Framer Motion):**
   - Minimal 4-destination primary navigation (`Overview`, `Campaigns`, `Recommendations`, `History`) with `Evaluation & Export` embedded in `/overview` tabs and secondary specialist tools at `/budget` and `/evidence`.
   - Proxies `/api/v1/*` directly to the Express API server (`MARKETMIND_API_URL`) so browser clients interact through a single origin.
2. **Express API & Security Gateway (`server.ts`, `app.ts`, `marketmind-engine/modules/api/workspaceRouter.ts`, `modules/security/`):**
   - Enforces JWT HS256 authentication, RBAC (`viewer` / `reviewer` / `admin`), BOLA tenant/campaign isolation, strict CORS allowlists, security headers (CSP, `X-Frame-Options: DENY`, `nosniff`), rate limits, idempotency replay keys, and immutable `security_audit_logs`.
   - Serves mounted challenge media assets via `/api/v1/media/*` with strict path-traversal guards.
3. **Deterministic Decision Intelligence Engine (`marketmind-engine/modules/`):**
   - Pure, deterministic TypeScript statistical & optimization pipeline (zero external LLM calls required for budget allocation decisions; `$0.00` metered LLM cost).
   - 8-stage pipeline: Request Validation -> Case-Scoped Temporal Retrieval (`buildCaseEvidenceStore`) -> 12-Dim Comparability & Normalization -> Beta-Binomial & Gamma-Poisson Bayesian Inference -> Hill/Log Diminishing-Returns Response Curves -> Constrained Marginal Risk Optimizer -> 5-Field Abstention Protocol -> 12-Point Independent Quality Auditor.
4. **Dual-Engine Persistence & Official CSV Output (`modules/storage/`, `supabase/migrations/`, `modules/export/`):**
   - **Production Target:** PostgreSQL / Supabase via `PostgresWorkspaceRepository` (`pg` connection pooling, ACID transactions, optimistic concurrency locks, 6 versioned migrations + rollback + RLS).
   - **Local Development / Test:** SQLite WAL (`node:sqlite`) via `SqliteWorkspaceRepository` providing schema and transactional parity without external daemons.
   - **Output Contract:** Deterministic RFC 4180 official 8-column CSV exporter & strict re-parse validator (`officialCsvExporter.ts`).

---

## 2. Decision Intelligence Pipeline

![MarketMind Decision Pipeline](../media/decision-pipeline.svg)

### Epistemic & Semantic Boundaries
- **Observed Data:** Settled historical deliveries, outcomes, and secondary reports strictly `<= request.as_of`.
- **Modeled Estimates:** Bayesian Gamma-Poisson outcome rates, Beta-Binomial compliance probabilities (`P(compliant)`), and Hill/Log response curves — explicitly tagged as modeled estimates, never causal guarantees.
- **Hard Constraint Feasibility vs. Risk Confidence:** Observed ratios passing their numeric limit (e.g., `4.16% <= 6%`) are always classified as `hardConstraintFeasible: true`; if small sample size drives `P(compliant) < 0.90`, the engine records `riskConfidenceStatus: 'low_confidence_caution'` and abstains rather than fabricating a constraint violation.

---

## 3. Evidence Provenance & Data Lineage

![MarketMind Evidence Graph](../media/evidence-graph.svg)

Every decision (allocated or abstained) attaches structured `evidence_refs` citing immutable `source_id` records from `dataset/case_scopes.sqlite`, `dataset/delivery_report.sqlite`, `dataset/ads.sqlite`, `dataset/ad_limits.sqlite`, `dataset/ab_tests.sqlite`, and `dataset/campaign_briefs/*.md`.

---

## 4. Scientific Benchmark Lab Architecture

`marketmind-engine/modules/evaluation/benchmarkLab.ts` & `benchmarkCharts.ts` evaluate **5 fair models** (`A_equal_allocation`, `B_historical_performance`, `C_rule_based_allocator`, `D_risk_adjusted_allocator`, `E_marketmind_engine`) on identical case-scoped evidence across:
- **Track 1:** Real Challenge Scored Requests (`n = 500`), plus Chronological Test Holdout (`n = 100`) and 6-Campaign Holdout (`n = 100`).
- **Track 2:** Real Worked Reference Requests (`n = 37`, evaluated strictly blind against `dataset/sample_output.csv`).
- **Track 3:** Clearly labeled 12-Scenario Synthetic Ground-Truth Counterfactual Suite (measuring exact oracle regret, true constraint violations, Brier score, and 95% credible interval coverage).
