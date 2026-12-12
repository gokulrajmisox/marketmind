# MarketMind Quantitative Decision Engine

---

## 1. Design Principle: Deterministic Separation of Concerns

All numerical inference, uncertainty estimation, constraint checking, portfolio optimization, counterfactual simulation, and independent auditing execute deterministically inside `marketmind-engine/modules/` (no stochastic LLM math):

- **Orchestrator entrypoint:** `runDecisionEngine(request, evidenceStore, config)` in `marketmind-engine/modules/decision/engine.ts`.
- **LLM isolation rule:** Explanations are templated/assembled directly from verified quantitative outputs; no LLM invents metrics, confidence percentages, or budget numbers.

---

## 2. Pipeline Stages

1. **Request Validation (`ingestion/requestParser.ts`):**
   - Enforces non-negative budgets, chronological order (`asOf <= decisionDeadline`), operator syntax (`<=`, `>=`, `<`, `>`), and required client/campaign identifiers.
2. **Strict Tenant & Temporal Retrieval (`retrieval/retriever.ts`):**
   - Filters strictly by `clientId` and `campaignId` to eliminate cross-client leakage.
   - Blocks any delivery, secondary settlement, outcome report, or ad cap whose `reportedOn`, `effectiveOn`, or `settlesOn` falls after `request.asOf` (temporal anti-leakage).
3. **Normalization & Data Hygiene (`evidence/normalizer.ts`, `statistics/metrics.ts`):**
   - Deduplicates repeated delivery/outcome records so metrics are never double-counted.
   - Preserves provenance links (`originalRecordId`, `sourceDataset`, `reportingPeriod`, `dataQualityStatus`).
   - Flags extreme outliers without silently deleting underlying observations, plus tracks numerator/denominator zero/missing states.
4. **12-Dimension Comparability & Creative Fatigue (`comparisons/comparability.ts`, `fatigue/creativeFatigueEngine.ts`):**
   - Evaluates objective alignment, metric definition compatibility, attribution window consistency, reporting window overlap, market match, creative version stability, and spend-level comparability (Grade `A`–`D`; incompatible records cannot be pooled).
   - Separates `confirmed_fatigue` from spend-confounded shifts (`early_warning_confounded`) and `insufficient_history`.
5. **Bayesian Uncertainty Estimation (`forecasting/bayesianEngine.ts`):**
   - Models conversion probabilities via **Beta-Binomial** posteriors and count/spend rates via **Gamma-Poisson** posteriors.
   - Computes 95% credible intervals, posterior standard deviation, relative standard error (`relativeStdError`), and sample-size sufficiency gates.
6. **Nonlinear Spend-Response Modeling (`response/spendResponseModel.ts`):**
   - Fits diminishing-returns response curves (**Hill** and **Logarithmic**) evaluated with leave-one-out cross-validation (`LOOCV`) when sufficient spend variation exists; refuses to overfit constant spend and enforces safe extrapolation ceilings (`safeExtrapolationCapUsd`).
7. **5-State Secondary Constraint Engine (`constraints/constraintEngine.ts`):**
   - Classifies every option across 5 feasibility states (`clearly_feasible`, borderline / probabilistic risk, `clearly_violating`, `unresolved_insufficient_evidence`, `missing_denominator`).
   - Supports account-wide shared caps, per-market caps, date-effective ad caps, and multiple simultaneous constraints.
   - Includes unresolved audit-cohort worst-case sensitivity bounds (verified on `case_642` pass vs. `case_643` fail).
8. **Risk-Adjusted Constrained Portfolio Optimizer & Abstention (`optimizer/budgetOptimizer.ts`):**
   - **Continuous / Splittable Placements:** Incremental water-filling marginal allocator maximizing risk-adjusted primary objective ($\text{Expected Outcomes} - \lambda \cdot \text{Uncertainty Penalty}$) within per-ad caps, extrapolation ceilings, fatigue limits, and hard secondary constraints.
   - **Fixed Non-Proratable Bundles:** Exact combinatorial solver for discrete placement combinations (`evaluateFixedBookingCombinations`, verified on `case_293` and `case_442`).
   - **Explicit Abstention:** Holds leftover or unsupported budget in `unallocatedUsd` whenever evidence is stale, unsettled, conflicting, constrained, or small-sample — ensuring $\sum \text{allocations} + \text{unallocatedUsd} = \text{budgetUsd}$ exactly.
9. **Counterfactual Simulator & Experiment Design (`optimizer/counterfactualAnalyzer.ts`, `experiments/experimentEngine.ts`):**
   - Evaluates alternative allocation scenarios with modeled expected outcomes, worst-case lower bounds, net value, and explicit `"hypothetical"` / `"modeled_estimate"` epistemic status (never labeled as causal proof without randomized holdouts).
   - Computes statistical power and expected value of sample information (`EVSI`) to recommend targeted tests instead of blind spend when data is sparse.
10. **12-Point Independent Model Auditor & Replay Memory (`auditor/independentAuditor.ts`, `memory/decisionMemory.ts`):**
    - Independently recalculates identity matching, zero cross-client leakage, primary/secondary metrics, temporal anti-leakage, constraint compliance, budget reconciliation, extrapolation boundaries, causal language discipline, and CSV schema validity.
    - Rejects unsafe drafts and forces `$0` safe abstention when critical audit rules fail.
    - Stores immutable versioned snapshots + SHA-256 hashes (`decisionHash` / `snapshotHash`) supporting deterministic replay via `GET /api/v1/decisions/:caseId/replay`.
