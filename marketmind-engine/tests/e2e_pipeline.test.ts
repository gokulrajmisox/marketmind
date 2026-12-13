import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createMarketMindApp } from '../../app';
import { loadMountedHackerrankDataset } from '../modules/ingestion/hackerrankBridge';
import {
  OFFICIAL_HACKERRANK_OUTPUT_HEADERS,
  runDeterministicOfficialCsvPipeline,
  validateOfficialOutputCsvFile,
} from '../modules/export/officialCsvExporter';

const E2E_JWT_SECRET = 'e2e_pipeline_signing_secret_for_marketmind_verification_64bytes!!';

test('Full E2E Pipeline: CSV Import -> Decision Execution -> Review/Approve/Implement/Outcome -> Restart Durability -> Authenticated Official CSV Export & Re-Parse Validation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-e2e-'));
  const sqlitePath = path.join(tmpDir, 'e2e_workspace.db');
  const memPath = path.join(tmpDir, 'e2e_memory.json');

  const envSource: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    MARKETMIND_DB_MODE: 'sqlite',
    MARKETMIND_SQLITE_PATH: sqlitePath,
    MARKETMIND_JWT_SECRET: E2E_JWT_SECRET,
    MARKETMIND_REQUIRE_AUTH_FOR_READS: 'false',
    CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
    RATE_LIMIT_MAX_MUTATIONS: '200',
    RATE_LIMIT_MAX_EXPORTS: '200',
  };

  try {
    // --- BOOT 1: Import CSV, execute decisions, approve -> implement -> record outcome ---
    const app1 = await createMarketMindApp({
      workspaceRoot: process.cwd(),
      envSource,
      memoryFilePath: null,
    });
    const server1 = http.createServer(app1.app);
    await new Promise<void>((resolve) => server1.listen(0, '127.0.0.1', resolve));
    const port1 = (server1.address() as { port: number }).port;
    const url1 = `http://127.0.0.1:${port1}`;

    const adminToken = app1.authService.issueToken({
      sub: 'e2e_admin',
      role: 'admin',
      tenant_id: 'mm_default',
      allowed_clients: ['*'],
      allowed_campaigns: ['*'],
    });
    const authHeaders = {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    };

    try {
      // 1. Check /api/v1/database/health
      const dbHealthRes = await fetch(`${url1}/api/v1/database/health`);
      assert.equal(dbHealthRes.status, 200);
      const dbHealth = (await dbHealthRes.json()) as { healthy: boolean; counts: { decisions: number } };
      assert.equal(dbHealth.healthy, true);
      assert.ok(dbHealth.counts.decisions >= 67);

      // 2. Import real sample_marketing_requests.csv + 1 intentionally malformed row via API
      const realSampleCsv = fs.readFileSync(
        path.resolve(process.cwd(), 'dataset', 'sample_marketing_requests.csv'),
        'utf-8',
      );
      const importCsvWithBadRow =
        realSampleCsv.trimEnd() +
        '\ncase_invalid_e2e,campaign_01,"Bad negative budget",2026-03-01,2026-03-10,-250,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n';

      const importRes = await fetch(`${url1}/api/v1/requests/import`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          csv: importCsvWithBadRow,
          sourceName: 'e2e_sample_with_1_invalid.csv',
          datasetVersion: 'e2e_v1',
        }),
      });
      assert.equal(importRes.status, 201);
      const importJson = (await importRes.json()) as {
        batchId: string;
        totalRows: number;
        validRows: number;
        invalidRows: number;
        status: string;
      };
      assert.equal(importJson.totalRows, 38);
      assert.equal(importJson.validRows, 37);
      assert.equal(importJson.invalidRows, 1);
      assert.equal(importJson.status, 'completed_with_errors');

      // 3. Execute deterministic decision engine via POST /api/v1/decisions/run
      const runRes = await fetch(`${url1}/api/v1/decisions/run`, {
        method: 'POST',
        headers: { ...authHeaders, 'Idempotency-Key': 'e2e_run_case_01' },
        body: JSON.stringify({ caseId: 'case_01' }),
      });
      assert.equal(runRes.status, 201);
      const runJson = (await runRes.json()) as { count: number; decisions: Array<{ versionNumber: number }> };
      assert.equal(runJson.count, 1);
      assert.ok(runJson.decisions[0].versionNumber >= 2);

      // 4. Approve -> Implement -> Record Actual Outcome on case_01
      const approveRes = await fetch(`${url1}/api/v1/decisions/case_01/approve`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reasonCode: 'e2e_verified', reasonText: 'Approved after evidence check' }),
      });
      assert.equal(approveRes.status, 200);

      const implRes = await fetch(`${url1}/api/v1/decisions/case_01/implement`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(implRes.status, 200);

      const outcomeRes = await fetch(`${url1}/api/v1/decisions/case_01/outcome`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          observedSpendUsd: 4200,
          qualifyingOutcomes: 310,
          observedPrimaryValue: 13.55,
          observedSecondaryPct: 3.8,
          windowStart: '2026-03-01',
          windowEnd: '2026-03-14',
          notes: 'E2E post-implementation settlement',
        }),
      });
      assert.equal(outcomeRes.status, 200);

      // 5. Run persisted evaluation
      const evalRes = await fetch(`${url1}/api/v1/evaluation/run`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ scope: 'sample' }),
      });
      assert.equal(evalRes.status, 200);
      const evalJson = (await evalRes.json()) as { evaluationId: string; totalCasesEvaluated: number; passRatePct: number };
      assert.ok(evalJson.evaluationId.startsWith('eval_'));
      assert.equal(evalJson.totalCasesEvaluated, 37);
      assert.equal(evalJson.passRatePct, 100);
    } finally {
      await new Promise<void>((resolve) => server1.close(() => resolve()));
      await app1.close();
    }

    // --- BOOT 2: Simulated server restart against the same persisted DB file ---
    const app2 = await createMarketMindApp({
      workspaceRoot: process.cwd(),
      envSource,
      memoryFilePath: null,
    });
    const server2 = http.createServer(app2.app);
    await new Promise<void>((resolve) => server2.listen(0, '127.0.0.1', resolve));
    const port2 = (server2.address() as { port: number }).port;
    const url2 = `http://127.0.0.1:${port2}`;

    const adminToken2 = app2.authService.issueToken({
      sub: 'e2e_admin',
      role: 'admin',
      tenant_id: 'mm_default',
      allowed_clients: ['*'],
      allowed_campaigns: ['*'],
    });

    try {
      // Verify case_01 survived restart with outcome_recorded status + audit trail + outcomes
      const detailRes = await fetch(`${url2}/api/v1/decisions/case_01`, {
        headers: { Authorization: `Bearer ${adminToken2}` },
      });
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()) as {
        decision: { status: string; versionNumber: number };
        actualOutcomes: Array<{ observedSpendUsd: number; qualifyingOutcomes: number }>;
        auditTrail: Array<{ toStatus: string }>;
      };
      assert.equal(detail.decision.status, 'outcome_recorded');
      assert.equal(detail.actualOutcomes.length, 1);
      assert.equal(detail.actualOutcomes[0].observedSpendUsd, 4200);
      assert.equal(detail.actualOutcomes[0].qualifyingOutcomes, 310);
      assert.ok(detail.auditTrail.some((a) => a.toStatus === 'approved'));
      assert.ok(detail.auditTrail.some((a) => a.toStatus === 'implemented'));
      assert.ok(detail.auditTrail.some((a) => a.toStatus === 'outcome_recorded'));

      // Verify immutable evidence endpoint
      const evRes = await fetch(`${url2}/api/v1/decisions/case_01/evidence`, {
        headers: { Authorization: `Bearer ${adminToken2}` },
      });
      assert.equal(evRes.status, 200);
      const evJson = (await evRes.json()) as { evidenceRefs: unknown[]; snapshotHash: string };
      assert.ok(evJson.snapshotHash.length > 0);
      assert.ok(evJson.evidenceRefs.length > 0);

      // Export Official 8-column CSV for ALL 500 scored requests via authenticated endpoint,
      // write to file, re-open, and independently validate!
      const exportScoredRes = await fetch(`${url2}/api/v1/export/csv?scope=scored`, {
        headers: { Authorization: `Bearer ${adminToken2}` },
      });
      assert.equal(exportScoredRes.status, 200);
      assert.equal(exportScoredRes.headers.get('x-marketmind-row-count'), '500');
      assert.equal(exportScoredRes.headers.get('x-marketmind-schema-version'), 'hackerrank-orchestrate-v1');
      assert.ok(exportScoredRes.headers.get('x-marketmind-export-sha256')?.length === 64);

      const exportedScoredCsv = await exportScoredRes.text();
      const exportedScoredPath = path.join(tmpDir, 'exported_scored_500.csv');
      fs.writeFileSync(exportedScoredPath, exportedScoredCsv, 'utf-8');

      const dataset = await loadMountedHackerrankDataset(process.cwd());
      assert.ok(dataset);
      const scoredVal = validateOfficialOutputCsvFile(exportedScoredPath, {
        expectedRequests: dataset.scoredRequests,
        dataset,
        enforceExactOrder: true,
      });
      assert.equal(scoredVal.valid, true, JSON.stringify(scoredVal, null, 2));
      assert.equal(scoredVal.rowCount, 500);
      assert.deepEqual(scoredVal.headers, [...OFFICIAL_HACKERRANK_OUTPUT_HEADERS]);
      assert.equal(scoredVal.budgetReconciliationErrors.length, 0);
      assert.equal(scoredVal.constraintViolations.length, 0);
      assert.equal(scoredVal.formulaInjectionViolations.length, 0);

      // Also verify deterministic standalone batch pipeline against full 500-row challenge input
      const scoredInputRaw = fs.readFileSync(
        path.resolve(process.cwd(), 'dataset', 'marketing_requests.csv'),
        'utf-8',
      );
      const cliOutPath = path.join(tmpDir, 'cli_deterministic_500.csv');
      const batchSummary = runDeterministicOfficialCsvPipeline({
        inputCsvContent: scoredInputRaw,
        sourceName: 'marketing_requests.csv',
        datasetVersion: 'scored',
        dataset,
        outputPath: cliOutPath,
      });
      assert.equal(batchSummary.casesProcessed, 500);
      assert.equal(batchSummary.outputValidation.valid, true, JSON.stringify(batchSummary.outputValidation, null, 2));
      assert.equal(batchSummary.outputValidation.rowCount, 500);
    } finally {
      await new Promise<void>((resolve) => server2.close(() => resolve()));
      await app2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
