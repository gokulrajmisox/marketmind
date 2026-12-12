# MarketMind Phase 1: Repository & Data Inventory Report

Generated from direct inspection of the workspace prior to modeling. Source files were never modified.

## 1. Repository Files Discovered

| File Path | Type | Size / Rows | Role |
|---|---|---|---|
| `public/assets/aistudio/marketing_requests_d45e308c.csv` | CSV (RFC-4180) | 500 request rows + 1 header (263,583 bytes) | Official challenge marketing decision requests |
| `public/assets/aistudio/Paste_December_12__2026_-_7_58PM_dbe54b62` | Markdown Spec | 996 lines (25,040 bytes) | Architecture and research specification |

### Missing External Evidence Sources (Explicitly Documented)
The workspace currently contains **no external campaign database or media files**:
- No SQLite database (referenced by `case_293`, `case_442` for scope and current ad caps)
- No historical ad delivery / performance CSV/JSON tables (`delivery_1963` through `delivery_2356` referenced in 57 benchmark cases; `ad_09` through `ad_140` referenced in 32 unique ad IDs)
- No creative media assets (video cuts, still images, thumbnails, storefront artwork)
- No signed placement notes, experiment assignment audit logs, or client brief tables

**Engineering Consequence:** Per Principle 6 (*Abstention before fabrication*), the engine never fabricates missing campaign records. When run without an external evidence store, it extracts and evaluates all verifiable inline request data (fixed booking options, unresolved audit cohort bounds, effective-date shared caps, signed contribution terms) and explicitly abstains whenever external performance, creative, or cap evidence is absent. When an external evidence store (JSON/CSV directory or SQLite DB) is mounted via `--evidence`, all 10 pipeline stages operate over the complete evidence set.

---

## 2. Schema of `marketing_requests_d45e308c.csv`

| # | Column | Type | Non-Empty | Empty | Notes / Domain |
|---|---|---|---|---|---|
| 1 | `case_id` | string | 500 | 0 | Unique (`case_36` .. `case_643`), 0 duplicates |
| 2 | `campaign_id` | string | 500 | 0 | 30 unique campaigns (`campaign_01` .. `campaign_30`) |
| 3 | `question` | string | 500 | 0 | Natural-language request + inline constraints/terms |
| 4 | `as_of` | ISO date (`YYYY-MM-DD`) | 500 | 0 | Range `2026-01-13` to `2026-12-20` (temporal cutoff) |
| 5 | `decision_deadline` | ISO date (`YYYY-MM-DD`) | 500 | 0 | Range `2026-01-17` to `2026-12-23`; 0 cases have `as_of > decision_deadline` |
| 6 | `budget_usd` | number | 500 | 0 | Range `$120` to `$215` |
| 7 | `objective` | enum | 500 | 0 | `cost_per_outcome` (418), `net_value` (52), `max_confirmed_outcomes` (30) |
| 8 | `success_event` | string | 500 | 0 | 30 distinct campaign-specific outcome definitions |
| 9 | `outcome_value_usd` | number (nullable) | 36 | 464 | Present on subset of `net_value` cases (e.g., `$26.0`, `$42.0`) |
| 10 | `incentive_cost_usd` | number (nullable) | 10 | 490 | Per-order incentive cost on full-budget `net_value` reservation cases (`$0.55`..`$3.00`) |
| 11 | `secondary_metric` | string | 500 | 0 | 33 distinct quality/risk/audit metrics |
| 12 | `secondary_operator` | enum | 500 | 0 | `<=` (490 upper caps), `>=` (10 quality floors) |
| 13 | `secondary_limit_pct` | number | 500 | 0 | Percentage thresholds from `2%` to `95%` |

---

## 3. Data Quality & Structural Findings

1. **Duplicate Prompt Tuples:** 171 pairs of distinct `case_id`s share identical `(campaign_id, question, as_of, budget_usd)` tuples (e.g., `case_100` & `case_195`, `case_91` & `case_113`). Each `case_id` must still receive its own unique output row and deterministic decision.
2. **Temporal Integrity:** Every row satisfies `as_of <= decision_deadline`. Any retrieved external record with `reporting_end > as_of`, `published_at > as_of`, or `effective_date > as_of` must be strictly filtered out to prevent data leakage.
3. **Secondary Constraint Polarity:** 490 cases enforce upper caps (`<=`, e.g., return rates, cancellation rates, failure rates, misrouting rates `2%`..`20%`), while 10 cases enforce lower quality floors (`>=`, e.g., `approved_poster_share_of_qr_entries >= 85%`, `first_attempt_assigned_test_link_share >= 95%`, `target_company_share_of_booked_demos >= 80%`).
4. **Inline Quantitative Evidence Present in Requests:**
   - **Fixed-option combinatorial rollout cases (2):** `case_293` (account-wide 10% uninstall cap) and `case_442` (account-wide 10% + per-market 12% uninstall cap) supply complete projected spend, orders, installs, and uninstalls for 3 fixed non-proratable options, while still referencing SQLite scope and current ad caps.
   - **Unresolved audit cohort worst-case bound cases (2):** `case_642` (0/98 adjudicated misroutes, 2 unresolved, denominator 100 -> worst-case 2.0% <= 2%) and `case_643` (1/98 adjudicated misroutes, 2 unresolved -> worst-case 3.0% > 2%).
   - **Effective-date shared caps (18):** Requests specify two dated shared caps across two ads; the engine resolves the latest cap with `effective_date <= as_of`.
   - **Signed per-unit contribution terms (6):** Requests specify dated unit economics per ad (`ad_09` vs `ad_11`, `ad_50` vs `ad_51`, `ad_123` vs `ad_124`).
   - **Minimum confirmed outcomes gates (40):** Requests require `>= N` confirmed outcomes (`8`..`11`) before funding an unproven option.
   - **Rollout + separate A/B test slot sizing (14):** Requests define minimum media per arm (`$20`..`$32`) and optional one-time setup fee (`$6`..`$16`).

---

## 4. Runtime Note

`rustc` / `cargo` are not installed in this container environment (`Node.js v22.23.5`, `TypeScript`, `tsx`, `node:sqlite` are available). The engine implements the exact 15-module architecture in strict TypeScript with zero frontend coupling, a deterministic CLI (`marketmind`), an Express REST API, built-in SQLite/CSV/JSON evidence adapters, and `node:test` verification suites.
