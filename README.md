<div align="center">

<!-- Editorial Animated Hero Banner (MarketMind Palette: #F5F4F0 / #171A18 / #668B4D / #A8C987 / #C49A54) -->
<picture>
  <img src="docs/media/hero-animation.gif" alt="MarketMind — Every dollar needs evidence: animated budget allocation, anti-leakage gate, Bayesian risk check, and protected unallocated capital" width="100%" />
</picture>

<br />

# MarketMind

### **Every dollar needs evidence.**

*An evidence-backed marketing budget allocation agent and executive decision workspace that evaluates real campaign data, enforces strict temporal anti-leakage and Bayesian quality limits, and safely holds unsupported capital unallocated.*

<p>
  <a href="https://marketmind-seven-virid.vercel.app/"><img src="https://img.shields.io/badge/Live_Workspace-Vercel-171A18?style=flat-square&logo=vercel&logoColor=A8C987" alt="Live Workspace" /></a>
  <a href="docs/benchmarks/benchmark-report.md"><img src="https://img.shields.io/badge/Hard_Constraint_Violations-0.00%25-466B30?style=flat-square" alt="0.00% Hard Constraint Violations" /></a>
  <a href="docs/benchmarks/benchmark-report.md"><img src="https://img.shields.io/badge/Bayesian_Risk_%3C90%25-0.00%25-466B30?style=flat-square" alt="0.00% Bayesian Risk Exposure" /></a>
  <a href="docs/audits/full-system-test-report.md"><img src="https://img.shields.io/badge/Backend_Tests-65%2F65_Passing-20231F?style=flat-square" alt="65/65 Backend Tests Passing" /></a>
  <a href="docs/audits/full-system-test-report.md"><img src="https://img.shields.io/badge/Frontend_Unit_Tests-12%2F12_Passing-20231F?style=flat-square" alt="12/12 Frontend Tests Passing" /></a>
  <a href="docs/audits/data-integrity-report.md"><img src="https://img.shields.io/badge/Official_CSV_Contract-500%2F500_Valid-668B4D?style=flat-square" alt="500/500 Official CSV Valid" /></a>
  <a href="#license--acknowledgements"><img src="https://img.shields.io/badge/SPDX-Apache--2.0-777A72?style=flat-square" alt="SPDX Apache-2.0" /></a>
</p>

<p>
  <a href="#product-at-a-glance"><strong>Product</strong></a> &nbsp;·&nbsp;
  <a href="#interactive-demos--screenshot-gallery"><strong>Demos &amp; Screenshots</strong></a> &nbsp;·&nbsp;
  <a href="#how-it-works"><strong>How It Works</strong></a> &nbsp;·&nbsp;
  <a href="#evaluation--scientific-benchmarks"><strong>Benchmarks</strong></a> &nbsp;·&nbsp;
  <a href="#official-8-column-csv-pipeline"><strong>CSV Pipeline</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick Start</strong></a> &nbsp;·&nbsp;
  <a href="docs/audits/product-alignment-matrix.md"><strong>Audit Reports</strong></a>
</p>

</div>

---

## Product at a Glance

MarketMind replaces black-box media spend guesses with a deterministic, auditable decision workspace built over **30 real brand campaigns**, **221 creatives**, **1,239 market scopes**, and **537 allocation requests** (`$75,963` active review budget across `500` scored + `37` worked reference cases).

| Capability | Verified Reality in MarketMind |
| :--- | :--- |
| **Evidence-First Capital Discipline** | Allocates `$35,050` across evidence-backed placements and safely retains `$40,913` unallocated where quality limits, spend caps, or unsettled reports apply. |
| **Temporal Anti-Leakage** | `buildCaseEvidenceStore()` strictly enforces `date <= request.as_of` across deliveries, outcomes, secondary reports, and dated ad limits (`0` future leaks verified across `500` scored cases). |
| **Semantic Constraint Integrity** | Explicitly separates **observed point estimates** (e.g., `4.16% <= 6%`), **Bayesian posterior compliance probability** (`P(compliant) >= 90%`), and **hard constraint feasibility** so passing observed ratios are never mislabeled as violations. |
| **12-Point Independent Auditor** | Independently recomputes observed secondary ratios from raw normalized records and verifies exact `BigInt` micro-USD budget reconciliation (`allocated + unallocated === budget`). |
| **Executive 4-Destination Workspace** | Minimal, high-trust Next.js 16 interface (`Overview`, `Campaigns`, `Recommendations`, `History`) with interactive `Budget Planner`, `Evidence Library`, `Evaluation Center`, and `Official CSV Export`. |

---

## Interactive Demos & Screenshot Gallery

### Live Product Walkthroughs (Captured Directly from the Running App)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Signature Decision Review (<code>/recommendations/case_02</code>)</strong><br />
      Plain-language IKEA recommendation, $154/$171 split, creative previews, guardrails, and Approve/Decline controls.<br /><br />
      <img src="docs/media/decision-review.gif" alt="Live Decision Review walkthrough for IKEA case_02" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>Interactive Budget Simulator (<code>/budget</code>)</strong><br />
      Live hypothetical allocation sliders, dynamic allocation bar, guardrail validation, and Bayesian counterfactual outcomes.<br /><br />
      <img src="docs/media/budget-simulator.gif" alt="Live Budget Simulator interaction with guardrail validation" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Campaigns to Provenance Trace (<code>/campaigns</code> → <code>/evidence</code>)</strong><br />
      Real brand creatives connected directly to immutable <code>outcome_reports</code> and <code>secondary_reports</code>.<br /><br />
      <img src="docs/media/evidence-flow.gif" alt="Campaign explorer flowing into Evidence Library provenance table" width="100%" />
    </td>
    <td width="50%" valign="top" align="center">
      <strong>Responsive Mobile Experience (<code>390×844</code>)</strong><br />
      Zero horizontal overflow across Overview and Decision Review on mobile viewports.<br /><br />
      <img src="docs/media/mobile-demo.gif" alt="Mobile 390x844 walkthrough of Overview and Decision Review" height="340" />
    </td>
  </tr>
</table>

### Complete 10-Screen Real Application Gallery (`docs/screenshots/`)

<table>
  <tr>
    <td width="50%">
      <strong>1. Executive Overview Dashboard</strong><br />
      <img src="docs/screenshots/01-overview-dashboard.png" alt="Executive Overview Dashboard showing $35,050 allocated and $40,913 unallocated" width="100%" />
    </td>
    <td width="50%">
      <strong>2. Campaign &amp; Creative Explorer</strong><br />
      <img src="docs/screenshots/02-campaign-explorer.png" alt="Campaign Explorer with real IKEA, Target, Starbucks, Cadbury, Postman, and AT&T ads" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>3. Recommendations Inbox (537 Cases)</strong><br />
      <img src="docs/screenshots/03-decision-inbox.png" alt="Recommendations Inbox with exact $35,050 / $40,913 portfolio parity" width="100%" />
    </td>
    <td width="50%">
      <strong>4. Signature Decision Review</strong><br />
      <img src="docs/screenshots/04-decision-review.png" alt="Decision Review screen for IKEA case_02 with Approve, Decline, and Adjust Budget actions" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>5. Evidence Library &amp; Provenance</strong><br />
      <img src="docs/screenshots/05-evidence-comparison.png" alt="Evidence Library showing confirmed outcome reports and case citations" width="100%" />
    </td>
    <td width="50%">
      <strong>6. Counterfactual Budget Planner</strong><br />
      <img src="docs/screenshots/06-budget-simulator.png" alt="Budget Planner with live counterfactual simulation and hard constraint guardrails" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>7. Versioned Decision History</strong><br />
      <img src="docs/screenshots/07-decision-history.png" alt="Decision History timeline with versioned status and audit notes" width="100%" />
    </td>
    <td width="50%">
      <strong>8. Independent Evaluation Center</strong><br />
      <img src="docs/screenshots/08-evaluation-center.png" alt="Independent Evaluation Center auditing 500 scored requests" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>9. Official 8-Column CSV Export Gate</strong><br />
      <img src="docs/screenshots/09-csv-export-workflow.png" alt="CSV Export Contract Gate with 500/500 verified rows and 0 errors" width="100%" />
    </td>
    <td width="50%" align="center">
      <strong>10. Mobile Workspace (390×844)</strong><br />
      <img src="docs/screenshots/10-mobile-experience.png" alt="Mobile Overview experience at 390px viewport" height="320" />
    </td>
  </tr>
</table>

---

## The Problem MarketMind Solves

Marketing teams routinely lose budget to four silent failure modes:

1. **Temporal Leakage & Unsettled Metrics:** Scaling an ad based on preliminary click volume while refund, rejection, or uninstall reports are still pending.
2. **Small-Sample Illusion:** Treating `1 / 24` (`4.17%`) as guaranteed compliance with a `<= 6%` quality limit when the underlying uncertainty interval extends well past the breach threshold.
3. **Silent Cap & Policy Violations:** Allocating past regional scope caps, dated ad limits, or ineligible audience segments.
4. **Forced Spend Bias:** Optimizers that feel compelled to deploy 100% of available budget even when evidence is stale, missing, or negative net value.

**MarketMind's Rule:** If historical evidence does not clear temporal, comparability, cap, and Bayesian risk gates, capital is **explicitly held unallocated** with a structured rationale and evidence trail.

---

## How It Works

![MarketMind 8-Stage Decision Pipeline](docs/media/decision-pipeline.svg)

```mermaid
flowchart LR
  A["1. Request CSV<br/>(budget, as_of, limit)"] --> B["2. Case-Scoped Cut<br/>(strict date <= as_of)"]
  B --> C["3. 12-Dim Comparability<br/>& Deduplication"]
  C --> D["4. Bayesian Posteriors<br/>(Gamma-Poisson + Beta-Binomial)"]
  D --> E["5. Hill / Log Curves<br/>& Safe Extrapolation Caps"]
  E --> F["6. Marginal Risk Optimizer<br/>(P(compliant) >= 90%)"]
  F --> G{"7. 12-Point<br/>Independent Auditor"}
  G -- "Verified & Backed" --> H["Deploy Capital +<br/>Cite source_ids"]
  G -- "Risk / Missing Data" --> I["Hold Unallocated +<br/>5-Field Abstention"]
  H --> J["8. Review UI, DB &<br/>Official 8-Col CSV"]
  I --> J
```

---

## Decision Intelligence & Semantic Integrity

MarketMind enforces strict mathematical separation across every candidate placement:

| Field | Exact Definition | Why It Matters |
| :--- | :--- | :--- |
| `observedPointEstimatePct` | Raw observed secondary ratio (`num / den * 100`, e.g., `4.16%`) | Preserves ground-truth reporting fidelity without distortion. |
| `hardConstraintFeasible` | Exact operator evaluation (`<=`, `<`, `>=`, `>`, `=`) against the limit | Ensures `4.16% <= 6%` is **never** falsely flagged as a hard constraint violation. |
| `posteriorComplianceProbability` | Beta-Binomial `P(true rate satisfies limit \| data)` | Quantifies sample-size risk transparently (mean `97.56%` across MarketMind's allocated cases). |
| `riskConfidenceStatus` | `verified_compliant` · `low_confidence_caution` · `hard_violated` · `pending_evidence` | Distinguishes "passes on point estimate but needs more data" from true hard breaches. |
| `reconcileBudgetExact()` | Exact `BigInt` micro-USD arithmetic (`1 USD = 1_000_000n`) | Guarantees `0` floating-point drift across `sum(allocations) + unallocated === budget`. |

---

## Signature Decision Review Workflow

Every recommendation in `/recommendations/[caseId]` answers four executive questions in plain English before asking for sign-off:

1. **What should change?** Concrete dollar split across approved market placements plus exact unallocated reserve (e.g., IKEA `case_02`: *Allocate `$154` across 2 placements, hold `$17` unallocated*).
2. **What creative & market evidence backs it?** Side-by-side real ad creatives (`ad_02`, `ad_04`, etc.) paired with settled delivery outcomes and rejection/uninstall ratios.
3. **What guardrails were checked?** Budget caps, dated scope/ad limits, audience eligibility, and secondary quality thresholds — independently audited.
4. **How does the human stay in control?** One-click **Approve**, **Decline**, or **Adjust Budget** (with live scenario validation), persisted with actor attribution, idempotency protection, and immutable audit logs.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend Workspace** | Next.js `16.5.1` (App Router, Turbopack), React `19`, TypeScript, Tailwind CSS `v4`, Framer Motion, Lucide Icons |
| **Decision Engine & API** | Node.js `22`, Express `4.21`, TypeScript (`tsx`), deterministic statistical library (`Beta`/`Gamma` special functions, LOOCV Hill/Log solver, `BigInt` financial math) |
| **Persistence & Security** | PostgreSQL (`pg` connection pool + 6 versioned SQL migrations + RLS in `supabase/migrations/`), SQLite WAL (`node:sqlite`) for zero-daemon local parity, HS256 JWT AuthN, RBAC, BOLA isolation, CSP, strict CORS, rate limiting |
| **Testing & Verification** | `node:test` (`65/65` backend tests + `12/12` frontend unit tests), Playwright Chromium (`playwright-cli`), Scientific Benchmark Lab CLI (`benchmark run|compare|report|validate`) |
| **Secondary Reference Crate** | Standalone Rust (`backend/`, Axum + SQLite) canonicalization module preserved independently |

---

## System Architecture & Evidence Provenance

![MarketMind System Architecture](docs/media/system-architecture.svg)

![MarketMind Evidence Lineage Graph](docs/media/evidence-graph.svg)

Full documentation: [`docs/architecture/system-architecture.md`](docs/architecture/system-architecture.md) and [`docs/architecture/repository-structure.md`](docs/architecture/repository-structure.md).

---

## Official 8-Column CSV Pipeline

MarketMind exports and independently re-parses the exact 8-column challenge contract verified against `dataset/sample_output.csv`:

```text
case_id,allocations_json,unallocated_budget_usd,decision_metrics_json,creative_recommendations_json,comparisons_json,evidence_refs_json,rationale
```

**Verified Scored Export (`n = 500`, `dataset/marketing_requests.csv`):**
- **Status:** `valid: true` | **Rows:** `500 / 500` | **Time:** `217.41 ms`
- **Errors:** `0` schema errors · `0` budget reconciliation errors · `0` hard constraint violations
- **SHA-256 Digest:** `36fe60b260f5584bac15f9b5cf9cce01100e221902461e31ae3c35f658042f9d`

**Real Excerpt (`dataset/sample_output.csv`, `case_03` — Target Holiday Pickup):**
```csv
case_03,"[{""ad_variant_id"":""ad_06"",""scope"":{""scope_id"":""scope_76""},""allocation_usd"":73}]",112,"[...{""ad_variant_id"":""ad_06"",""secondary"":{""name"":""late_gift_fulfillment_rate"",""value"":4.17,""status"":""confirmed"",""limit"":6.0,""operator"":""<="",""meets_limit"":true}}...]",[],[],"[{""source_id"":""case_03"",...},{""source_id"":""secondary-report_40"",""detail"":""Late gift fulfillment rate was 1 of 24 over 3 days.""}]","The Twin Cities buy has ended. In Chicago, ad_08 had four late orders out of 23 and failed the 6% limit. Ad_06 passed with one late order out of 24."
```

Run & validate locally via CLI:
```bash
npm run marketmind -- run --input dataset/marketing_requests.csv --output data/output.csv --format official
npm run marketmind -- validate --input data/output.csv --requests dataset/marketing_requests.csv --format official
```

---

## Security & Persistence Architecture

- **Production Fail-Fast Policy (`envConfig.ts`):** In `NODE_ENV=production`, MarketMind refuses to boot without a valid `DATABASE_URL`, a `>= 32`-character `MARKETMIND_JWT_SECRET`, and an explicit non-wildcard `CORS_ALLOWED_ORIGINS` allowlist.
- **Access Control & Isolation (`security.test.ts` verified):** HS256 JWT verification with key rotation, role hierarchy (`viewer` < `reviewer` < `admin`), per-tenant & per-campaign BOLA isolation, path-traversal prevention, idempotency replay keys (`SHA-256` payload checks), rate limiting, and immutable `security_audit_logs`.
- **Database Status (Honest Disclosure):** 6 versioned PostgreSQL migrations (`supabase/migrations/0001–0006` including RLS policies and rollback) and `PostgresWorkspaceRepository` are implemented and structurally validated, with full transactional/restart/concurrency tests executed against SQLite WAL parity. **Deployment status: Staging Ready** — live execution of `npm run db:migrate` against the target cloud PostgreSQL instance is the final prerequisite before production cutover.

Full reports: [`docs/audits/security-test-report.md`](docs/audits/security-test-report.md) · [`docs/audits/data-integrity-report.md`](docs/audits/data-integrity-report.md).

---

## Evaluation & Scientific Benchmarks

MarketMind ships a reproducible **Scientific Benchmark Lab** (`marketmind-engine/modules/evaluation/benchmarkLab.ts`) comparing **5 fair allocators** given bit-for-bit identical case-scoped evidence (`buildCaseEvidenceStore`) and identical hard constraints (`seed = 42`, `1,000` bootstrap resamples, Holm-Bonferroni corrected p-values).

### Track 1 — Real Challenge Scored Requests (`n = 500`, `0` Future Data Leaks)

| Model | Hard Constraint Viol. | Bayesian Risk (`<90% P`) | Unsupported Alloc. | Abstention Rate | Deployed Budget | Mean Posterior `P(comp)` | Mean Latency |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline A: Equal Allocation** | `0.00%` | `43.60%` | `0.00%` | `17.40%` | `$53,598 (76.1%)` | `86.01%` | `0.32 ms` |
| **Baseline B: Historical Performance** | `0.00%` | `40.20%` | `1.60%` | `17.40%` | `$53,598 (76.1%)` | `85.37%` | `0.27 ms` |
| **Baseline C: Rule-Based Allocator** | `0.00%` | `25.20%` | `0.00%` | `29.00%` | `$45,459 (64.4%)` | `89.91%` | `0.26 ms` |
| **Baseline D: Risk-Adjusted Allocator** | `0.00%` | `28.40%` | `0.00%` | `27.00%` | `$46,599 (66.8%)` | `91.12%` | `0.25 ms` |
| **Model E: MarketMind Engine v2.0** | **`0.00%`** | **`0.00%`** | **`0.00%`** | `49.80%` | `$32,328 (46.2%)` | **`97.56%`** | `1.26 ms` |

- **Statistical Significance (`n = 500`):** Model E reduces Bayesian `<90%` risk exposure by **-25.2 to -43.6 percentage points** vs. all four baselines (`Holm-adjusted p < 0.00001` across all 4 paired tests) and maintains `0.00%` Bayesian risk exposure on both the **Chronological Test Holdout (`n = 100`, latest 20% `as_of`)** and the **6-Campaign Holdout (`n = 100`)**.
- **Explicit Unavailable Metrics Disclosure:** `realizedCausalLift`, observational `brierScore`, and `logLoss` are marked **`unavailable`** on Track 1 because static observational challenge logs do not contain post-intervention outcomes.
- **Honest Tradeoff on Track 2 (`n = 37` Worked Reference, Blind):** On small-denominator scopes (`n = 15–30`), Model E achieves `100%` correct abstention on unsafe cases (`n = 2`) and `0%` unsupported allocations, while its strict `P >= 90%` gate abstains more conservatively (`77.1%` false abstention vs. `11.4%` for Rule-Based C).

### Track 3 — Labeled Synthetic Ground-Truth Counterfactual Suite (`n = 12`, SYNTHETIC DATA ONLY)

> *Strict Disclosure: Track 3 uses known analytical Hill/Log response curves and latent secondary rates solely to evaluate oracle regret and calibration metrics unavailable in observational logs.*

| Model | Mean Oracle Regret | True Constraint Viol. | Correct Abstention (`n=4` traps) | Secondary Brier Score | 95% CrI Coverage |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Baseline A: Equal Allocation | `22.17%` | `16.70%` | `75.00%` | `N/A` | `N/A` |
| Baseline B: Historical Performance | `38.98%` | `16.70%` | `75.00%` | `N/A` | `N/A` |
| Baseline C: Rule-Based Allocator | `13.98%` | `0.00%` | `100.00%` | `N/A` | `N/A` |
| Baseline D: Risk-Adjusted Allocator | `13.98%` | `0.00%` | `100.00%` | `0.0077` | `N/A` |
| **Model E: MarketMind Engine v2.0** | **`0.00%`** | **`0.00%`** | **`100.00%`** | **`0.0077`** | **`100.00%`** |

### Data-Driven Benchmark Charts (`docs/benchmarks/charts/`)

<table>
  <tr>
    <td width="50%"><img src="docs/benchmarks/charts/01-decision-quality.svg" alt="Decision Quality Oracle Regret Comparison" width="100%" /></td>
    <td width="50%"><img src="docs/benchmarks/charts/02-constraint-violations.svg" alt="Constraint and Bayesian Risk Exposure Comparison" width="100%" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/benchmarks/charts/04-abstention-quality.svg" alt="Abstention Discipline on Unsafe Traps" width="100%" /></td>
    <td width="50%"><img src="docs/benchmarks/charts/05-calibration-uncertainty.svg" alt="Posterior Compliance Confidence Comparison" width="100%" /></td>
  </tr>
</table>

Reproduce every benchmark number and chart locally:
```bash
npm run marketmind -- benchmark run       # Runs all 3 tracks & regenerates JSON, CSV, report & 6 SVGs
npm run marketmind -- benchmark compare   # Prints 5-model side-by-side scorecard
npm run marketmind -- benchmark validate  # Enforces zero-leakage, CSV contract & safety gates
```

Full methodology & artifacts: [`docs/benchmarks/benchmark-methodology.md`](docs/benchmarks/benchmark-methodology.md) · [`docs/benchmarks/benchmark-report.md`](docs/benchmarks/benchmark-report.md) · [`docs/benchmarks/benchmark-summary.csv`](docs/benchmarks/benchmark-summary.csv).

---

## Quick Start

### Prerequisites
- **Node.js `22.x`** (`node:sqlite` built-in for local development)
- Optional for production mode: **PostgreSQL 15+ / Supabase** (`DATABASE_URL`)

### 1. Install Dependencies
```bash
npm install
npm --prefix frontend ci
```

### 2. Run the API Backend (Port `3000`) & Next.js Workspace (Port `3001`)
```bash
# Terminal 1: Start MarketMind Express API + SQLite WAL workspace store on http://localhost:3000
npm run dev

# Terminal 2: Start Next.js 16 Decision Workspace on http://localhost:3001
MARKETMIND_API_URL=http://127.0.0.1:3000 npm --prefix frontend run dev -- --port 3001
```

### 3. Run Database Migrations (PostgreSQL / Supabase)
```bash
cp .env.example .env   # Configure DATABASE_URL, MARKETMIND_JWT_SECRET, CORS_ALLOWED_ORIGINS
npm run db:migrate
```

### 4. Reproduce Official `output.csv`, Traces, Usage Report & Run Verification Suites
```bash
# Single command to reproduce output.csv, scored_agent_traces.jsonl, and usage_report.md from mounted dataset/
npm run marketmind -- run --input dataset/marketing_requests.csv --output output.csv --format official --usageOut usage_report.md --traceOut evaluation/scored_agent_traces.jsonl

# Validate output.csv against official 8-column contract
npm run marketmind -- validate --input output.csv --requests dataset/marketing_requests.csv --format official

# Run full verification suites
npm test                                  # 68/68 backend, @google/genai, A/B comparison, adversarial, security, persistence & benchmark tests
npm --prefix frontend run lint            # TypeScript strict check (0 errors)
npm --prefix frontend run test:unit       # 12/12 frontend unit tests
npm run marketmind -- benchmark validate  # Verify benchmark safety & anti-leakage gates
```

### 5. Comparison Logic, Evaluator Architecture & Cost / Nondeterminism Notes
- **Comparison & Experiment Logic:** `abComparisonAnalyzer.ts` joins `ab_tests.sqlite -> delivery_report.sqlite -> case_scopes.sqlite` filtered strictly at `reported_on <= as_of`, pooling multi-delivery arms (`delivery_648+delivery_649`, etc.), evaluating primary/secondary outcomes & limit compliance per arm, citing `comparison_id` in `evidence_refs_json` (`96/96` completed A/B test cases), and computing test cost (`estimated_cost_usd`, `available_for_test_usd`, `fits_budget`) plus schedule deadline feasibility (`fits_deadline`) on proposed tests (`20` `fits_budget` cases, `6` `fits_deadline` cases). `comparisons.ts` (`assessAllOptionComparability`) evaluates 12 comparability dimensions; `causalEngine.ts` isolates randomized A/B arms; `experimentEngine.ts` computes statistical power & EVSI/VoI.
- **Evaluator Logic:** Runs all 500 scored requests through `runDecisionEngine` (`stalenessMaxDays: 3650`, temporal cutoff `<= as_of`), recomputes canonical `scope_id` (`scope_\d+`) in `decision_metrics_json`, secondary ratios, and `BigInt` micro-USD budget reconciliation (`allocated + unallocated === budget`), audits 12 integrity checks (`auditDecisionIndependently`), and writes per-case verdicts (`Evidence Check`, `Reasoning Check`, `Decision Check`) to `evaluation.md` and `evaluation/evaluation.md`.
- **Nondeterminism & Cost Notes:** Core Bayesian posteriors, secondary constraint feasibility gates, A/B arm rollups, test cost/deadline checks, concave marginal budget optimization, and `output.csv` numerical allocations/caps are **100% deterministic**. When `GEMINI_API_KEY` is set, `@google/genai` (`gemini-3.5-flash-lite` default) performs multimodal image/copy inspection and narrative rationale synthesis only (with `temperature: 0.1` and strict causal-claim filtering); without `GEMINI_API_KEY`, it falls back cleanly to deterministic summaries (`0` tokens, `$0.00` cost, tracked in `usage_report.md` and `evaluation/scored_agent_traces.jsonl`).

---

## Project Structure

```text
├── frontend/                   # Next.js 16 App Router workspace (Overview, Campaigns, Recommendations, History, Budget, Evidence)
├── marketmind-engine/          # Deterministic AI Decision Engine, REST API, Security, Persistence & Benchmark Lab
│   ├── cli.ts                  # CLI entrypoint (run, validate, benchmark, ablation, explain)
│   ├── modules/                # Bayesian engine, constraints, optimizer, auditor, CSV exporter, security, storage
│   └── tests/                  # 8 automated test suites (65/65 passing)
├── supabase/migrations/        # Versioned PostgreSQL migrations 0001–0006 (constraints, indexes, RLS, rollback)
├── dataset/                    # Mounted challenge dataset (500 scored + 37 sample requests, 6 SQLite DBs, briefs, real media)
├── docs/
│   ├── architecture/           # System architecture & repository layout guides
│   ├── audits/                 # Product alignment matrix, gap report, full test, security & data integrity reports
│   ├── benchmarks/             # Methodology, report, JSON/CSV data & 6 data-driven SVG charts
│   ├── media/                  # Editorial animated hero, 4 live GIF walkthroughs & 3 architectural SVGs
│   └── screenshots/            # 10 verified screenshots (Desktop 1440px & Mobile 390px)
├── server.ts & app.ts          # Express API gateway entry point (port 3000)
└── backend/                    # Standalone Rust (Axum + SQLite) data foundation crate (preserved)
```

---

## Roadmap

- [x] **Evidence-Backed Bayesian Decision Engine v2.0** (temporal anti-leakage, 12-dim comparability, Hill/Log curves, 12-point independent auditor)
- [x] **Semantic Constraint Separation** (observed point estimate vs. posterior compliance probability vs. hard feasibility)
- [x] **Official 8-Column CSV Export & Validator** (`500/500` verified rows, `0` schema/reconciliation/constraint errors)
- [x] **Enterprise Security & Dual-Engine Persistence** (JWT/RBAC/BOLA, rate limiting, idempotency, 6 PostgreSQL migrations + RLS + SQLite WAL parity)
- [x] **Scientific 5-Model Benchmark Lab** (3 tracks, chronological & campaign holdouts, Holm-Bonferroni significance, 6 SVG charts)
- [x] **4-Destination Executive Workspace** (Overview, Campaigns, Recommendations, History + Budget Planner & Evidence Library)
- [ ] **Live Staging PostgreSQL Cutover Verification** (execute `npm run db:migrate` & RLS smoke tests against hosted Postgres/Supabase)
- [ ] **Configurable Risk-Tolerance Presets** (allow teams to explicitly select Strict `90%` vs. Balanced `75%` Bayesian gates for small-sample scopes)
- [ ] **Automated Post-Launch Ad Platform Outcome Ingestion** (closed-loop causal lift & observational Brier calibration from live Meta/Google campaigns)

---

## Contributing

1. Run `npm test` and `npm --prefix frontend run lint && npm --prefix frontend run test:unit` before submitting changes.
2. Never relax temporal anti-leakage (`date <= as_of`), exact `BigInt` budget reconciliation, or independent auditor checks.
3. If modifying allocation or forecasting logic, re-run `npm run marketmind -- benchmark run && npm run marketmind -- benchmark validate` so benchmark artifacts stay synchronized with code.

---

## License & Acknowledgements

- **License:** Source headers declare **`SPDX-License-Identifier: Apache-2.0`** (see `src/App.tsx`; no standalone root `LICENSE` file is currently committed in the repository).
- **Dataset & Evaluation Attribution:** Powered by the mounted multi-brand marketing challenge dataset (`dataset/`, 30 campaigns across real-world consumer & developer brands) for reproducible, zero-leakage decision intelligence research.
