import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EvidenceStore,
  MarketingRequest,
  PerformanceRecord,
} from '../modules/domain/types';
import { betaCdf, betaQuantile, gammaCdfStandard, gammaQuantile } from '../modules/statistics/mathUtils';
import { wilsonScoreInterval } from '../modules/statistics/metrics';
import {
  compareOperator,
  evaluateUnresolvedAuditCohort,
  resolveActiveSharedCaps,
} from '../modules/constraints/constraintEngine';
import { evaluateFixedBookingCombinations } from '../modules/optimizer/budgetOptimizer';
import { runDecisionEngine } from '../modules/decision/engine';
import { verifyDecisionIndependently } from '../modules/decision/verifier';
import { loadRequestsFromCsvFile, validateAndParseRequest } from '../modules/ingestion/requestParser';
import { loadEvidenceStore, resolveSafeWorkspacePath } from '../modules/ingestion/evidenceLoader';

function makeBaseRequest(overrides: Partial<MarketingRequest> = {}): MarketingRequest {
  return {
    caseId: 'unit_01',
    clientId: 'TestClient',
    campaignId: 'campaign_01',
    question: 'Test allocation decision.',
    asOf: '2026-06-15',
    decisionDeadline: '2026-06-18',
    budgetUsd: 120,
    objective: 'cost_per_outcome',
    successEvent: 'confirmed_order',
    outcomeValueUsd: null,
    incentiveCostUsd: null,
    secondaryMetric: 'return_rate',
    secondaryOperator: '<=',
    secondaryLimitPct: 10,
    inlineFacts: {
      mentionedAdIds: [],
      mentionedDeliveryIds: [],
      datedSharedCaps: [],
      signedContributions: [],
      fixedBookingOptions: [],
      fullBudgetAlternatives: false,
      completeBlockOnly: false,
      requiresZeroSecondaryMisroutes: false,
      requiresSqliteScopeCheck: false,
      requestFamily: 'unit_test',
    },
    ...overrides,
  };
}

function makePerf(overrides: Partial<PerformanceRecord> = {}): PerformanceRecord {
  return {
    recordId: 'perf_1',
    sourceDataset: 'unit_fixture',
    clientId: 'TestClient',
    campaignId: 'campaign_01',
    adId: 'ad_01',
    creativeId: 'cr_01',
    creativeVersion: 'v1',
    market: 'New York',
    audience: 'broad',
    objective: 'cost_per_outcome',
    successEvent: 'confirmed_order',
    attributionMethod: 'last_click',
    attributionWindowDays: 7,
    reportingStart: '2026-06-01',
    reportingEnd: '2026-06-14',
    settledAt: '2026-06-14',
    status: 'settled',
    currency: 'USD',
    spendOriginal: 100,
    confirmedOutcomes: 20,
    secondaryMetricName: 'return_rate',
    secondaryNumerator: 2,
    secondaryDenominator: 100,
    ...overrides,
  };
}

test('Beta and Gamma CDF/quantile special functions invert accurately', () => {
  const qBeta = betaQuantile(0.95, 5, 45);
  assert.ok(Math.abs(betaCdf(qBeta, 5, 45) - 0.95) < 1e-4);

  const qGamma = gammaQuantile(0.95, 20, 100);
  assert.ok(Math.abs(gammaCdfStandard(qGamma * 100, 20) - 0.95) < 1e-4);

  const wilson = wilsonScoreInterval(10, 100, 0.95);
  assert.ok(wilson !== null);
  assert.ok(wilson.low > 0.05 && wilson.high < 0.18);
});

test('All 5 secondary constraint operators evaluate accurately', () => {
  assert.equal(compareOperator(10, '<=', 10), true);
  assert.equal(compareOperator(10.01, '<=', 10), false);
  assert.equal(compareOperator(9.99, '<', 10), true);
  assert.equal(compareOperator(10, '<', 10), false);
  assert.equal(compareOperator(85, '>=', 85), true);
  assert.equal(compareOperator(84.9, '>=', 85), false);
  assert.equal(compareOperator(85.1, '>', 85), true);
  assert.equal(compareOperator(85, '=', 85), true);
});

test('Unresolved audit cohort bounds distinguish case_642 (pass) vs case_643 (fail)', () => {
  const requests = loadRequestsFromCsvFile('public/assets/aistudio/marketing_requests_d45e308c.csv');
  const c642 = requests.find((r) => r.caseId === 'case_642')!;
  const c643 = requests.find((r) => r.caseId === 'case_643')!;

  assert.ok(c642.inlineFacts.unresolvedAuditCohort);
  assert.ok(c643.inlineFacts.unresolvedAuditCohort);

  const a642 = evaluateUnresolvedAuditCohort(c642.inlineFacts.unresolvedAuditCohort!, c642.secondaryOperator, c642.secondaryLimitPct);
  const a643 = evaluateUnresolvedAuditCohort(c643.inlineFacts.unresolvedAuditCohort!, c643.secondaryOperator, c643.secondaryLimitPct);

  assert.equal(a642.bestCaseRatePct, 0);
  assert.equal(a642.worstCaseRatePct, 2);
  assert.equal(a642.passesWorstCaseGate, true);
  assert.equal(a642.maxAdditionalBadEventsTolerated, 2);

  assert.equal(a643.bestCaseRatePct, 1);
  assert.equal(a643.worstCaseRatePct, 3);
  assert.equal(a643.passesWorstCaseGate, false);
  assert.equal(a643.maxAdditionalBadEventsTolerated, 1);
});

test('Fixed-bundle combinatorial optimizer distinguishes case_293 (account cap) vs case_442 (per-market 12% cap)', () => {
  const requests = loadRequestsFromCsvFile('public/assets/aistudio/marketing_requests_d45e308c.csv');
  const c293 = requests.find((r) => r.caseId === 'case_293')!;
  const c442 = requests.find((r) => r.caseId === 'case_442')!;

  const res293 = evaluateFixedBookingCombinations(c293.inlineFacts.fixedBookingOptions, c293);
  const res442 = evaluateFixedBookingCombinations(c442.inlineFacts.fixedBookingOptions, c442);

  // case_293: Seattle standalone (12 orders, 3/20) + Boston standalone (8 orders, 1/20) = 20 orders, 4/40 = 10% <= 10%
  assert.deepEqual(res293.bestFeasibleCombinationIds, ['seattle_video', 'boston_text']);
  // case_442: Seattle standalone violates per-market 12% cap (3/20 = 15% > 12%), so two_market_bundle (17 orders, $100) wins!
  assert.deepEqual(res442.bestFeasibleCombinationIds, ['two_market_bundle']);
});

test('Effective-date shared cap resolver strictly ignores future caps after as_of', () => {
  const caps = [
    { adIds: ['ad_135', 'ad_136'], effectiveDate: '2026-09-29', capUsd: 133 },
    { adIds: ['ad_135', 'ad_136'], effectiveDate: '2026-10-05', capUsd: 110 },
    { adIds: ['ad_135', 'ad_136'], effectiveDate: '2026-10-12', capUsd: 90 },
  ];
  const asOfOct6 = resolveActiveSharedCaps(caps, '2026-10-06');
  assert.equal(asOfOct6.length, 1);
  assert.equal(asOfOct6[0].capUsd, 110);
  assert.equal(asOfOct6[0].effectiveDate, '2026-10-05');
});

test('Temporal anti-leakage blocks records ending or settling after as_of', () => {
  const req = makeBaseRequest({ asOf: '2026-06-15', decisionDeadline: '2026-06-18' });
  const store: EvidenceStore = {
    sourceName: 'temporal_test',
    briefs: [
      {
        recordId: 'b1',
        clientId: 'TestClient',
        campaignId: 'campaign_01',
        objective: 'cost_per_outcome',
        successEvent: 'confirmed_order',
        approvedMarkets: ['New York'],
        publishedAt: '2026-06-01',
        effectiveDate: '2026-06-01',
      },
    ],
    creatives: [],
    performance: [
      makePerf({ recordId: 'future_rec', reportingEnd: '2026-06-16', settledAt: '2026-06-16', confirmedOutcomes: 90 }),
    ],
  };

  const decision = runDecisionEngine(req, store);
  assert.equal(decision.action, 'abstain');
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.unallocatedUsd, 120);
  assert.ok(decision.abstention.reasons.some((r) => r.includes('Blocked 1 future record')));
});

test('Complete-block net_value optimizer floors whole outcomes and requires positive net value', () => {
  const req = makeBaseRequest({
    objective: 'net_value',
    budgetUsd: 135,
    outcomeValueUsd: 12,
    incentiveCostUsd: 0.55,
    inlineFacts: {
      ...makeBaseRequest().inlineFacts,
      fullBudgetAlternatives: true,
    },
  });

  const store: EvidenceStore = {
    sourceName: 'block_net_val',
    briefs: [
      {
        recordId: 'b1',
        clientId: 'TestClient',
        campaignId: 'campaign_01',
        objective: 'net_value',
        successEvent: 'confirmed_order',
        approvedMarkets: ['LA'],
        publishedAt: '2026-06-01',
        effectiveDate: '2026-06-01',
      },
    ],
    creatives: [],
    performance: [
      // ad_01: 15 outcomes / $100 -> floor(135 * 15 / 100) = 20 outcomes * (12 - 0.55) - 135 = 229 - 135 = $94
      makePerf({
        recordId: 'p1',
        adId: 'ad_01',
        creativeId: 'cr_01',
        market: 'LA',
        objective: 'net_value',
        spendOriginal: 100,
        confirmedOutcomes: 15,
        quotedBlockBudgetUsd: 135,
        secondaryNumerator: 2,
        secondaryDenominator: 100,
      }),
      // ad_02: 10 outcomes / $100 -> floor(135 * 10 / 100) = 13 outcomes * 11.45 - 135 = 148.85 - 135 = $13.85
      makePerf({
        recordId: 'p2',
        adId: 'ad_02',
        creativeId: 'cr_02',
        market: 'LA',
        objective: 'net_value',
        spendOriginal: 100,
        confirmedOutcomes: 10,
        quotedBlockBudgetUsd: 135,
        secondaryNumerator: 2,
        secondaryDenominator: 100,
      }),
    ],
  };

  const decision = runDecisionEngine(req, store);
  assert.equal(decision.action, 'allocate');
  assert.equal(decision.allocations.length, 1);
  assert.equal(decision.allocations[0].adId, 'ad_01');
  assert.equal(decision.allocations[0].estimatedOutcomes, 20);
  assert.equal(decision.allocations[0].estimatedNetValueUsd, 94);
  assert.equal(decision.independentValidation.passed, true);
});

test('Independent verifier catches budget overspending and unsupported options', () => {
  const req = makeBaseRequest({ budgetUsd: 100 });
  const report = verifyDecisionIndependently({
    request: req,
    allocations: [
      {
        optionId: 'ghost_ad__NYC',
        adId: 'ghost_ad',
        creativeId: 'cr_ghost',
        market: 'NYC',
        allocatedUsd: 150,
        objectiveContribution: 10,
        estimatedOutcomes: 15,
        estimatedNetValueUsd: null,
        uncertaintyRange: { low: 10, high: 20, unit: 'confirmed_order' },
        constraintStatus: 'compliant',
        evidenceReferences: [],
        epistemicStatus: 'predicted',
        rationale: 'tampered',
      },
    ],
    unallocatedUsd: 0,
    evaluations: [],
    normalizedRecords: [],
  });

  assert.equal(report.passed, false);
  assert.ok(report.budgetViolations.length > 0);
  assert.ok(report.unsupportedOptionViolations.length > 0);
});

test('SQLite evidence loader reads real SQLite database via node:sqlite and powers decision', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketmind-sqlite-'));
  const dbPath = path.join(tmpDir, 'evidence.sqlite');
  const sqliteMod = await import('node:sqlite');
  const db = new sqliteMod.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE briefs (recordId TEXT, clientId TEXT, campaignId TEXT, objective TEXT, successEvent TEXT, approvedMarkets TEXT, publishedAt TEXT, effectiveDate TEXT);
    CREATE TABLE performance (
      recordId TEXT, sourceDataset TEXT, clientId TEXT, campaignId TEXT, adId TEXT, creativeId TEXT,
      market TEXT, audience TEXT, objective TEXT, successEvent TEXT, attributionMethod TEXT,
      attributionWindowDays INTEGER, reportingStart TEXT, reportingEnd TEXT, settledAt TEXT,
      status TEXT, currency TEXT, spendOriginal REAL, confirmedOutcomes INTEGER,
      secondaryMetricName TEXT, secondaryNumerator INTEGER, secondaryDenominator INTEGER
    );
  `);
  db.prepare(`INSERT INTO performance VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'sql_p1', 'sqlite_db', 'TestClient', 'campaign_01', 'ad_10', 'cr_10',
    'New York', 'broad', 'cost_per_outcome', 'confirmed_order', 'last_click',
    7, '2026-06-01', '2026-06-14', '2026-06-14',
    'settled', 'USD', 100, 25,
    'return_rate', 2, 100,
  );
  db.close();

  const store = await loadEvidenceStore(dbPath);
  assert.equal(store.performance.length, 1);
  const decision = runDecisionEngine(makeBaseRequest({ budgetUsd: 120 }), store);
  assert.equal(decision.action, 'allocate');
  assert.equal(decision.totalAllocatedUsd, 120);
  assert.equal(decision.allocations[0].adId, 'ad_10');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Path traversal guard blocks escaping allowed workspace directory', () => {
  assert.throws(() => {
    resolveSafeWorkspacePath('/app/applet', '../../etc/passwd');
  }, /Security error/);
});

test('Request validation rejects inverted dates and invalid operators', () => {
  assert.throws(() => {
    validateAndParseRequest({
      case_id: 'bad_1',
      campaign_id: 'campaign_01',
      question: 'test',
      as_of: '2026-06-20',
      decision_deadline: '2026-06-15',
      budget_usd: '100',
      objective: 'cost_per_outcome',
      success_event: 'order',
      outcome_value_usd: '',
      incentive_cost_usd: '',
      secondary_metric: 'return_rate',
      secondary_operator: '<=',
      secondary_limit_pct: '10',
    });
  }, /after decision_deadline/);
});
