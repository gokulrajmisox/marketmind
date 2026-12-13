import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ConcurrencyConflictError,
  DecisionVersionRecord,
  FinancialInvariantError,
  PostgresWorkspaceRepository,
  SqliteWorkspaceRepository,
} from '../modules/storage/database';
import {
  assertProductionEnvironmentSafe,
  redactEnvConfigForDiagnostics,
  validateEnvironmentConfig,
} from '../modules/storage/envConfig';

function makeTempDbPath(prefix: string): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mm-db-${prefix}-`));
  return { dir, dbPath: path.join(dir, 'workspace.db') };
}

function makeDecisionRecord(overrides: Partial<DecisionVersionRecord> = {}): DecisionVersionRecord {
  return {
    decisionId: `dec_test_${Math.random().toString(16).slice(2, 10)}`,
    tenantId: 'mm_default',
    clientId: 'starbucks',
    caseId: 'case_db_01',
    campaignId: 'campaign_01',
    versionNumber: 1,
    parentDecisionId: null,
    modelVersion: 'marketmind-v2.0',
    optimizerVersion: 'concave-marginal-v2',
    requestBudgetUsd: 1000,
    allocatedBudgetUsd: 600,
    idempotencyKey: null,
    status: 'pending_review',
    category: 'increase_budget',
    summary: 'Allocate $600 across 1 placement ($400 unallocated)',
    rationale: 'Settled evidence supports $600 allocation while keeping $400 reserve.',
    allocations: [{ adId: 'ad_001', scopeId: 'scope_001', allocationUsd: 600 }],
    unallocatedBudgetUsd: 400,
    decisionMetrics: [{ ad_variant_id: 'ad_001' }],
    creativeRecommendations: [],
    comparisons: [],
    evidenceRefs: [
      { sourceId: 'delivery_001', sourceTable: 'delivery_report', detail: 'spend=500', reportingPeriod: '<= 2026-03-01' },
    ],
    snapshotHash: 'abcdef1234567890',
    checks: [],
    createdAt: '2026-03-01T09:00:00.000Z',
    ...overrides,
  };
}

test('SQL migrations 0001-0006 and rollback exist and enforce constraints, indexes, and RLS', () => {
  const migDir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const files = fs.readdirSync(migDir).sort();
  assert.ok(files.includes('0001_canonical_schema.sql'));
  assert.ok(files.includes('0005_workspace_sync.sql'));
  assert.ok(files.includes('0006_production_hardening.sql'));
  assert.ok(files.includes('0006_rollback.sql'));

  const sql0006 = fs.readFileSync(path.join(migDir, '0006_production_hardening.sql'), 'utf-8');
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS mm_ws_evidence_snapshots/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS request_import_batches/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS ingested_marketing_requests/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS request_import_errors/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS evaluation_records/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS idempotency_records/i);
  assert.match(sql0006, /CREATE TABLE IF NOT EXISTS security_audit_logs/i);
  assert.match(sql0006, /chk_mm_ws_decisions_budget_nonneg/i);
  assert.match(sql0006, /allocated_budget_usd >= 0/i);
  assert.match(sql0006, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql0006, /WITH CHECK/i);
  assert.match(sql0006, /INSERT INTO schema_migrations/i);
});

test('Production environment validation fails fast when DATABASE_URL, JWT secret, or explicit CORS is missing', () => {
  const missingAll = validateEnvironmentConfig(process.cwd(), {
    NODE_ENV: 'production',
  });
  assert.equal(missingAll.isProduction, true);
  assert.ok(missingAll.validationErrors.length >= 3);
  assert.throws(() => assertProductionEnvironmentSafe(missingAll), /DATABASE_URL/i);

  const wildcardCors = validateEnvironmentConfig(process.cwd(), {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/marketmind',
    MARKETMIND_JWT_SECRET: 'a_very_strong_secret_key_at_least_32_chars_long',
    CORS_ALLOWED_ORIGINS: '*',
  });
  assert.throws(() => assertProductionEnvironmentSafe(wildcardCors), /Wildcard CORS/i);

  const shortSecret = validateEnvironmentConfig(process.cwd(), {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/marketmind',
    MARKETMIND_JWT_SECRET: 'short_secret',
    CORS_ALLOWED_ORIGINS: 'https://app.marketmind.example',
  });
  assert.throws(() => assertProductionEnvironmentSafe(shortSecret), /at least 32 characters/i);

  const validProd = validateEnvironmentConfig(process.cwd(), {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/marketmind',
    MARKETMIND_JWT_SECRET: 'super_secure_production_signing_key_64_bytes_minimum',
    CORS_ALLOWED_ORIGINS: 'https://app.marketmind.example',
  });
  assert.doesNotThrow(() => assertProductionEnvironmentSafe(validProd));
  assert.equal(validProd.databaseMode, 'postgres');
  assert.equal(validProd.requireAuthForReads, true);

  const redacted = redactEnvConfigForDiagnostics(validProd);
  assert.equal('databaseUrl' in redacted, false);
  assert.equal('jwtSecrets' in redacted, false);
  assert.equal(redacted.postgresConfigured, true);
});

test('SQLite repository enforces atomic transactions, rollback on failure, concurrency locks, and financial invariants', async () => {
  const { dir, dbPath } = makeTempDbPath('atomic');
  const repo = new SqliteWorkspaceRepository(dbPath);
  const scope = { tenantId: 'mm_default', clientId: null };

  try {
    await repo.init();
    const health = await repo.getHealth();
    assert.equal(health.healthy, true);
    assert.equal(health.mode, 'sqlite');
    assert.ok(health.appliedMigrations.includes('0006'));

    // 1. Simulated failure mid-transaction must roll back cleanly (zero orphan decision/audit)
    const failingRec = makeDecisionRecord({ caseId: 'case_rollback_test' });
    await assert.rejects(
      () =>
        repo.createDecisionVersionAtomic(scope, {
          decision: failingRec,
          expectedParentVersion: null,
          simulateFailureAfterDecisionInsert: true,
          audit: {
            tenantId: 'mm_default',
            clientId: 'starbucks',
            decisionId: failingRec.decisionId,
            caseId: failingRec.caseId,
            campaignId: failingRec.campaignId,
            brand: 'Starbucks',
            versionNumber: 1,
            fromStatus: 'generated',
            toStatus: 'pending_review',
            actor: 'tester',
            actorRole: 'analyst',
            eventType: 'recommendation_created',
            reasonCode: null,
            reasonText: 'rollback test',
            createdAt: failingRec.createdAt,
          },
        }),
      /Simulated transaction failure/i,
    );
    assert.equal(await repo.getLatestDecision(scope, 'case_rollback_test'), null);
    assert.equal((await repo.listAuditTrailForCase(scope, 'case_rollback_test')).length, 0);

    // 2. Financial invariant guard rejects over-budget and negative allocations
    const overBudgetRec = makeDecisionRecord({
      caseId: 'case_overbudget',
      requestBudgetUsd: 500,
      allocatedBudgetUsd: 700,
      unallocatedBudgetUsd: 0,
      allocations: [{ adId: 'ad_001', scopeId: 'scope_001', allocationUsd: 700 }],
    });
    await assert.rejects(
      () =>
        repo.createDecisionVersionAtomic(scope, {
          decision: overBudgetRec,
          audit: {
            tenantId: 'mm_default',
            clientId: 'starbucks',
            decisionId: overBudgetRec.decisionId,
            caseId: overBudgetRec.caseId,
            campaignId: overBudgetRec.campaignId,
            brand: 'Starbucks',
            versionNumber: 1,
            fromStatus: 'generated',
            toStatus: 'pending_review',
            actor: 'tester',
            actorRole: 'analyst',
            eventType: 'recommendation_created',
            reasonCode: null,
            reasonText: 'invalid',
            createdAt: overBudgetRec.createdAt,
          },
        }),
      FinancialInvariantError,
    );

    // 3. Valid v1 insert + concurrent stale version conflict detection
    const v1 = makeDecisionRecord({ caseId: 'case_conc_01', versionNumber: 1 });
    await repo.createDecisionVersionAtomic(scope, {
      decision: v1,
      expectedParentVersion: null,
      audit: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v1.decisionId,
        caseId: v1.caseId,
        campaignId: v1.campaignId,
        brand: 'Starbucks',
        versionNumber: 1,
        fromStatus: 'generated',
        toStatus: 'pending_review',
        actor: 'planner',
        actorRole: 'system',
        eventType: 'recommendation_created',
        reasonCode: null,
        reasonText: 'v1',
        createdAt: v1.createdAt,
      },
      evidenceSnapshot: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v1.decisionId,
        caseId: v1.caseId,
        snapshotSha256: 'sha256_v1',
        sourceObservationIds: ['delivery_001'],
        reportingPeriods: ['<= 2026-03-01'],
        evidencePayload: v1.evidenceRefs,
        statisticalAssumptions: ['cutoff <= as_of'],
        uncertaintySummary: { checksPassed: 1 },
      },
    });

    // Stale expectedParentVersion = 99 must fail with ConcurrencyConflictError
    const v2Stale = makeDecisionRecord({
      caseId: 'case_conc_01',
      versionNumber: 2,
      parentDecisionId: v1.decisionId,
      status: 'approved',
    });
    await assert.rejects(
      () =>
        repo.createDecisionVersionAtomic(scope, {
          decision: v2Stale,
          expectedParentVersion: 99,
          audit: {
            tenantId: 'mm_default',
            clientId: 'starbucks',
            decisionId: v2Stale.decisionId,
            caseId: v2Stale.caseId,
            campaignId: v2Stale.campaignId,
            brand: 'Starbucks',
            versionNumber: 2,
            fromStatus: 'pending_review',
            toStatus: 'approved',
            actor: 'approver_1',
            actorRole: 'approver',
            eventType: 'decision_approved',
            reasonCode: null,
            reasonText: null,
            createdAt: '2026-03-02T10:00:00.000Z',
          },
        }),
      ConcurrencyConflictError,
    );

    // Correct expectedParentVersion = 1 succeeds
    const v2 = makeDecisionRecord({
      caseId: 'case_conc_01',
      versionNumber: 2,
      parentDecisionId: v1.decisionId,
      status: 'approved',
      createdAt: '2026-03-02T10:00:00.000Z',
    });
    await repo.createDecisionVersionAtomic(scope, {
      decision: v2,
      expectedParentVersion: 1,
      audit: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v2.decisionId,
        caseId: v2.caseId,
        campaignId: v2.campaignId,
        brand: 'Starbucks',
        versionNumber: 2,
        fromStatus: 'pending_review',
        toStatus: 'approved',
        actor: 'approver_1',
        actorRole: 'approver',
        eventType: 'decision_approved',
        reasonCode: 'verified',
        reasonText: 'Evidence confirmed',
        createdAt: v2.createdAt,
      },
    });

    // Duplicate (case_id, version_number=2) rejected
    await assert.rejects(() =>
      repo.createDecisionVersionAtomic(scope, {
        decision: { ...v2, decisionId: 'dec_dup_v2' },
        audit: {
          tenantId: 'mm_default',
          clientId: 'starbucks',
          decisionId: 'dec_dup_v2',
          caseId: v2.caseId,
          campaignId: v2.campaignId,
          brand: 'Starbucks',
          versionNumber: 2,
          fromStatus: 'pending_review',
          toStatus: 'approved',
          actor: 'approver_2',
          actorRole: 'approver',
          eventType: 'decision_approved',
          reasonCode: null,
          reasonText: null,
          createdAt: v2.createdAt,
        },
      }),
    );

    // 4. Referential integrity: FK violation on orphan outcome/audit is rejected by SQLite engine
    const sqliteMod = await import('node:sqlite');
    const rawDb = new sqliteMod.DatabaseSync(dbPath);
    rawDb.exec('PRAGMA foreign_keys = ON;');
    assert.throws(() => {
      rawDb
        .prepare(
          `INSERT INTO mm_ws_outcomes (
            outcome_id, tenant_id, client_id, campaign_id, decision_id, case_id,
            observed_spend_usd, qualifying_outcomes, window_start, window_end, recorded_by, recorded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'out_orphan',
          'mm_default',
          'starbucks',
          'campaign_01',
          'nonexistent_decision_id',
          'case_conc_01',
          100,
          10,
          '2026-03-01',
          '2026-03-07',
          'tester',
          '2026-03-08T00:00:00Z',
        );
    }, /FOREIGN KEY constraint failed/i);
    rawDb.close();
  } finally {
    await repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Persistence survives full database close and application restart across all workspace tables', async () => {
  const { dir, dbPath } = makeTempDbPath('restart');
  const scope = { tenantId: 'mm_default', clientId: null };

  try {
    // Session 1: write decision, outcome, scenario, import batch, evaluation, idempotency, security audit
    const repo1 = new SqliteWorkspaceRepository(dbPath);
    await repo1.init();

    const v1 = makeDecisionRecord({ caseId: 'case_persist_01', versionNumber: 1, status: 'implemented' });
    await repo1.createDecisionVersionAtomic(scope, {
      decision: v1,
      audit: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v1.decisionId,
        caseId: v1.caseId,
        campaignId: v1.campaignId,
        brand: 'Starbucks',
        versionNumber: 1,
        fromStatus: 'approved',
        toStatus: 'implemented',
        actor: 'ops_user',
        actorRole: 'approver',
        eventType: 'budget_change_confirmed',
        reasonCode: 'budget_confirmed',
        reasonText: 'Confirmed allocation',
        createdAt: v1.createdAt,
      },
      evidenceSnapshot: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v1.decisionId,
        caseId: v1.caseId,
        snapshotSha256: 'sha256_persist_snap',
        sourceObservationIds: ['obs_1', 'obs_2'],
        reportingPeriods: ['2026-02-01..2026-03-01'],
        evidencePayload: [{ sourceId: 'obs_1' }],
        statisticalAssumptions: ['strict_cutoff'],
        uncertaintySummary: { passed: true },
      },
    });

    const v2 = makeDecisionRecord({
      caseId: 'case_persist_01',
      versionNumber: 2,
      parentDecisionId: v1.decisionId,
      status: 'outcome_recorded',
      createdAt: '2026-03-10T12:00:00.000Z',
    });
    const outRes = await repo1.recordOutcomeAtomic(scope, {
      decision: v2,
      expectedParentVersion: 1,
      audit: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        decisionId: v2.decisionId,
        caseId: v2.caseId,
        campaignId: v2.campaignId,
        brand: 'Starbucks',
        versionNumber: 2,
        fromStatus: 'implemented',
        toStatus: 'outcome_recorded',
        actor: 'analyst_1',
        actorRole: 'analyst',
        eventType: 'outcome_recorded',
        reasonCode: 'actual_outcome',
        reasonText: 'Recorded real spend',
        createdAt: v2.createdAt,
      },
      outcome: {
        tenantId: 'mm_default',
        clientId: 'starbucks',
        campaignId: v2.campaignId,
        decisionId: v2.decisionId,
        caseId: v2.caseId,
        observedSpendUsd: 590,
        qualifyingOutcomes: 48,
        observedPrimaryValue: 12.29,
        observedSecondaryPct: 4.1,
        metSecondaryLimit: true,
        windowStart: '2026-03-01',
        windowEnd: '2026-03-10',
        notes: 'Verified post-settlement',
        recordedBy: 'analyst_1',
        recordedAt: v2.createdAt,
      },
    });

    await repo1.saveScenario(scope, {
      scenarioId: 'scn_restart_01',
      tenantId: 'mm_default',
      clientId: 'starbucks',
      campaignId: 'campaign_01',
      caseId: 'case_persist_01',
      name: 'Conservative Holdout',
      scenarioKind: 'hypothetical',
      allocations: [{ adId: 'ad_001', scopeId: 'scope_001', allocationUsd: 400 }],
      unallocatedBudgetUsd: 600,
      notes: 'Stress test',
      createdBy: 'analyst_1',
      createdAt: '2026-03-05T00:00:00.000Z',
    });

    await repo1.saveImportBatchAtomic(scope, {
      batchId: 'imp_restart_01',
      tenantId: 'mm_default',
      sourceName: 'sample.csv',
      datasetVersion: 'v1',
      contentSha256: 'abc123',
      importedBy: 'analyst_1',
      totalRows: 2,
      validRows: 1,
      invalidRows: 1,
      duplicateRows: 0,
      rejectedRows: 1,
      processingDurationMs: 12,
      status: 'completed_with_errors',
      createdAt: '2026-03-05T00:00:00.000Z',
      validRequests: [
        {
          requestPk: 'req_r1',
          caseId: 'case_persist_01',
          clientId: 'starbucks',
          campaignId: 'campaign_01',
          budgetUsd: 1000,
          primaryObjective: 'cost_per_outcome',
          secondaryConstraint: 'refund_rate <= 5%',
          asOfDate: '2026-03-01',
          decisionDeadline: '2026-03-10',
          originalRequest: { case_id: 'case_persist_01' },
        },
      ],
      errors: [
        {
          errorId: 'err_r1',
          rowNumber: 3,
          caseId: 'case_bad',
          errorCode: 'INVALID_BUDGET_USD',
          errorMessage: 'Negative budget',
          rawRow: { case_id: 'case_bad', budget_usd: '-50' },
        },
      ],
    });

    await repo1.saveEvaluationRecord(scope, {
      evaluationId: 'eval_restart_01',
      tenantId: 'mm_default',
      datasetVersion: 'scored',
      modelVersion: 'marketmind-v2.0',
      optimizerVersion: 'concave-marginal-v2',
      scope: 'scored',
      totalCases: 500,
      passedCases: 500,
      failedCases: 0,
      metrics: { passRatePct: 100 },
      validationResults: [],
      executedBy: 'analyst_1',
      executedAt: '2026-03-05T01:00:00.000Z',
    });

    await repo1.recordSecurityAuditLog({
      tenantId: 'mm_default',
      clientId: 'starbucks',
      actorId: 'analyst_1',
      actorRole: 'analyst',
      action: 'outcome_recorded',
      resourceType: 'outcome',
      resourceId: outRes.outcomeId,
      httpMethod: 'POST',
      route: '/api/v1/decisions/case_persist_01/outcome',
      statusCode: 200,
      ipHash: 'hash123',
      idempotencyKey: 'idem_1',
    });

    await repo1.close();

    // Session 2: fresh repository instance (simulates process restart / redeployment)
    const repo2 = new SqliteWorkspaceRepository(dbPath);
    await repo2.init();
    try {
      const latest = await repo2.getLatestDecision(scope, 'case_persist_01');
      assert.ok(latest);
      assert.equal(latest.versionNumber, 2);
      assert.equal(latest.status, 'outcome_recorded');

      const versions = await repo2.listDecisionVersions(scope, 'case_persist_01');
      assert.equal(versions.length, 2);

      const snapshot = await repo2.getEvidenceSnapshot(scope, v1.decisionId);
      assert.ok(snapshot);
      assert.equal(snapshot.snapshotSha256, 'sha256_persist_snap');

      const outcomes = await repo2.listOutcomesForCase(scope, 'case_persist_01');
      assert.equal(outcomes.length, 1);
      assert.equal(outcomes[0].observedSpendUsd, 590);
      assert.equal(outcomes[0].qualifyingOutcomes, 48);

      const scenarios = await repo2.listScenariosForCase(scope, 'case_persist_01');
      assert.equal(scenarios.length, 1);
      assert.equal(scenarios[0].name, 'Conservative Holdout');

      const batches = await repo2.listImportBatches(scope, 10);
      assert.equal(batches.length, 1);
      const batchErrors = await repo2.getImportBatchErrors(scope, 'imp_restart_01');
      assert.equal(batchErrors.length, 1);

      const evals = await repo2.listEvaluationRecords(scope, 10);
      assert.equal(evals.length, 1);
      assert.equal(evals[0].passedCases, 500);

      const secLogs = await repo2.listSecurityAuditLogs('mm_default', 10);
      assert.equal(secLogs.length, 1);
      assert.equal(secLogs[0].action, 'outcome_recorded');
    } finally {
      await repo2.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PostgresWorkspaceRepository enforces DATABASE_URL and graceful health degradation when unreachable', async () => {
  const cfgNoUrl = validateEnvironmentConfig(process.cwd(), { NODE_ENV: 'test' });
  assert.throws(() => new PostgresWorkspaceRepository(cfgNoUrl, process.cwd()), /requires a valid DATABASE_URL/i);

  // Unreachable local port fails gracefully in getHealth() with connected: false (never throws unhandled)
  const cfgUnreachable = validateEnvironmentConfig(process.cwd(), {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://mm_test:test_pw@127.0.0.1:1/marketmind_test',
    DB_CONNECTION_TIMEOUT_MS: '1000',
    DB_SSL_MODE: 'disable',
  });
  const pgRepo = new PostgresWorkspaceRepository(cfgUnreachable, process.cwd());
  try {
    const health = await pgRepo.getHealth();
    assert.equal(health.mode, 'postgres');
    assert.equal(health.healthy, false);
    assert.equal(health.connected, false);
    assert.ok(health.error && health.error.length > 0);
  } finally {
    await pgRepo.close();
  }
});
