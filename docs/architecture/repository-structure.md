# MarketMind Repository Structure

This guide documents the organized layout of the MarketMind repository, clarifying the active runtime paths, test suites, database migrations, dataset artifacts, and legacy/secondary modules preserved for backwards compatibility.

---

## Top-Level Layout

```text
marketmind/
├── frontend/                     # Active Next.js 16 App Router workspace (deployed via vercel.json)
│   ├── src/app/                  # Routes: /, /overview, /campaigns, /recommendations, /budget, /evidence, /history
│   ├── src/components/           # AppShell (4 primary nav destinations), Decision Review, Evaluation & Export UI
│   └── src/lib/                  # Typed API client, formatters, pagination, unit tests (12/12 passing)
├── marketmind-engine/            # Core TypeScript AI Decision Engine, REST API, Persistence & Benchmark Lab
│   ├── cli.ts                    # CLI: run | validate | benchmark <run|compare|report|validate> | ablation | explain
│   ├── config/                   # default.config.json (versioned engine hyperparameters)
│   ├── modules/
│   │   ├── api/                  # workspaceRouter.ts, router.ts (Express REST routes)
│   │   ├── auditor/              # independentAuditor.ts (12-point independent quality verifier)
│   │   ├── constraints/          # constraintEngine.ts (5-state feasibility + semantic risk separation)
│   │   ├── decision/             # engine.ts (main orchestrator)
│   │   ├── domain/               # types.ts (strict TypeScript domain contracts)
│   │   ├── evaluation/           # benchmarkLab.ts, benchmarkCharts.ts, ablationRunner.ts, evaluator.ts
│   │   ├── evidence/             # normalizer.ts (12-dimension comparability & fatigue)
│   │   ├── experimentation/      # experimentDesigner.ts (power & EVSI VoI calculator)
│   │   ├── export/               # officialCsvExporter.ts (RFC 4180 8-col CSV + SHA-256 validator)
│   │   ├── forecasting/          # bayesianEngine.ts, responseModel.ts (Beta/Gamma + Hill/Log LOOCV)
│   │   ├── ingestion/            # hackerrankBridge.ts (buildCaseEvidenceStore), requestParser.ts, evidenceLoader.ts
│   │   ├── memory/               # decisionMemory.ts (anti-leakage longitudinal memory)
│   │   ├── optimization/         # optimizer.ts (constrained marginal risk-adjusted allocator)
│   │   ├── retrieval/            # retriever.ts (as_of temporal anti-leakage gate)
│   │   ├── security/             # authMiddleware.ts (JWT/RBAC/BOLA), securityMiddleware.ts (CORS/CSP/rate-limit)
│   │   ├── statistics/           # mathUtils.ts (special functions & exact stats)
│   │   ├── storage/              # envConfig.ts, migrate.ts, postgresRepository.ts, sqliteRepository.ts
│   │   └── validation/           # financialMath.ts (BigInt micro-USD reconciliation)
│   └── tests/                    # 8 automated test suites (65/65 passing via `npm test`)
├── supabase/migrations/          # Versioned PostgreSQL SQL migrations (0001–0006 + rollback + RLS)
├── dataset/                      # Mounted real challenge dataset (500 scored, 37 sample, 6 SQLite DBs, briefs, media)
├── docs/
│   ├── architecture/             # system-architecture.md, repository-structure.md
│   ├── audits/                   # product-alignment-matrix.md, product-gap-report.md, test/security/integrity reports
│   ├── benchmarks/               # benchmark-methodology.md, benchmark-report.md, JSON/CSV artifacts, 6 SVG charts
│   ├── media/                    # hero-animation.svg/.gif, 4 live GIF demos, 3 editorial SVG architecture diagrams
│   └── screenshots/              # 10 verified real application screenshots (Desktop 1440px + Mobile 390px)
├── server.ts & app.ts            # Express server entry point (port 3000) mounting Workspace API + Vite dev shell
├── api/index.ts                  # Serverless API adapter
├── src/                          # Lightweight Vite API status shell served on root port 3000 (preserved)
├── backend/                      # Standalone Rust (Axum + SQLite) data foundation crate (secondary/preserved)
├── public/assets/aistudio/       # Legacy CSV fixture referenced by legacy unit/benchmark tests (preserved)
└── vercel.json                   # Vercel deployment routing configuration
```

---

## Intentional Preservation Decisions

1. **No Destructive Deletion of Legacy Fixtures:** `public/assets/aistudio/marketing_requests_d45e308c.csv` is explicitly retained because `unit.test.ts`, `benchmark.test.ts`, and `cli.ts` (`LEGACY_REQUESTS`) reference it.
2. **Active Frontend vs. Root Status Shell:** The full production MarketMind application lives in `frontend/` (Next.js 16). Root `src/App.tsx` is kept as a lightweight Vite status check served by `server.ts` so the workspace dev server starts cleanly on port `3000`.
3. **Standalone Rust Crate (`backend/`):** Preserved untouched as an independent canonicalization reference crate; the active full-stack runtime uses `marketmind-engine/`.
