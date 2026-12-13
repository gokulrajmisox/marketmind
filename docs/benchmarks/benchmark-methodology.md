# MarketMind Scientific Benchmark Methodology

**Document Version:** `1.0`  
**Scope:** Reproducible evaluation protocol for MarketMind's evidence-backed marketing budget allocation engine (`Model E`) compared against 4 transparent, constraint-aligned baselines (`Models A–D`).

---

## 1. Core Evaluation Principles

1. **Zero Data Fabrication:** Observational metrics that cannot be measured without post-intervention randomized outcomes (realized causal lift, observational Brier score, observational log loss) are explicitly reported as `unavailable` on observational challenge tracks.
2. **Fairness Across All Compared Models:** Every model (`A` through `E`) receives the exact same case-scoped historical evidence store (`buildCaseEvidenceStore(dataset, request)`), identical eligibility filters (approved creatives, approved markets, active caps as of `as_of`), identical hard secondary constraint definitions, and identical exact-budget arithmetic. Baselines are **not** intentionally crippled or fed missing data.
3. **Zero Temporal or Outcome Leakage:** Every record in `buildCaseEvidenceStore` is filtered strictly by `date <= request.as_of`. No post-`as_of` deliveries, outcomes, secondary reports, or ad limits are visible to any model. Worked reference allocations (`dataset/sample_output.csv`) are held completely blind during inference and read solely during post-hoc scoring of Track 2.
4. **Clear Separation of Real vs. Synthetic Data:** Real challenge requests (Tracks 1 & 2) and synthetic counterfactual ground-truth scenarios (Track 3) are separated into distinct tracks with mandatory disclosures.

---

## 2. Dataset Manifest & Partitioning Strategy

Source dataset: `dataset/` (mounted challenge SQLite databases + CSVs):
- `dataset/marketing_requests.csv`: **500** scored marketing allocation requests across **30** real campaigns and **221** creatives.
- `dataset/sample_marketing_requests.csv` + `dataset/sample_output.csv`: **37** worked reference requests (35 allocatable, 2 abstain).
- Supporting SQLite evidence databases: `ads.sqlite`, `case_scopes.sqlite` (1,239 scopes across 537 unique `case_id`s), `delivery_report.sqlite` (2,155 deliveries, 4,571 outcome reports, 2,193 secondary reports), `ab_tests.sqlite` (210 test arms), `ad_limits.sqlite` (792 limits), `video_segments.sqlite` (594 segments).

### Validation Splits (Track 1)
1. **Full Scored Dataset (`n = 500`):** Primary evaluation across all scored requests.
2. **Chronological Split (`as_of`-ordered, 60% / 20% / 20%):**
   - Train window: earliest 300 requests
   - Validation window: middle 100 requests
   - **Chronological Test Holdout (`n = 100`):** latest 20% of `as_of` timestamps, strictly out-of-time.
3. **Campaign-Level Holdout (`6 / 30` campaigns):** 20% of distinct campaigns held out entirely to verify cross-campaign generalization without campaign-specific memorization.

---

## 3. Compared Models (5 Fair Allocators)

| Model ID | Name | Decision Policy |
| --- | --- | --- |
| `A_equal_allocation` | Baseline A: Equal Allocation | Distributes budget equally across all settled options passing hard observed secondary constraints while obeying scope/ad/budget caps. |
| `B_historical_performance` | Baseline B: Historical Performance | Greedy allocation by descending raw observed primary performance (`outcomes/$` or net value per `$`) across hard-compliant options within caps. |
| `C_rule_based_allocator` | Baseline C: Rule-Based Allocator | Transparent engineering heuristic: requires confirmed outcomes `>= 10`, secondary metric safety headroom (`15%` buffer inside threshold), and caps scale at `1.5x` historical spend. |
| `D_risk_adjusted_allocator` | Baseline D: Risk-Adjusted Allocator | Empirical-Bayes Gamma-Poisson lower confidence bound (`mean - 0.5*sd`) and Beta-Binomial compliance probability gate `P(compliant) >= 0.70` within caps. |
| `E_marketmind_engine` | Model E: MarketMind Engine v2.0 | Full MarketMind pipeline: temporal anti-leakage, 12-dimension comparability scoring, Beta-Binomial (`P(compliant) >= 0.90`) + Gamma-Poisson posteriors, diminishing-returns response curves (Hill/Log), constrained marginal optimizer, 5-field abstention protocol, and 12-point independent auditor. |

---

## 4. Metric Definitions

### Track 1 — Real Scored Challenge Data (`n = 500` + Temporal & Campaign Holdouts)
- **Hard Secondary Constraint Violation Rate (%):** Percentage of requests where any allocated option has an observed secondary ratio violating the request's secondary threshold.
- **Bayesian Risk Below 90% Exposure (%):** Percentage of requests where any allocated option has Beta-Binomial posterior compliance probability `< 90%` (`P(true secondary metric satisfies limit) < 0.90`).
- **Budget Overspend & Cap Violation Rate (%):** Percentage of requests exceeding `budget_usd` or any scope/ad cap.
- **Unsupported Allocation Rate (%):** Percentage of requests deploying capital into options lacking valid denominators, settled outcomes, or approved creatives/markets.
- **Abstention Rate (%) & Deployed Budget (%):** Fraction of requests held at `$0` allocated vs. fraction of total portfolio capital deployed.
- **Mean Posterior Compliance Probability (%):** Average Beta-Binomial `P(compliant)` across allocated options.
- **Engineering Latency & Throughput:** Mean and p95 per-case inference latency (`ms`) and throughput (`cases/sec`), plus full 500-row official 8-column CSV export + re-parse validation time.
- **Explicitly Unavailable Metrics:** `realizedCausalLift`, `brierScore`, `logLoss` (`unavailable` — static observational logs lack post-intervention counterfactuals).

### Track 2 — Blind Real Worked Reference Evaluation (`n = 37`)
- Evaluated strictly blind against `dataset/sample_output.csv`.
- Measures **Correct Abstention Rate** (`n = 2` abstain reference cases), **False Abstention Rate** (`n = 35` allocatable reference cases), **Top-Choice Match Rate**, and **Mean Allocation L1 Error (%)**.
- Explicitly highlights the **conservatism vs. coverage tradeoff**: because several sample cases have small historical denominators (`n = 15–25`), Model E's strict `P(compliant) >= 0.90` Bayesian risk gate intentionally abstains more frequently than point-estimate baselines.

### Track 3 — Labeled Synthetic Counterfactual Ground-Truth Suite (`n = 12`, Synthetic Only)
- Uses analytical ground-truth Hill/Log/linear response functions and known true latent secondary rates across 12 controlled scenarios (including 4 must-abstain traps: stale/future leakage, duplicate records, missing denominator, negative net value).
- Measures exact **Mean & Median Oracle Regret (%)**, **True Latent Constraint Violation Rate (%)**, **Correct/False Abstention Rates**, **Secondary Brier Score**, and **95% Credible Interval Coverage (%)**.

---

## 5. Statistical Significance Testing

For every paired baseline comparison against Model E (`A`, `B`, `C`, `D` vs. `E`):
- **Deterministic Seeded Bootstrap (`seed = 42`, `B = 1000` resamples)** computes 95% confidence intervals for paired per-case differences.
- **Two-sided paired t-test / normal-approximation p-values** are adjusted across all comparisons via **Holm-Bonferroni step-down correction** (`alpha = 0.05`) to control the family-wise error rate.

---

## 6. Reproducible CLI Commands

```bash
# Run full 3-track benchmark lab and regenerate JSON, CSV, Markdown report, and 6 SVG charts
npm run marketmind -- benchmark run

# Print side-by-side comparison table from docs/benchmarks/benchmark-results.json
npm run marketmind -- benchmark compare

# Regenerate Markdown report and 6 SVG charts from saved benchmark-results.json
npm run marketmind -- benchmark report

# Validate saved benchmark-results.json against all anti-leakage, schema, and safety gates
npm run marketmind -- benchmark validate
```
