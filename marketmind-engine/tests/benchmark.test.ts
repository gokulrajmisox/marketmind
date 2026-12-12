import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRequestsFromCsvFile, generateDataInventoryReport } from '../modules/ingestion/requestParser';
import { createEmptyEvidenceStore } from '../modules/ingestion/evidenceLoader';
import { runDecisionEngine } from '../modules/decision/engine';
import { evaluateBenchmarkDecisions } from '../modules/evaluation/evaluator';
import { decisionsToCsvString, validateExportedCsvString } from '../modules/export/csvExporter';

const CSV_PATH = 'public/assets/aistudio/marketing_requests_d45e308c.csv';

test('Phase 1 Data Inventory validates all 500 challenge requests', () => {
  const inv = generateDataInventoryReport(CSV_PATH, createEmptyEvidenceStore());
  assert.equal(inv.totalRows, 500);
  assert.equal(inv.uniqueCaseIds, 500);
  assert.equal(inv.duplicateCaseIds.length, 0);
  assert.equal(inv.uniqueCampaignIds.length, 30);
  assert.equal(inv.invalidDateOrderCases.length, 0);
  assert.equal(inv.externalEvidenceMounted, false);
});

test('Complete 500-case benchmark runs deterministically, passes all 5 evaluation categories, and validates CSV round-trip', () => {
  const requests = loadRequestsFromCsvFile(CSV_PATH);
  assert.equal(requests.length, 500);

  const emptyStore = createEmptyEvidenceStore();
  const run1 = requests.map((r) => runDecisionEngine(r, emptyStore));
  const run2 = requests.map((r) => runDecisionEngine(r, emptyStore));

  // Reproducibility check across all 500 cases
  for (let i = 0; i < requests.length; i++) {
    assert.equal(run1[i].reproducibility.decisionHash, run2[i].reproducibility.decisionHash);
    assert.equal(run1[i].totalAllocatedUsd, run2[i].totalAllocatedUsd);
    assert.equal(run1[i].unallocatedUsd, run2[i].unallocatedUsd);
  }

  // Independent 5-category evaluation
  const evaluation = evaluateBenchmarkDecisions(requests, run1);
  assert.equal(evaluation.totalCasesEvaluated, 500);
  assert.equal(evaluation.categories.retrievalQuality.passed, true);
  assert.equal(evaluation.categories.statisticalCorrectness.passed, true);
  assert.equal(evaluation.categories.constraintCompliance.passed, true);
  assert.equal(evaluation.categories.decisionQuality.passed, true);
  assert.equal(evaluation.categories.outputCorrectness.passed, true);
  assert.equal(evaluation.allCategoriesPassed, true);

  // Explicit verification of inline quantitative analysis on case_293, case_442, case_642, case_643
  const d293 = run1.find((d) => d.caseId === 'case_293')!;
  const d442 = run1.find((d) => d.caseId === 'case_442')!;
  const d642 = run1.find((d) => d.caseId === 'case_642')!;
  const d643 = run1.find((d) => d.caseId === 'case_643')!;

  assert.deepEqual(d293.inlineBundleAnalysis?.bestFeasibleCombinationIds, ['seattle_video', 'boston_text']);
  assert.equal(d293.inlineBundleAnalysis?.blockedByMissingExternalScope, true);
  assert.deepEqual(d442.inlineBundleAnalysis?.bestFeasibleCombinationIds, ['two_market_bundle']);
  assert.equal(d642.inlineAuditAnalysis?.passesWorstCaseGate, true);
  assert.equal(d643.inlineAuditAnalysis?.passesWorstCaseGate, false);
  assert.equal(d643.abstention.evidenceState, 'evidence_against');

  // Round-trip CSV validation
  const csvStr = decisionsToCsvString(run1);
  const csvCheck = validateExportedCsvString(csvStr, requests);
  assert.equal(csvCheck.valid, true);
  assert.equal(csvCheck.rowCount, 500);
  assert.equal(csvCheck.duplicateCaseIds.length, 0);
  assert.equal(csvCheck.missingCaseIds.length, 0);
  assert.equal(csvCheck.budgetReconciliationErrors.length, 0);
});
