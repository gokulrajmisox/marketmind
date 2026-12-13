# MarketMind Full System Test Report

**Test Date:** `2026-12-13`  
**Environment:** Node.js `v22.23.5`, Next.js `16.5.1` (Turbopack), Express `4.21.2`, SQLite WAL (`node:sqlite`), Playwright Chromium (`playwright-cli 0.1.22`).

---

## 1. Automated Backend & Engine Test Suite (`npm test`)

Command: `npm test` (`tsx --test marketmind-engine/tests/*.test.ts`)

| Test Suite File | Scope | Result |
| --- | --- | --- |
| `adversarial.test.ts` | 28 adversarial scenarios including `4.16% <= 6%` semantic check, `$0` & `$0.50` budgets, `$1M` extrapolation cap, strict `<` vs `<=` boundary, tampered auditor detection | **PASS (28/28)** |
| `benchmark.test.ts` | Legacy benchmark runner & evaluation checks | **PASS** |
| `benchmark_lab.test.ts` | 5-model Scientific Benchmark Lab across 3 tracks, anti-leakage checks, Holm-Bonferroni significance, CSV summary, 6 SVG charts | **PASS** |
| `official_csv.test.ts` | Official 8-column RFC 4180 CSV export, SHA-256 verification, strict schema/reconciliation/constraint validator | **PASS** |
| `persistence.test.ts` | SQL migrations `0001–0006` structural checks, prod fail-fast env validation, SQLite atomic transactions, rollback, concurrency locks, restart persistence | **PASS** |
| `security.test.ts` | JWT AuthN, RBAC (`viewer`/`reviewer`/`admin`), BOLA tenant isolation, input validation, strict CORS, security headers, rate limits, idempotency, immutable audit logs | **PASS** |
| `unit.test.ts` | Beta/Gamma special functions, 5 secondary operators, cohort bounds, combinatorial caps, temporal anti-leakage, path traversal guard | **PASS** |
| `upgrade.test.ts` | Hill/Log LOOCV response curves, marginal concave optimizer, creative fatigue, 12-dim comparability, VoI experiments, 12-point auditor, 8-variant ablation | **PASS (9/9)** |
| **Total Backend Suite** | **All 8 test files** | **65 / 65 PASSED (0 failed, 7.0s)** |

---

## 2. Frontend Build, Typecheck & Unit Tests

| Command | Scope | Result |
| --- | --- | --- |
| `npm --prefix frontend run lint` (`tsc --noEmit`) | TypeScript strict typecheck across Next.js 16 App Router workspace | **PASS (0 errors)** |
| `npm --prefix frontend run test:unit` | Frontend formatters, pagination, data mapping unit tests | **PASS (12/12 passed)** |
| `NODE_ENV=production MARKETMIND_API_URL=http://127.0.0.1:3000 npm --prefix frontend run build` | Production Turbopack build of all 10 routes | **PASS (Compiled in 4.9s, TS in 7.5s)** |

---

## 3. Scientific Benchmark Lab CLI Verification

| Command | Result |
| --- | --- |
| `npm run marketmind -- benchmark run` | **PASS** (`valid: true`, `0 errors`, `2795.86 ms`, generated JSON, CSV, Markdown, and 6 SVG charts) |
| `npm run marketmind -- benchmark compare` | **PASS** (printed 5-model Track 1 & Track 3 comparison) |
| `npm run marketmind -- benchmark validate` | **PASS** (`valid: true`, `errors: []`) |

---

## 4. Live API Runtime Smoke Checks (`http://127.0.0.1:3000`)

| Endpoint | HTTP Status | Verified Payload |
| --- | --- | --- |
| `GET /api/v1/health` | `200 OK` | `datasetMounted: true`, `totalCampaigns: 30`, `totalRequests: 537`, `databaseMode: "sqlite"`, `databaseHealthy: true` |
| `GET /api/v1/database/health` | `200 OK` | Active storage health & schema migration status |
| `GET /api/v1/overview` | `200 OK` | `activeReviewBudgetUsd: 75963`, `recommendedAllocatedUsd: 35050`, `unallocatedBudgetUsd: 40913` |
| `GET /api/v1/decisions?limit=550` | `200 OK` | `537` items matching `/overview` totals (`$35,050` allocated, `$40,913` unallocated) |
| `POST /api/v1/budget-planner/validate` | `200 OK` | Live guardrail checks + counterfactual simulation (`Expected Outcomes: 24.6`) |
| `GET /api/v1/evaluation?split=scored` | `200 OK` | `500` cases audited (`499` passed, `1` legacy seeded exception `case_189`) |

---

## 5. End-to-End Playwright Browser Verification (`http://127.0.0.1:3002 -> :3000`)

Verified with headless Chromium (`playwright-cli`) across **3 viewports** and **all primary & secondary routes**:

| Route | Desktop (`1440×900`) | Tablet (`768×1024`) | Mobile (`390×844`) | Broken Images | Console Errors |
| --- | --- | --- | --- | ---: | ---: |
| `/` | PASS (`overflowX: false`) | — | PASS (`overflowX: false`) | `0` | `0` |
| `/overview` (+ Eval & Export tab) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |
| `/campaigns` | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |
| `/campaigns/campaign_01` | PASS (`overflowX: false`) | — | — | `0` | `0` |
| `/recommendations` | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |
| `/recommendations/case_02` | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |
| `/evidence` | PASS (`overflowX: false`) | — | — | `0` | `0` |
| `/budget` (live slider validation) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |
| `/history` | PASS (`overflowX: false`) | PASS (`overflowX: false`) | PASS (`overflowX: false`) | `0` | `0` |

**Post-fix Browser Result:** `0` console errors, `0` warnings, `0` broken images, `0` horizontal overflow across Desktop, Tablet, and Mobile.
