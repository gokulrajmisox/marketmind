# MarketMind Architecture

**Tagline:** Every dollar needs evidence.

---

## 1. System Topology

```
┌──────────────────────────────────────────────────────────────────────┐
│                   Next.js 16 App Router Frontend (:3000)             │
│  / (Story) · /overview (Executive | Budget Intel | Eval & Export)    │
│  /campaigns · /recommendations · /budget (Simulator) · /history      │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ REST JSON + CSV/MD Downloads (/api/v1/*)
┌───────────────────────────────▼──────────────────────────────────────┐
│            MarketMind Workspace & Engine API (:3001, Express)        │
│  workspaceRouter.ts ──► runDecisionEngine() (marketmind-engine/)     │
│                     ──► SQLite State (ws_decisions, ws_audit,        │
│                         ws_scenarios, ws_outcomes)                   │
└──────────────┬────────────────────────────────────────┬──────────────┘
               │                                        │
┌──────────────▼──────────────────┐     ┌───────────────▼──────────────┐
│  Mounted Dataset / Evidence     │     │   Rust Data Foundation       │
│  hackerrank-orchestrate-dec26   │     │   (backend/ Axum + rusqlite  │
│  30 campaigns · 537 requests    │     │   + Supabase SQL 0001..0004) │
└─────────────────────────────────┘     └──────────────────────────────┘
```

---

## 2. Navigation & Information Architecture

Primary sidebar navigation is restricted to four marketer-centric destinations:

1. **Overview (`/overview`):** Houses three contextual tabs without inflating navigation:
   - *Executive Overview*: Total Requested Budget, Recommended Allocation, Unallocated Budget, Campaigns Requiring Attention, Pending Recommendations, Warnings, Latest Decisions, and Campaign Health.
   - *Budget Intelligence*: Requested vs. Allocated Breakdown, Allocation by Objective, Real `as_of` Budget Trend, and Interactive Campaign Ranking (`Spend`, `Cost / Outcome`, `Conversion Rate`, `ROAS`, `Net Value`).
   - *Evaluation & Export*: Independent Evaluation Center (scored 500 / sample 37 / all 537 + pass/fail drill-down + live re-run) and Output Contract Validation & Download Center.
2. **Campaigns (`/campaigns`, `/campaigns/[id]`):** Account explorer exposing `Scale | Watch | Reduce | Insufficient Data` statuses, market scopes, creatives, split tests, and active caps.
3. **Recommendations (`/recommendations`, `/recommendations/[caseId]`):** Decision Inbox & 60-Second Review answering *What is happening?*, *What should change?*, *Why?*, *What are the risks?*, and *What happens next?*, with origin-aware approval/decline/adjustment workflows. (`/inbox` redirects cleanly here.)
4. **History (`/history`):** Immutable, versioned audit log separating AI proposal creation, human sign-off, live spend confirmation, and observed post-decision outcomes.

Additional focused tools accessible via contextual links and quick-jump (`Ctrl+K`):
- **Budget Simulator (`/budget`):** Real backend counterfactual validation & Bayesian prediction workbench.
- **Evidence Explorer (`/evidence`):** Filterable source-record browser preserving full `Client -> Campaign -> Ad -> Market -> Observation` provenance.

---

## 3. Core Workspace API Contracts (`/api/v1/*`)

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/v1/health` | `GET` | Real-time API readiness, latency probe target, dataset mount status, engine/model versions, persisted decision count. |
| `/api/v1/overview?campaignId=` | `GET` | Aggregated KPIs, reporting windows, client list, pending recommendations, warnings, campaign health, and latest activity. |
| `/api/v1/campaigns?campaignId=` | `GET` | Enriched campaign catalog with markets, spend, outcomes, ROAS/net value (or `null`), and `PerformanceStatus`. |
| `/api/v1/campaigns/:id` | `GET` | Full campaign detail including creatives, regional market performance, split tests, ad caps, and request queue. |
| `/api/v1/budget-intelligence?campaignId=` | `GET` | Requested vs. allocated breakdown, by-objective totals, real `as_of` cutoff series, and campaign ranking metrics. |
| `/api/v1/decisions` & `/decisions/:caseId` | `GET` | Filterable inbox list and deep single-case review payload (scopes, creatives, comparable rows, constraints, audit trail). |
| `/api/v1/decisions/:caseId/review` | `POST` | Persists versioned `approved`, `rejected`, or `modified` state in `ws_decisions` + `ws_audit` with hard constraint enforcement. |
| `/api/v1/decisions/:caseId/implement` & `/outcome` | `POST` | Records confirmed live execution separately from subsequent observed business outcomes. |
| `/api/v1/decisions/:caseId/replay` | `GET` | Re-runs deterministic engine on stored request/evidence snapshot and verifies allocation & unallocated equality. |
| `/api/v1/budget-planner/validate` | `POST` | Validates custom hypothetical splits against hard constraints/caps and returns backend counterfactual outcome & uncertainty estimates. |
| `/api/v1/evaluation` & `/evaluation/run` | `GET`/`POST` | Runs portfolio audit across `scored`, `sample`, or `all` scopes returning pass/fail rates, constraint compliance, reconciliation errors, evidence coverage, abstention quality, and per-case failure diagnostics. |
| `/api/v1/export/validate` & `/export/download` | `GET` | Validates the 8-column official challenge CSV contract (`case_id` uniqueness, valid JSON arrays, budget math, secondary constraints) prior to serving CSV/MD/JSON downloads. |
