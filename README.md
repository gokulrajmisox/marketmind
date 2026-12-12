# MarketMind — Marketing Intelligence & Decision Data Foundation

## Architecture Overview

1. **MarketMind Intelligence Engine (`server.ts`, `marketmind-engine/`)**:
   - Express API + TypeScript decision engine (`runDecisionEngine`, `DecisionMemoryStore`, `evaluateBenchmarkDecisions`, `ablationRunner`).
   - Automatically mounts the HackerRank Orchestrate December 2026 dataset (`hackerrankBridge.ts`) across 30 campaign briefs, 221 creatives + media assets, 1,239 scopes, 2,155 deliveries, 4,571 outcome reports, 2,193 secondary constraint reports, 210 A/B comparison arms, 792 ad limits, 594 video segment records, 37 worked sample plans, and 500 scored requests.
   - Workspace REST API (`/api/v1/*`) persists append-only decision versions, reviewer approvals/rejections, custom budget planner scenarios, and post-decision actual outcomes in `data/marketmind_workspace.db`.
2. **Rust Data Foundation & PostgreSQL/Supabase Schema (`backend/`, `supabase/migrations/`)**:
   - Versioned SQL migrations (`0001_canonical_schema.sql`, `0002_provenance_and_decisions.sql`, `0003_rls_and_indexes.sql`, `0004_rollback_all.sql`) with database-enforced tenant RLS, `NUMERIC(14,4)` monetary precision, explicit attribution windows, and evidence provenance snapshots.
   - Axum + SQLite (`rusqlite` bundled) service supporting idempotent CSV/JSON ingestion, duplicate detection, schema/type/referential/currency/attribution/staleness validation, deterministic SHA-256 evidence snapshot hashing, append-only decision versioning, and hard constraint checks.
3. **MarketMind Frontend (`frontend/`)**:
   - Next.js 16 App Router + TypeScript + Tailwind CSS v4 + Three.js / React Three Fiber + GSAP / ScrollTrigger + Lenis + Motion.
   - Editorial light-first design (`#F5F4F0` / `#FFFFFF` / `#ECEBE5` / `#20231F` / `#A8C987`) and curated dark executive mode (`#171A18` / `#222722`).
   - Primary routes: `/` (3D parallax storytelling landing page), `/overview`, `/campaigns`, `/campaigns/[id]`, `/inbox`, `/inbox/[caseId]` (5-part Decision Review), `/budget`, `/evidence`, `/history`.

## Running Locally

### 1. Start the Backend Engine & Workspace API (`:3001`)
```bash
cd marketmind
$env:API_ONLY="true"; $env:PORT="3001"; npx tsx server.ts
```

### 2. Start the Next.js Frontend (`:3000`)
```bash
cd marketmind/frontend
npm run dev
```
Open `http://127.0.0.1:3000`.

### 3. Tests & Benchmarks
- **Engine unit & benchmark tests:** `npm test`
- **Rust data foundation integration tests:** `cargo test --manifest-path backend/Cargo.toml`
- **Rust data ingestion CLI:** `cargo run --manifest-path backend/Cargo.toml -- --ingest-only`
- **Frontend typecheck & production build:** `npm --prefix frontend run lint && npm --prefix frontend run build`
