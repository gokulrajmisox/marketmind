import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BENCHMARK_MODEL_SPECS,
  runFullBenchmarkLab,
  serializeBenchmarkSummaryCsv,
  validateBenchmarkReport,
} from '../modules/evaluation/benchmarkLab';
import {
  generateBenchmarkCharts,
  renderBenchmarkReportMarkdown,
} from '../modules/evaluation/benchmarkCharts';

test('Scientific Benchmark Lab runs reproducibly across all 5 fair models and 3 tracks', async () => {
  const report = await runFullBenchmarkLab({
    workspaceRoot: process.cwd(),
    seed: 20260401,
    bootstrapSamples: 250,
  });

  // Validate manifest and anti-leakage guarantees
  assert.equal(report.datasetManifest.scoredRequestsCount, 500);
  assert.equal(report.datasetManifest.workedReferenceRequestsCount, 37);
  assert.equal(report.leakageVerification.zeroFutureDataLeakage, true);
  assert.equal(report.leakageVerification.zeroEvaluationOutcomeFeatureLeakage, true);
  assert.equal(report.leakageVerification.zeroWorkedPlanLookupDuringInference, true);
  assert.equal(report.leakageVerification.zeroTestSetTuning, true);

  // All 5 models present in every track
  assert.equal(BENCHMARK_MODEL_SPECS.length, 5);
  assert.equal(report.tracks.realScoredAll500.models.length, 5);
  assert.equal(report.tracks.realScoredTestHoldout100.models.length, 5);
  assert.equal(report.tracks.realScoredCampaignHoldout.models.length, 5);
  assert.equal(report.tracks.realWorkedReferenceBlind37.models.length, 5);
  assert.equal(report.tracks.syntheticGroundTruth12.models.length, 5);

  // Validate official 8-column CSV export integrity
  assert.equal(report.csvExportVerification.valid, true);
  assert.equal(report.csvExportVerification.scoredRowsExported, 500);
  assert.equal(report.csvExportVerification.schemaErrorCount, 0);
  assert.equal(report.csvExportVerification.budgetReconciliationErrorCount, 0);
  assert.equal(report.csvExportVerification.constraintViolationCount, 0);

  // Observational unavailable metrics must remain explicitly unavailable (no fabricated lift/Brier)
  for (const m of report.tracks.realScoredAll500.models) {
    assert.equal(m.decisionQuality.realizedCausalLift, 'unavailable');
    assert.equal(m.statisticalQuality.brierScore, 'unavailable');
    assert.equal(m.statisticalQuality.logLoss, 'unavailable');
  }

  // Model E zero hard constraint violations and zero unsupported allocations (tracks <90% uncertainty rate transparently)
  const modelE500 = report.tracks.realScoredAll500.models.find((m) => m.modelId === 'E_marketmind_engine');
  assert.ok(modelE500);
  assert.equal(modelE500.constraintCorrectness.hardSecondaryViolationRatePct, 0);
  assert.equal(modelE500.constraintCorrectness.budgetOverspendRatePct, 0);
  assert.ok(modelE500.constraintCorrectness.bayesianRiskBelow90RatePct >= 0 && modelE500.constraintCorrectness.bayesianRiskBelow90RatePct <= 50);
  assert.equal(modelE500.evidenceQuality.unsupportedAllocationRatePct, 0);

  // Synthetic Track 3 strict safety & calibration
  const modelESyn = report.tracks.syntheticGroundTruth12.models.find((m) => m.modelId === 'E_marketmind_engine');
  assert.ok(modelESyn);
  assert.equal(modelESyn.hardTrueConstraintViolationRatePct, 0);
  assert.equal(modelESyn.correctAbstentionRatePct, 100);
  assert.ok(modelESyn.secondaryBrierScore !== null && modelESyn.secondaryBrierScore >= 0);

  // Paired statistical significance tests include Holm-Bonferroni adjusted p-values
  assert.ok(report.tracks.realScoredAll500.pairedTestsModelEVsBaselines.length >= 4);
  for (const p of report.tracks.realScoredAll500.pairedTestsModelEVsBaselines) {
    assert.ok(p.pValueHolmAdjusted >= p.pValueRaw - 1e-9);
    assert.ok(p.pValueHolmAdjusted <= 1);
    assert.ok(p.ci95Low <= p.ci95High);
  }

  // Built-in validator passes
  const validation = validateBenchmarkReport(report);
  assert.equal(validation.valid, true, `Benchmark validation failed: ${validation.errors.join('; ')}`);

  // CSV summary, Markdown report, and 6 SVG charts generate cleanly
  const csv = serializeBenchmarkSummaryCsv(report);
  assert.ok(csv.startsWith('track,model_id,model_label,'));
  const md = renderBenchmarkReportMarkdown(report);
  assert.ok(md.includes('# MarketMind Scientific Benchmark Report'));
  assert.ok(md.includes('SYNTHETIC DATA ONLY'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-bench-charts-'));
  try {
    const charts = generateBenchmarkCharts(report, tmpDir);
    assert.equal(charts.length, 6);
    for (const file of charts) {
      const content = fs.readFileSync(file, 'utf-8');
      assert.ok(content.startsWith('<svg '), `Invalid SVG in ${file}`);
      assert.ok(content.includes('</svg>'));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
