# Official HackerRank Orchestrate Challenge CSV Contract

This specification is derived directly from the repository's actual challenge files:
- Input specification: `dataset/marketing_requests.csv` (500 scored requests) and `dataset/sample_marketing_requests.csv` (37 worked sample requests).
- Output specification: `dataset/output_json.md`, `dataset/output.csv` (official header template), and `dataset/sample_output.csv` (37 worked reference outputs).

No columns or rules in this document were invented.

---

## 1. Official Input CSV Schema (`marketing_requests.csv`)

- **Encoding**: UTF-8 (with optional UTF-8 BOM stripped cleanly on ingest), RFC-4180 CSV quoting, LF or CRLF line endings.
- **Row Count**: 500 scored requests in `dataset/marketing_requests.csv`; 37 sample requests in `dataset/sample_marketing_requests.csv`.
- **Exact Column Order (13 columns)**:

| # | Column Name | Type | Nullable | Constraints / Allowed Values |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `case_id` | string | No | Unique identifier per row (`^[A-Za-z0-9_-]{1,64}$`, e.g. `case_36`) |
| 2 | `campaign_id` | string | No | Non-empty campaign identifier (e.g. `campaign_02`) |
| 3 | `question` | string | No | Non-empty marketing decision prompt (may contain commas, quotes, newlines) |
| 4 | `as_of` | ISO date | No | `YYYY-MM-DD`; strict temporal evidence cutoff |
| 5 | `decision_deadline` | ISO date | No | `YYYY-MM-DD`; must satisfy `decision_deadline >= as_of` |
| 6 | `budget_usd` | decimal | No | Finite number `>= 0` (USD, 4-decimal micro-USD safe) |
| 7 | `objective` | enum | No | `cost_per_outcome` \| `net_value` \| `max_confirmed_outcomes` |
| 8 | `success_event` | string | No | Non-empty qualifying outcome event identifier |
| 9 | `outcome_value_usd` | decimal | Yes | Empty string `""` or finite number `>= 0` |
| 10 | `incentive_cost_usd` | decimal | Yes | Empty string `""` or finite number `>= 0` |
| 11 | `secondary_metric` | string | No | Non-empty secondary constraint metric key |
| 12 | `secondary_operator` | enum | No | `<=` \| `<` \| `>=` \| `>` \| `=` |
| 13 | `secondary_limit_pct` | decimal | No | Finite number in `[0, 100]` |

---

## 2. Official Output CSV Schema (`output.csv`)

Derived verbatim from `dataset/output.csv`, `dataset/sample_output.csv`, and `dataset/output_json.md`.

- **Encoding**: UTF-8 (no BOM), LF newlines (`\n`), RFC-4180 quoting (`"` doubled to `""`), **no extra index column**, **no internal debug columns**, **exactly one header row**.
- **Row Count & Ordering**: Must contain **one row per input request** in the exact input `case_id` order (500 rows for `scored`, 37 rows for `sample`), with zero missing `case_id`s and zero duplicate `case_id`s.
- **Exact Column Order (8 columns)**:

| # | Column Name | Type | Nullable / Empty Rule | Official Contract (`dataset/output_json.md`) |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `case_id` | string | Never empty | Exact input `case_id` |
| 2 | `allocations_json` | JSON array | Never empty (`[]` for abstention) | Array of `{"ad_variant_id": string, "scope": {"scope_id": string}, "allocation_usd": number}`. All amounts `>= 0`; no duplicate `(ad_variant_id, scope_id)` rows. |
| 3 | `unallocated_budget_usd` | decimal | Never empty (`0` for zero) | Nonnegative finite number (`USD`, up to 2–4 decimal precision, no trailing currency symbol). Reconciles via exact integer micro-USD arithmetic: `sum(allocations_json[*].allocation_usd) + unallocated_budget_usd === budget_usd`. |
| 4 | `decision_metrics_json` | JSON array | Never empty (`[]` if none) | Array of per-ad/scope metrics with `ad_variant_id`, `scope: { scope_id }`, `primary: { name, value, unit, status }`, `secondary: { name, value, unit, status, operator, limit, meets_limit }`. Allowed `status`: `confirmed`, `pending`, `unavailable`, `partial_window`, `projected`. `meets_limit`: `true`, `false`, or `null`. Use `null` when unreportable, `0` for a measured zero. |
| 5 | `creative_recommendations_json` | JSON array | Never empty (`[]` if none) | Array of `{"ad_variant_id": string \| null, "element": string, "proposed_change": string, "reference"?: string}`. |
| 6 | `comparisons_json` | JSON array | Never empty (`[]` if none) | Array of objects with `status` (`"analyzed"` \| `"proposed"`), `comparison_id` (string or `null`), `arms: string[]`, `varied: string[]`, `held_fixed: string[]`, plus `finding` (analyzed) or `decision_rule` (proposed), and optional pricing/feasibility keys (`estimated_cost_usd`, `available_for_test_usd`, `fits_budget`, `fits_deadline`). |
| 7 | `evidence_refs_json` | JSON array | Never empty (`[]` only if zero evidence exists) | Array of `{"source_id": string, "detail": string}`. |
| 8 | `rationale` | string | Never empty | Plain-text rationale explaining selected allocations, secondary constraint compliance, and why any budget remains unallocated. |

---

## 3. Insufficient Evidence & Abstention Representation

Per `dataset/output_json.md` and worked examples in `dataset/sample_output.csv`, when settled evidence is missing, pending past cutoff, or fails secondary constraints:
- `allocations_json` is `[]`
- `unallocated_budget_usd` equals the full `budget_usd` (or remaining unallocated balance after feasible allocations)
- `decision_metrics_json` marks unsettled metrics with `"value": null`, `"status": "pending"` or `"unavailable"`, and `"meets_limit": null`
- `rationale` explicitly states what evidence is missing/pending/failing and why funds were held unallocated.

---

## 4. Separation from Analytics / Internal Exports

- **Official Challenge Export** (`GET /api/v1/export/csv` and `GET /api/v1/export/download?kind=results_csv`) emits **ONLY** the 8 official columns above. Export metadata (checksum, row count, dataset version, validation status) is returned via HTTP headers (`X-MarketMind-Export-Sha256`, `X-MarketMind-Row-Count`, `X-MarketMind-Schema-Version`) — never as extra CSV columns.
- **Analytics Exports** (`kind=decision_history_csv`, `kind=campaign_performance_csv`, `kind=evaluation_csv`, `kind=evaluation_report`, `kind=decision_audit`) are strictly separated from the official challenge output.

---

## 5. CSV Formula Injection Protection

Spreadsheet clients interpret cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` as formulas.
- **Numeric columns** (`unallocated_budget_usd`, monetary/metric fields in analytics exports): Validated as strict finite numbers and emitted cleanly without quote-prefix corruption.
- **JSON array columns** (`*_json`): Validated as JSON arrays (always beginning with `[`), never starting with formula prefixes.
- **Textual columns** (`rationale`, and free-text fields in analytics exports): Leading dangerous formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) are safely neutralized with a leading apostrophe (`'`) before RFC-4180 quoting so untrusted text cannot execute spreadsheet formulas while preserving legitimate evaluator numeric & JSON parsing.
