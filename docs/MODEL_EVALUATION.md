# MarketMind Model Evaluation & Benchmarks

---

## 1. Benchmark Architecture & Anti-Leakage Discipline

MarketMind evaluates decision quality across three independent verification layers:

1. **Adversarial & Invariant Unit Suite (`marketmind-engine/tests/unit.test.ts`, `adversarial.test.ts`, `upgrade.test.ts`):** 40 deterministic unit & adversarial tests covering tiny sample traps, constraint violations, conflicting records, zero-denominator/zero-spend edge cases, Simpson's paradox, staleness, attribution mismatches, unresolved audit bounds (`case_642` vs `case_643`), shared/per-market fixed bundle caps (`case_293` vs `case_442`), Hill/Log LOOCV fitting, VoI power checks, 12-point tampered-draft auditing, and SQLite evidence loading.
2. **500-Case Deterministic Challenge Benchmark (`marketmind-engine/tests/benchmark.test.ts`):** Runs all 500 scored requests in `marketing_requests_d45e308c.csv` twice to verify exact bit-for-bit `decisionHash` reproducibility, validates all 5 evaluation categories (Retrieval Quality, Statistical Correctness, Constraint Compliance, Decision Quality, Output Correctness), and executes full CSV round-trip validation.
3. **Controlled 8-Variant Ablation Benchmark (`marketmind-engine/ablationRunner.ts` / `ablation_report.json`):** Measures incremental quantitative improvements from a naive point-rate baseline (`V1_naive_baseline`) through the full v2.0 validated engine (`V8_full_validated`) across a 12-scenario synthetic ground-truth benchmark (4 must-abstain + 8 allocatable scenarios kept strictly isolated from challenge cases).

---

## 2. Recorded Ablation Measurements (`marketmind-engine/ablation_report.json`)

| Variant | Description | Retrieval Isolation | Posterior 95% Coverage | Mean Regret % | Hard Constraint Violation Rate | Unsupported Allocation Rate | Correct Abstention Rate | Composite Reliability |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `V1_naive_baseline` | Raw point-rate single-best baseline | 83.3% | N/A | 60.43% | 25.0% | 75.0% | 0.0% | 21.35 |
| `V2_plus_retrieval` | + Strict isolation, `as_of` cutoff, dedupe, staleness filter | 100.0% | N/A | 45.97% | 25.0% | 58.3% | 25.0% | 37.26 |
| `V3_plus_stat_uncertainty` | + Minimum sample gates & denominator checks | 100.0% | N/A | 33.47% | 8.3% | 33.3% | 75.0% | 67.90 |
| `V4_plus_bayesian` | + Beta-Binomial & Gamma-Poisson posteriors | 100.0% | 100.0% | 20.97% | 0.0% | 25.0% | 75.0% | 78.91 |
| `V5_plus_comparability` | + 12-dim comparability, fatigue, net-value sign guard | 100.0% | 100.0% | 9.57% | 0.0% | 8.3% | 100.0% | 93.75 |
| `V6_plus_spend_response` | + Hill/Log LOOCV response & safe extrapolation caps | 100.0% | 100.0% | 0.00% | 0.0% | 0.0% | 100.0% | 100.00 |
| `V7_plus_risk_optimizer` | + Risk-adjusted marginal optimizer ($\lambda=0.5$) & fatigue caps | 100.0% | 100.0% | 0.00% | 0.0% | 0.0% | 100.0% | 100.00 |
| `V8_full_validated` | + 12-point independent auditor, counterfactual & VoI | 100.0% | 100.0% | 0.00% | 0.0% | 0.0% | 100.0% | 100.00 |

- **V1 to V8 Net Improvements (Observed Synthetic Ablation):**
  - Regret Reduction: **-60.43 percentage points** (`60.43%` -> `0%`)
  - Hard Constraint Violation Reduction: **-25.00 percentage points** (`25%` -> `0%`)
  - Unsupported Allocation Reduction: **-75.00 percentage points** (`75%` -> `0%`)
  - Correct Abstention Gain: **+100.00 percentage points** (`0%` -> `100%`)
  - Tampered Draft Auditor Catch Rate: **100%** (`1.0`)

---

## 3. Live Independent Evaluation Center

In addition to offline tests, `/api/v1/evaluation` (`Evaluation & Export` tab on `/overview`) executes real-time validation over any chosen cohort (`scored` = 500, `sample` = 37, `all` = 537) and reports:
- `totalCasesEvaluated`, `passedCases`, `failedCases`, `passRatePct`
- `constraintViolationRatePct`, `budgetReconciliationErrors`
- `evidenceCoveragePct`, `unsupportedRecommendationRatePct`, `abstentionQualityPct`
- Per-case audit inspection filtering (`All` | `Passed` | `Failed`) and failure diagnostics.

**Important Disclosure:** Offline ablation metrics reflect controlled ground-truth test functions and do not imply 100% real-world causal certainty on unmeasured observational requests. Real-world campaign performance must be recorded via post-decision outcomes (`/api/v1/decisions/:caseId/outcome`).
