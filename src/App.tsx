/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';

interface HealthPayload {
  status: string;
  engine: string;
  engineVersion: string;
  modelVersion: string;
  optimizerVersion: string;
  defaultDatasetAvailable: boolean;
  storedDecisionsCount: number;
  lastBenchmarkRunAt: string | null;
}

interface InventoryPayload {
  totalRows: number;
  uniqueCaseIds: number;
  uniqueCampaignIds: string[];
  duplicatePromptTuples: number;
  objectives: Record<string, number>;
  secondaryOperators: Record<string, number>;
  externalEvidenceMounted: boolean;
}

export default function App() {
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [inventory, setInventory] = useState<InventoryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch('/health').then((r) => r.json() as Promise<HealthPayload>),
      fetch('/inventory').then((r) => r.json() as Promise<InventoryPayload>),
    ])
      .then(([h, inv]) => {
        setHealth(h);
        setInventory(inv);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to reach engine API'));
  }, []);

  return (
    <main className="min-h-screen bg-neutral-950 text-neutral-100 font-mono text-sm p-8 max-w-4xl mx-auto">
      <h1 className="text-lg font-semibold tracking-tight">MarketMind Intelligence Engine</h1>
      <p className="text-neutral-400 mt-1">
        Headless evidence-driven marketing decision engine (API + CLI). No frontend dashboard by design.
      </p>

      {error && (
        <pre className="mt-4 p-3 border border-red-800 bg-red-950/40 text-red-200">{error}</pre>
      )}

      <section className="mt-6 border border-neutral-800 p-4">
        <h2 className="text-xs uppercase tracking-wider text-neutral-400">Engine Health (GET /health)</h2>
        <pre className="mt-2 text-xs text-neutral-200 overflow-x-auto">
          {health ? JSON.stringify(health, null, 2) : 'Loading...'}
        </pre>
      </section>

      <section className="mt-4 border border-neutral-800 p-4">
        <h2 className="text-xs uppercase tracking-wider text-neutral-400">Dataset Inventory (GET /inventory)</h2>
        <pre className="mt-2 text-xs text-neutral-200 overflow-x-auto">
          {inventory ? JSON.stringify(inventory, null, 2) : 'Loading...'}
        </pre>
      </section>

      <section className="mt-4 border border-neutral-800 p-4">
        <h2 className="text-xs uppercase tracking-wider text-neutral-400">API &amp; CLI Endpoints</h2>
        <pre className="mt-2 text-xs text-neutral-300 overflow-x-auto">{`HTTP API:
  GET  /health
  GET  /inventory
  POST /decision
  POST /benchmark/run
  GET  /decision/:case_id
  GET  /benchmark/evaluation

CLI:
  npm run marketmind -- run --input public/assets/aistudio/marketing_requests_d45e308c.csv --output marketmind-engine/results.csv
  npm run marketmind -- validate --input marketmind-engine/results.csv
  npm run marketmind -- evaluate --input marketmind-engine/results.csv
  npm run marketmind -- explain --case case_293`}</pre>
      </section>
    </main>
  );
}
