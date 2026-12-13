import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ingestMarketingRequestsCsv, ingestMarketingRequestsCsvFile } from '../modules/ingestion/csvIngestion';
import {
  buildCampaignPerformanceCsv,
  buildDecisionHistoryCsv,
  buildOfficialOutputRowFromDecision,
  extractCanonicalScopeId,
  OFFICIAL_HACKERRANK_OUTPUT_HEADERS,
  OfficialOutputRow,
  runDeterministicOfficialCsvPipeline,
  serializeOfficialOutputCsv,
  validateOfficialOutputCsvFile,
  validateOfficialOutputCsvString,
} from '../modules/export/officialCsvExporter';
import { loadMountedHackerrankDataset } from '../modules/ingestion/hackerrankBridge';
import { formatMicroUsdCsv, reconcileBudgetExact, toMicroUsd } from '../modules/statistics/decimalMath';
import { runDecisionEngine } from '../modules/decision/engine';
import { createEmptyEvidenceStore } from '../modules/ingestion/evidenceLoader';

test('Decimal-safe micro-USD arithmetic avoids IEEE-754 floating-point drift', () => {
  const recon = reconcileBudgetExact({
    budgetUsd: 0.3,
    allocationsUsd: [0.1, 0.2],
    unallocatedUsd: 0,
    maxToleranceMicroUsd: 0n,
  });
  assert.equal(recon.reconciled, true);
  assert.equal(recon.discrepancyMicroUsd, 0n);
  assert.equal(formatMicroUsdCsv(toMicroUsd('1250.5000')), '1250.5');
  assert.equal(formatMicroUsdCsv(toMicroUsd('1000.00')), '1000');
  assert.equal(formatMicroUsdCsv(toMicroUsd('0')), '0');
});

test('Official input CSV ingestion validates real 500-row scored and 37-row sample challenge files cleanly', () => {
  const datasetDir = path.resolve(process.cwd(), 'dataset');
  const scoredReport = ingestMarketingRequestsCsvFile(path.join(datasetDir, 'marketing_requests.csv'));
  assert.equal(scoredReport.status, 'completed');
  assert.equal(scoredReport.totalRows, 500);
  assert.equal(scoredReport.validRows, 500);
  assert.equal(scoredReport.invalidRows, 0);
  assert.equal(scoredReport.duplicateRows, 0);
  assert.equal(scoredReport.columnOrderMatchesOfficial, true);

  const sampleReport = ingestMarketingRequestsCsvFile(path.join(datasetDir, 'sample_marketing_requests.csv'));
  assert.equal(sampleReport.status, 'completed');
  assert.equal(sampleReport.totalRows, 37);
  assert.equal(sampleReport.validRows, 37);
  assert.equal(sampleReport.invalidRows, 0);
  assert.equal(sampleReport.duplicateRows, 0);
});

test('Official sample_output.csv passes exact 8-column validator against sample_marketing_requests.csv', async () => {
  const dataset = await loadMountedHackerrankDataset(process.cwd());
  assert.ok(dataset);
  const sampleOutPath = path.resolve(process.cwd(), 'dataset', 'sample_output.csv');
  const report = validateOfficialOutputCsvFile(sampleOutPath, {
    expectedRequests: dataset.sampleRequests,
    dataset,
    enforceExactOrder: true,
  });
  assert.equal(report.exactHeaderMatch, true);
  assert.deepEqual(report.headers, [...OFFICIAL_HACKERRANK_OUTPUT_HEADERS]);
  assert.equal(report.rowCount, 37);
  assert.equal(report.orderMatchesInput, true);
  assert.equal(report.valid, true, JSON.stringify(report, null, 2));
});

test('CSV ingestion handles UTF-8 BOM, quotes, commas, escaped quotes, embedded newlines, duplicates, and invalid rows without silent drops', () => {
  const csvWithEdgeCases =
    '\uFEFFcase_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,outcome_value_usd,incentive_cost_usd,secondary_metric,secondary_operator,secondary_limit_pct\n' +
    'case_good_1,campaign_01,"Should we allocate ""$500,000"", including\nmulti-line notes?",2026-03-01,2026-03-10,1250.50,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_good_1,campaign_01,"Duplicate case ID row",2026-03-01,2026-03-10,500,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_zero_budget,campaign_01,"Zero budget edge case",2026-03-01,2026-03-10,0,net_value,confirmed_order,45,5,refund_rate,<=,5\n' +
    'case_bad_date,campaign_01,"Impossible Feb 30 date",2026-02-30,2026-03-10,500,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_inverted_dates,campaign_01,"as_of after deadline",2026-03-15,2026-03-10,500,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_neg_budget,campaign_01,"Negative budget",2026-03-01,2026-03-10,-100,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_bad_obj,campaign_01,"Bad objective and limit",2026-03-01,2026-03-10,500,clicks_only,confirmed_order,,,refund_rate,!=,150\n';

  const report = ingestMarketingRequestsCsv(csvWithEdgeCases, { sourceName: 'edge_cases.csv' });
  assert.equal(report.hadUtf8Bom, true);
  assert.equal(report.totalRows, 7);
  assert.equal(report.validRows, 2);
  assert.equal(report.duplicateRows, 1);
  assert.equal(report.invalidRows, 4);
  assert.equal(report.rejectedRows, 5);
  assert.equal(report.status, 'completed_with_errors');

  // Verify quoted multiline field preserved verbatim
  assert.ok(report.validRequests[0].request.question.includes('"$500,000"'));
  assert.ok(report.validRequests[0].request.question.includes('\n'));
  // Zero budget accepted cleanly
  assert.equal(report.validRequests[1].request.budgetUsd, 0);

  const codes = new Set(report.validationErrors.map((e) => e.errorCode));
  assert.ok(codes.has('DUPLICATE_CASE_ID'));
  assert.ok(codes.has('INVALID_AS_OF_DATE'));
  assert.ok(codes.has('INVERTED_DATE_RANGE'));
  assert.ok(codes.has('INVALID_BUDGET_USD'));
  assert.ok(codes.has('INVALID_OBJECTIVE'));
  assert.ok(codes.has('INVALID_SECONDARY_OPERATOR'));
  assert.ok(codes.has('INVALID_SECONDARY_LIMIT_PCT'));

  // Missing required columns fails batch cleanly
  const missingColReport = ingestMarketingRequestsCsv('case_id,campaign_id\ncase_1,campaign_01\n');
  assert.equal(missingColReport.status, 'failed');
  assert.ok(missingColReport.missingRequiredColumns.includes('budget_usd'));
});

test('Official CSV exporter neutralizes spreadsheet formula injection without corrupting numeric or JSON fields', () => {
  const maliciousRows: OfficialOutputRow[] = [
    {
      case_id: 'case_inj_1',
      allocations_json: JSON.stringify([{ ad_variant_id: 'ad_1', scope: { scope_id: 'scope_1' }, allocation_usd: 100 }]),
      unallocated_budget_usd: '400',
      decision_metrics_json: '[]',
      creative_recommendations_json: '[]',
      comparisons_json: '[]',
      evidence_refs_json: '[{"source_id":"case_inj_1","detail":"ok"}]',
      rationale: '=CMD|\' /C calc\'!A0 malicious formula rationale',
    },
    {
      case_id: 'case_inj_2',
      allocations_json: '[]',
      unallocated_budget_usd: '0',
      decision_metrics_json: '[]',
      creative_recommendations_json: '[]',
      comparisons_json: '[]',
      evidence_refs_json: '[]',
      rationale: '+SUM(A1:A10) formula attempt',
    },
  ];

  const csv = serializeOfficialOutputCsv(maliciousRows);
  const validation = validateOfficialOutputCsvString(csv);
  assert.equal(validation.valid, true, JSON.stringify(validation, null, 2));
  assert.equal(validation.formulaInjectionViolations.length, 0);
  // Numeric field remains unprefixed numeric, rationale gets leading apostrophe
  assert.ok(csv.includes("'=CMD|"));
  assert.ok(csv.includes("'+SUM(A1:A10)"));
  assert.ok(!csv.includes("',400,"));

  // Analytics CSV exports also neutralize formulas cleanly
  const histCsv = buildDecisionHistoryCsv([
    {
      auditId: 'aud_1',
      tenantId: 'mm_default',
      clientId: 'starbucks',
      decisionId: 'dec_1',
      caseId: 'case_1',
      campaignId: 'campaign_01',
      brand: '=HYPERLINK("http://evil")',
      versionNumber: 1,
      fromStatus: 'generated',
      toStatus: 'approved',
      actor: '@attacker',
      actorRole: 'approver',
      eventType: 'decision_approved',
      reasonCode: null,
      reasonText: '-2+3',
      createdAt: '2026-03-01T00:00:00Z',
    },
  ]);
  assert.ok(histCsv.includes("'=HYPERLINK"));
  assert.ok(histCsv.includes("'@attacker"));
  assert.ok(histCsv.includes("'-2+3"));

  const campCsv = buildCampaignPerformanceCsv([
    {
      campaignId: 'campaign_01',
      clientId: 'starbucks',
      brand: '+EvilBrand',
      title: 'Test',
      primaryObjective: 'cost_per_outcome',
      secondaryConstraint: 'refund_rate <= 5%',
      totalBudgetUsd: 1000,
      actualSpendUsd: 500,
      impressions: 10000,
      clicks: 200,
      confirmedOutcomes: 20,
      costPerOutcomeUsd: 25,
      requestedBudgetUsd: 1000,
      recommendedAllocatedUsd: 500,
      unallocatedBudgetUsd: 500,
      performanceStatus: 'Scale',
    },
  ]);
  assert.ok(campCsv.includes("'+EvilBrand"));
});

test('Zero-budget and impossible-constraint cases produce valid official rows with exact $0 allocation', () => {
  const csv =
    'case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,outcome_value_usd,incentive_cost_usd,secondary_metric,secondary_operator,secondary_limit_pct\n' +
    'case_zero,campaign_01,"Zero budget request",2026-03-01,2026-03-10,0,cost_per_outcome,confirmed_order,,,refund_rate,<=,5\n' +
    'case_impossible,campaign_01,"No evidence available",2026-03-01,2026-03-10,5000,cost_per_outcome,confirmed_order,,,refund_rate,<=,0\n';

  const ingested = ingestMarketingRequestsCsv(csv);
  assert.equal(ingested.validRows, 2);

  const emptyStore = createEmptyEvidenceStore();
  const rows = ingested.validRequests.map(({ request }) => {
    const decision = runDecisionEngine(request, emptyStore);
    return buildOfficialOutputRowFromDecision({ request, decision });
  });

  const outCsv = serializeOfficialOutputCsv(rows);
  const validation = validateOfficialOutputCsvString(outCsv, {
    expectedRequests: ingested.validRequests.map((r) => r.request),
    enforceExactOrder: true,
  });
  assert.equal(validation.valid, true, JSON.stringify(validation, null, 2));
  assert.equal(rows[0].unallocated_budget_usd, '0');
  assert.equal(rows[1].unallocated_budget_usd, '5000');
});

test('Large CSV ingestion, serialization, file write, reopen, and validation (2,500 rows) completes cleanly', () => {
  const header =
    'case_id,campaign_id,question,as_of,decision_deadline,budget_usd,objective,success_event,outcome_value_usd,incentive_cost_usd,secondary_metric,secondary_operator,secondary_limit_pct';
  const lines = [header];
  for (let i = 1; i <= 2500; i++) {
    lines.push(
      `case_large_${i},campaign_01,"Budget allocation case ${i}, with comma",2026-03-01,2026-03-15,${(i * 10.25).toFixed(2)},cost_per_outcome,confirmed_order,,,refund_rate,<=,5`,
    );
  }
  const bigCsv = lines.join('\n') + '\n';

  const started = Date.now();
  const ingested = ingestMarketingRequestsCsv(bigCsv, { sourceName: 'large_2500.csv' });
  assert.equal(ingested.validRows, 2500);
  assert.equal(ingested.rejectedRows, 0);

  const outRows: OfficialOutputRow[] = ingested.validRequests.map(({ request }) => ({
    case_id: request.caseId,
    allocations_json: '[]',
    unallocated_budget_usd: formatMicroUsdCsv(toMicroUsd(request.budgetUsd)),
    decision_metrics_json: '[]',
    creative_recommendations_json: '[]',
    comparisons_json: '[]',
    evidence_refs_json: JSON.stringify([{ source_id: request.caseId, detail: 'Hold pending settled evidence' }]),
    rationale: `Held $${request.budgetUsd.toFixed(2)} unallocated pending settled evidence.`,
  }));

  const serialized = serializeOfficialOutputCsv(outRows);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-csv-big-'));
  const outPath = path.join(tmpDir, 'large_output.csv');
  try {
    fs.writeFileSync(outPath, serialized, 'utf-8');
    const report = validateOfficialOutputCsvFile(outPath, {
      expectedRequests: ingested.validRequests.map((r) => r.request),
      enforceExactOrder: true,
    });
    const elapsedMs = Date.now() - started;
    assert.equal(report.valid, true, JSON.stringify(report, null, 2));
    assert.equal(report.rowCount, 2500);
    assert.equal(report.exactHeaderMatch, true);
    assert.equal(report.orderMatchesInput, true);
    assert.ok(elapsedMs < 10_000, `Expected <10s for 2,500 rows, took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Scored 500-case pipeline emits canonical scope_id, 96 analyzed A/B tests, comparison_id refs, and test budget/deadline feasibility', async () => {
  const dataset = await loadMountedHackerrankDataset(process.cwd());
  assert.ok(dataset);
  const scoredCsv = fs.readFileSync(path.resolve(process.cwd(), 'dataset', 'marketing_requests.csv'), 'utf-8');
  const summary = runDeterministicOfficialCsvPipeline({
    inputCsvContent: scoredCsv,
    sourceName: 'marketing_requests.csv',
    datasetVersion: 'scored',
    dataset,
  });

  assert.equal(summary.outputValidation.valid, true, JSON.stringify(summary.outputValidation, null, 2));
  assert.equal(summary.casesProcessed, 500);
  assert.equal(extractCanonicalScopeId('Twin Cities (scope_1379)'), 'scope_1379');

  let nonCanonicalDmCount = 0;
  let analyzedCasesCount = 0;
  let missingComparisonRefCount = 0;
  let fitsBudgetCasesCount = 0;
  let fitsDeadlineCasesCount = 0;

  const { parseCsv } = await import('../modules/ingestion/csvParser');
  const parsed = parseCsv(summary.csvContent);
  const byCase = new Map(parsed.rows.map((r) => [r.case_id, r]));

  for (const row of parsed.rows) {
    const dms = JSON.parse(row.decision_metrics_json) as Array<{ scope?: { scope_id?: string } }>;
    for (const dm of dms) {
      const sid = String(dm?.scope?.scope_id ?? '');
      if (!/^scope_\d+$/.test(sid)) nonCanonicalDmCount++;
    }
    const comps = JSON.parse(row.comparisons_json) as Array<Record<string, unknown>>;
    const refs = JSON.parse(row.evidence_refs_json) as Array<{ source_id?: string }>;
    const refIds = new Set(refs.map((r) => String(r.source_id ?? '')));

    const analyzed = comps.filter((c) => c.status === 'analyzed');
    if (analyzed.length > 0) {
      analyzedCasesCount++;
      for (const a of analyzed) {
        const compId = String(a.comparison_id ?? '');
        if (!compId || !refIds.has(compId)) missingComparisonRefCount++;
      }
    }
    if (comps.some((c) => c.status === 'proposed' && 'fits_budget' in c)) {
      fitsBudgetCasesCount++;
    }
    if (comps.some((c) => c.status === 'proposed' && 'fits_deadline' in c)) {
      fitsDeadlineCasesCount++;
    }
  }

  assert.equal(nonCanonicalDmCount, 0, 'Expected zero non-canonical scope_id values in decision_metrics_json');
  assert.equal(analyzedCasesCount, 96, `Expected all 96 scored A/B cases analyzed, got ${analyzedCasesCount}`);
  assert.equal(missingComparisonRefCount, 0, 'Expected every analyzed comparison_id to be cited in evidence_refs_json');
  assert.ok(fitsBudgetCasesCount >= 18, `Expected >= 18 fits_budget cases, got ${fitsBudgetCasesCount}`);
  assert.equal(fitsDeadlineCasesCount, 6, `Expected 6 fits_deadline cases, got ${fitsDeadlineCasesCount}`);

  // Verify pooling and pending semantics on specific edge A/B cases
  const c161Comps = JSON.parse(byCase.get('case_161')!.comparisons_json) as Array<{ finding?: string }>;
  assert.ok(c161Comps[0]?.finding?.includes('delivery_648+delivery_649'), 'Expected pooled delivery citation for case_161');
  const c58Comps = JSON.parse(byCase.get('case_58')!.comparisons_json) as Array<{ finding?: string }>;
  assert.ok(c58Comps[0]?.finding?.includes('pending'), 'Expected pending outcome citation for case_58');

  // Verify exact test pricing + schedule math on paired & deadline cases
  const checkProp = (cid: string) =>
    (JSON.parse(byCase.get(cid)!.comparisons_json) as Array<Record<string, unknown>>).find((c) => c.status === 'proposed')!;
  assert.equal(checkProp('case_50').estimated_cost_usd, 50);
  assert.equal(checkProp('case_50').fits_budget, true);
  assert.equal(checkProp('case_50').fits_deadline, true);
  assert.equal(checkProp('case_88').estimated_cost_usd, 50);
  assert.equal(checkProp('case_88').fits_budget, false);
  assert.equal(checkProp('case_88').fits_deadline, true);
  assert.equal(checkProp('case_138').estimated_cost_usd, 46);
  assert.equal(checkProp('case_138').fits_budget, true);
  assert.equal(checkProp('case_138').fits_deadline, true);
  assert.equal(checkProp('case_426').estimated_cost_usd, 46);
  assert.equal(checkProp('case_426').fits_budget, true);
  assert.equal(checkProp('case_426').fits_deadline, false);
  assert.equal(checkProp('case_433').estimated_cost_usd, 22);
  assert.equal(checkProp('case_433').fits_budget, true);
  assert.equal(checkProp('case_433').fits_deadline, true);
  assert.equal(checkProp('case_459').fits_deadline, false);
  assert.equal(checkProp('case_91').estimated_cost_usd, 48);
  assert.equal(checkProp('case_91').fits_budget, false);
  assert.equal(checkProp('case_113').estimated_cost_usd, 48);
  assert.equal(checkProp('case_113').fits_budget, true);
});
