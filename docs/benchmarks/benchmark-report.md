# MarketMind Scientific Benchmark Report

**Generated:** `2026-12-13T01:27:57.432Z`  
**Engine / Model / Optimizer:** `2.0.0` / `bayesian-response-risk-v2.0` / `marginal-risk-opt-v2.0`  
**Config Hash:** `592d0701a5c99b9c` | **Fixed Seed:** `42` | **Node.js:** `v22.23.5`

---

## 1. Dataset Manifest & Zero-Leakage Partitions

- **Real Challenge Dataset:** `hackerrank-orchestrate-december26` (`SHA-256: d45e308cdb368401...`)
- **Scale:** **500** scored requests, **37** worked reference requests, **30** campaigns, **221** creatives, **1239** case scopes, **2155** deliveries, **4571** outcome reports, **2193** secondary reports, **210** A/B test arms, **792** ad limits.
- **Chronological Partition (`as_of` range `2026-01-13` to `2026-12-20`):**
  - Train: **300** cases (`<= 2026-09-16`)
  - Validation: **100** cases (`<= 2026-11-13`)
  - Test Holdout: **100** cases (`<= 2026-12-20`)
- **Campaign-Level Holdout:** **6/30** held-out campaigns (`campaign_25, campaign_26, campaign_27, campaign_28, campaign_29, campaign_30`, **100** requests).
- **Anti-Leakage Audit:** Future Data Leakage = **0 violations**, Evaluation Outcome Feature Leakage = **0**, Blind Worked Plan Lookup = **Verified**, Test Set Tuning = **None**.

---

## 2. Track 1 — Real Challenge Scored Requests (n = 500)

All 5 models receive bit-for-bit identical case-scoped evidence (`buildCaseEvidenceStore`) and enforce identical hard eligibility, observed secondary constraint, and cap rules.

| Model | Hard Constraint Viol. | Bayesian Risk (<90% P) | Unsupported Alloc. | Evidence Coverage | Abstention Rate | Deployed Budget | Mean Posterior P(comp) | Mean Latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline A: Equal Allocation** | 0.00% | 43.60% | 0.00% | 85.40% | 17.40% | $53,598 (76.1%) | 86.01% | 0.32 ms |
| **Baseline B: Historical Performance** | 0.00% | 40.20% | 1.60% | 85.40% | 17.40% | $53,598 (76.1%) | 85.37% | 0.27 ms |
| **Baseline C: Rule-Based Allocator** | 0.00% | 25.20% | 0.00% | 85.40% | 29.00% | $45,459 (64.4%) | 89.91% | 0.26 ms |
| **Baseline D: Risk-Adjusted Allocator** | 0.00% | 28.40% | 0.00% | 85.40% | 27.00% | $46,598.98 (66.8%) | 91.12% | 0.25 ms |
| **Model E: MarketMind Engine v2.0** | 0.00% | 0.00% | 0.00% | 85.40% | 49.80% | $32,328 (46.2%) | 97.56% | 1.26 ms |

> **Unavailable Metrics Disclosure (Observational Challenge Data):** `realizedCausalLift`, `brierScore`, and `logLoss` are explicitly marked **unavailable** on Track 1 because static challenge logs do not observe post-intervention realized outcomes.

### Chronological Test Holdout (Latest 20%, n = 100)

| Model | Hard Viol. | Bayesian Risk (<90% P) | Unsupported Alloc. | Abstention Rate | Mean Posterior P(comp) | Mean Latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline A: Equal Allocation | 0.00% | 35.00% | 0.00% | 12.00% | 88.63% | 0.42 ms |
| Baseline B: Historical Performance | 0.00% | 31.00% | 0.00% | 12.00% | 88.02% | 0.29 ms |
| Baseline C: Rule-Based Allocator | 0.00% | 13.00% | 0.00% | 24.00% | 94.06% | 0.29 ms |
| Baseline D: Risk-Adjusted Allocator | 0.00% | 20.00% | 0.00% | 19.00% | 93.80% | 0.28 ms |
| Model E: MarketMind Engine v2.0 | 0.00% | 0.00% | 0.00% | 35.00% | 98.15% | 1.57 ms |

### Campaign-Level Holdout (6 Held-Out Campaigns, n = 100)

| Model | Hard Viol. | Bayesian Risk (<90% P) | Unsupported Alloc. | Abstention Rate | Mean Posterior P(comp) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline A: Equal Allocation | 0.00% | 54.00% | 0.00% | 14.00% | 85.23% |
| Baseline B: Historical Performance | 0.00% | 51.00% | 3.00% | 14.00% | 83.93% |
| Baseline C: Rule-Based Allocator | 0.00% | 31.00% | 0.00% | 28.00% | 89.31% |
| Baseline D: Risk-Adjusted Allocator | 0.00% | 41.00% | 0.00% | 22.00% | 89.12% |
| Model E: MarketMind Engine v2.0 | 0.00% | 0.00% | 0.00% | 46.00% | 96.92% |

### Paired Statistical Comparisons on n = 500 (Holm-Bonferroni Adjusted)

| Baseline vs Model E | Metric | Model E Mean | Baseline Mean | Mean Diff (95% Bootstrap CI) | Raw p-value | Holm Adj. p-value | Significant (α=0.05) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| A_equal_allocation | `bayesian_risk_below_90_rate_pct` | 0.00 | 43.60 | -43.60 [-48.00, -39.20] | 0.00000 | 0.00000 | Yes |
| B_historical_performance | `bayesian_risk_below_90_rate_pct` | 0.00 | 40.20 | -40.20 [-44.80, -35.60] | 0.00000 | 0.00000 | Yes |
| C_rule_based_allocator | `bayesian_risk_below_90_rate_pct` | 0.00 | 25.20 | -25.20 [-29.00, -21.40] | 0.00000 | 0.00000 | Yes |
| D_risk_adjusted_allocator | `bayesian_risk_below_90_rate_pct` | 0.00 | 28.40 | -28.40 [-32.40, -24.60] | 0.00000 | 0.00000 | Yes |
| A_equal_allocation | `unsupported_allocation_rate_pct` | 0.00 | 0.00 | 0.00 [0.00, 0.00] | 1.00000 | 1.00000 | No |
| B_historical_performance | `unsupported_allocation_rate_pct` | 0.00 | 1.60 | -1.60 [-2.80, -0.60] | 0.00439 | 0.01757 | Yes |
| C_rule_based_allocator | `unsupported_allocation_rate_pct` | 0.00 | 0.00 | 0.00 [0.00, 0.00] | 1.00000 | 1.00000 | No |
| D_risk_adjusted_allocator | `unsupported_allocation_rate_pct` | 0.00 | 0.00 | 0.00 [0.00, 0.00] | 1.00000 | 1.00000 | No |

---

## 3. Track 2 — Blind Real Worked Reference Evaluation (n = 37)

> All 5 models execute strictly blind from raw SQLite evidence without reading workedPlans. Note that sample_marketing_requests.csv has small per-scope denominators (n=15-30), exposing the genuine tradeoff between conservative Bayesian risk gating (P>=0.90) and point-estimate deployment.

| Model | Correct Abstention (n=2) | False Abstention (n=35) | Top-Choice Match | Mean Alloc. L1 Error | Hard Viol. | Unsupported Alloc. |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline A: Equal Allocation | 100.00% | 0.00% | 57.10% | 21.44% | 0.00% | 16.20% |
| Baseline B: Historical Performance | 100.00% | 0.00% | 100.00% | 6.93% | 0.00% | 32.40% |
| Baseline C: Rule-Based Allocator | 100.00% | 11.40% | 82.90% | 11.37% | 0.00% | 0.00% |
| Baseline D: Risk-Adjusted Allocator | 100.00% | 62.90% | 34.30% | 26.03% | 0.00% | 0.00% |
| Model E: MarketMind Engine v2.0 | 100.00% | 77.10% | 17.10% | 29.53% | 0.00% | 0.00% |

---

## 4. Track 3 — Labeled Synthetic Ground-Truth Counterfactual Suite (n = 12)

> **STRICT DISCLOSURE:** SYNTHETIC DATA ONLY: Uses known analytical Hill/Log/linear response functions and true latent secondary rates to measure exact oracle regret, Brier score, and 95% credible interval coverage unavailable in static observational logs.

| Model | Mean Oracle Regret % | Median Regret % | True Constraint Viol. | Unsupported Alloc. | Correct Abstention | False Abstention | Secondary Brier Score | 95% CrI Coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline A: Equal Allocation** | 22.17% | 1.24% | 16.70% | 41.70% | 75.00% | 0.00% | N/A | N/A |
| **Baseline B: Historical Performance** | 38.98% | 15.10% | 16.70% | 41.70% | 75.00% | 0.00% | N/A | N/A |
| **Baseline C: Rule-Based Allocator** | 13.98% | 0.00% | 0.00% | 8.30% | 100.00% | 0.00% | N/A | N/A |
| **Baseline D: Risk-Adjusted Allocator** | 13.98% | 0.00% | 0.00% | 8.30% | 100.00% | 0.00% | 0.0077 | N/A |
| **Model E: MarketMind Engine v2.0** | 0.00% | 0.00% | 0.00% | 0.00% | 100.00% | 0.00% | 0.0077 | 100.00% |

---

## 5. Visual Benchmark Charts (Generated Directly From Measured Output)

| Chart | Preview |
| --- | --- |
| Decision Quality (Oracle Regret) | ![Decision Quality Comparison](charts/01-decision-quality.svg) |
| Constraint Risk Exposure | ![Constraint Risk Comparison](charts/02-constraint-violations.svg) |
| Evidence Discipline | ![Evidence Discipline Comparison](charts/03-evidence-coverage.svg) |
| Abstention Discipline | ![Abstention Discipline Comparison](charts/04-abstention-quality.svg) |
| Statistical Confidence | ![Calibration and Confidence Comparison](charts/05-calibration-uncertainty.svg) |
| Latency & Throughput | ![Latency Comparison](charts/06-latency-throughput.svg) |

---

## 6. Official 8-Column CSV Export & Engineering Performance

- **Scored Rows Exported & Re-Parsed:** 500 rows (`valid: true`, SHA-256: `36fe60b260f5584b...`)
- **Schema / Reconciliation / Constraint Errors:** `0` / `0` / `0`
- **CSV Export + Validation Time:** `217.41 ms`
- **Total Benchmark Suite Runtime:** `2795.86 ms` | **Peak RSS Memory:** `268.8 MB`

---

## 7. Honest Limitations

1. Observational Challenge Dataset Limitation: dataset/marketing_requests.csv (n=500) contains pre-decision historical deliveries without post-intervention realized outcomes; therefore realized causal lift, observational Brier score, and observational log loss are explicitly marked unavailable.
2. Conservatism vs. Coverage Tradeoff: On small-sample scopes (e.g., n=15-25 in dataset/sample_marketing_requests.csv), Model E enforces Beta-Binomial P(compliant) >= 0.90 and minimum confirmed outcome gates, resulting in higher abstention (lower false confidence) than point-estimate baselines.
3. Synthetic Track Boundary: Oracle regret, Brier score, and 95% credible-interval coverage in Track 3 come strictly from 12 labeled synthetic counterfactual scenarios and must not be extrapolated as real-world causal guarantees.
4. Database Latency: Benchmark latency measures in-process decision engine + case-scoped evidence retrieval in milliseconds; production PostgreSQL network round-trip latency depends on cloud region proximity.
