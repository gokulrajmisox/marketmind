#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  generateDataInventoryReport,
  loadRequestsFromCsvFile,
} from './modules/ingestion/requestParser';
import {
  createEmptyEvidenceStore,
  loadEvidenceStore,
  resolveSafeWorkspacePath,
} from './modules/ingestion/evidenceLoader';
import { loadMountedHackerrankDataset } from './modules/ingestion/hackerrankBridge';
import { runDecisionEngine } from './modules/decision/engine';
import {
  exportDecisionsToCsvFile,
  validateExportedCsvFile,
} from './modules/export/csvExporter';
import {
  runDeterministicOfficialCsvPipeline,
  runOfficialCsvPipelineWithGenAi,
  validateOfficialOutputCsvFile,
} from './modules/export/officialCsvExporter';
import { renderUsageReportMarkdown } from './modules/llm/geminiClient';
import { evaluateBenchmarkDecisions } from './modules/evaluation/evaluator';
import { runControlledAblationStudy } from './modules/evaluation/ablationRunner';
import {
  BenchmarkLabReport,
  runFullBenchmarkLab,
  serializeBenchmarkSummaryCsv,
  validateBenchmarkReport,
} from './modules/evaluation/benchmarkLab';
import {
  generateBenchmarkCharts,
  renderBenchmarkReportMarkdown,
} from './modules/evaluation/benchmarkCharts';
import { DecisionMemoryStore } from './modules/memory/decisionMemory';

const DEFAULT_REQUESTS = 'dataset/marketing_requests.csv';
const LEGACY_REQUESTS = 'public/assets/aistudio/marketing_requests_d45e308c.csv';

function parseArgs(argv: string[]): {
  command: string;
  subcommand?: string;
  flags: Record<string, string>;
} {
  const command = argv[0] ?? 'help';
  let startIdx = 1;
  let subcommand: string | undefined;
  if (argv[1] && !argv[1].startsWith('--')) {
    subcommand = argv[1];
    startIdx = 2;
  }
  const flags: Record<string, string> = {};
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { command, subcommand, flags };
}

function resolveDefaultInput(): string {
  if (fs.existsSync(path.resolve(process.cwd(), DEFAULT_REQUESTS))) return DEFAULT_REQUESTS;
  return LEGACY_REQUESTS;
}

async function main(): Promise<void> {
  const { command, subcommand, flags } = parseArgs(process.argv.slice(2));
  const defaultInput = resolveDefaultInput();

  if (command === 'inventory') {
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? defaultInput);
    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();
    const report = generateDataInventoryReport(inputPath, evidence);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (command === 'run') {
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? defaultInput);
    const outputPath = resolveSafeWorkspacePath(process.cwd(), flags.output ?? 'marketmind-engine/results.csv');
    const format = (flags.format ?? 'official').toLowerCase();

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    if (format === 'official') {
      const dataset = await loadMountedHackerrankDataset(process.cwd());
      const rawCsv = fs.readFileSync(inputPath, 'utf-8');
      const useLlm = flags['no-llm'] !== 'true';
      const result = await runOfficialCsvPipelineWithGenAi({
        inputCsvContent: rawCsv,
        sourceName: path.basename(inputPath),
        datasetVersion: path.basename(path.dirname(inputPath)),
        dataset,
        outputPath,
        traceOutPath: flags.traceOut
          ? resolveSafeWorkspacePath(process.cwd(), flags.traceOut)
          : undefined,
        useLlm,
      });

      if (flags.usageOut && result.usageLedger) {
        const usageOutPath = resolveSafeWorkspacePath(process.cwd(), flags.usageOut);
        fs.mkdirSync(path.dirname(usageOutPath), { recursive: true });
        fs.writeFileSync(
          usageOutPath,
          renderUsageReportMarkdown({
            ledger: result.usageLedger,
            requestsProcessed: result.casesProcessed,
          }),
          'utf-8',
        );
      }

      const { csvContent: _omitCsv, ...summary } = result;
      console.log(JSON.stringify({ command: 'run', format: 'official', outputPath, ...summary }, null, 2));
      if (!result.outputValidation.valid) {
        process.exitCode = 1;
      }
      return;
    }

    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();

    const requests = loadRequestsFromCsvFile(inputPath);
    const started = Date.now();
    const decisions = requests.map((req) => runDecisionEngine(req, evidence));
    const elapsedMs = Date.now() - started;

    const csvValidation = exportDecisionsToCsvFile(decisions, outputPath);
    const evaluation = evaluateBenchmarkDecisions(requests, decisions);

    if (flags.memory) {
      const memStore = new DecisionMemoryStore({ persistenceFilePath: flags.memory });
      for (const d of decisions) memStore.recordDecision(d);
    }

    console.log(
      JSON.stringify(
        {
          command: 'run',
          format: 'analytics',
          inputPath,
          outputPath,
          evidenceSource: evidence.sourceName,
          casesProcessed: decisions.length,
          elapsedMs,
          csvValidation,
          evaluation,
        },
        null,
        2,
      ),
    );
    if (!csvValidation.valid || !evaluation.allCategoriesPassed) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'ablation') {
    const report = runControlledAblationStudy();
    if (flags.output) {
      const outPath = resolveSafeWorkspacePath(process.cwd(), flags.output);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (command === 'memory') {
    const memPath = flags.file ?? 'marketmind-engine/decision_memory.json';
    const memStore = new DecisionMemoryStore({ persistenceFilePath: memPath });
    console.log(
      JSON.stringify(
        {
          file: memPath,
          stats: memStore.getSummaryStats(),
          entries: memStore.listAll(),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'validate') {
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? 'dataset/output.csv');
    const reqPath = resolveSafeWorkspacePath(process.cwd(), flags.requests ?? defaultInput);
    const format = (flags.format ?? 'official').toLowerCase();
    const expectedRequests = fs.existsSync(reqPath) ? loadRequestsFromCsvFile(reqPath) : undefined;

    if (format === 'official') {
      const dataset = await loadMountedHackerrankDataset(process.cwd());
      const report = validateOfficialOutputCsvFile(inputPath, {
        expectedRequests,
        dataset,
        enforceExactOrder: true,
      });
      console.log(JSON.stringify(report, null, 2));
      if (!report.valid) process.exitCode = 1;
      return;
    }

    const report = validateExportedCsvFile(inputPath, expectedRequests);
    console.log(JSON.stringify(report, null, 2));
    if (!report.valid) process.exitCode = 1;
    return;
  }

  if (command === 'evaluate') {
    const reqPath = resolveSafeWorkspacePath(process.cwd(), flags.requests ?? defaultInput);
    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();
    const requests = loadRequestsFromCsvFile(reqPath);
    const decisions = requests.map((r) => runDecisionEngine(r, evidence));
    const evaluation = evaluateBenchmarkDecisions(requests, decisions);

    let csvValidation = null;
    if (flags.input) {
      const resultsPath = resolveSafeWorkspacePath(process.cwd(), flags.input);
      if (fs.existsSync(resultsPath)) {
        csvValidation =
          (flags.format ?? 'official').toLowerCase() === 'official'
            ? validateOfficialOutputCsvFile(resultsPath, { expectedRequests: requests })
            : validateExportedCsvFile(resultsPath, requests);
      }
    }

    console.log(JSON.stringify({ evaluation, csvValidation }, null, 2));
    if (!evaluation.allCategoriesPassed || (csvValidation && !csvValidation.valid)) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'explain') {
    const caseId = flags.case;
    if (!caseId) {
      console.error('Error: --case <CASE_ID> is required.');
      process.exitCode = 1;
      return;
    }
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? defaultInput);
    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();
    const requests = loadRequestsFromCsvFile(inputPath);
    const target = requests.find((r) => r.caseId === caseId);
    if (!target) {
      console.error(`Error: case "${caseId}" not found in ${inputPath}.`);
      process.exitCode = 1;
      return;
    }
    const decision = runDecisionEngine(target, evidence);
    console.log(JSON.stringify(decision, null, 2));
    return;
  }

  if (command === 'benchmark') {
    const action = (subcommand ?? 'run').toLowerCase();
    const outDir = resolveSafeWorkspacePath(process.cwd(), flags.outDir ?? 'docs/benchmarks');
    const jsonPath = path.join(outDir, 'benchmark-results.json');
    const csvPath = path.join(outDir, 'benchmark-summary.csv');
    const mdPath = path.join(outDir, 'benchmark-report.md');
    const chartsDir = path.join(outDir, 'charts');

    if (action === 'run') {
      const seed = flags.seed ? Number(flags.seed) : 20260401;
      const bootstrapSamples = flags.bootstrap ? Number(flags.bootstrap) : 1000;
      const report = await runFullBenchmarkLab({
        workspaceRoot: process.cwd(),
        seed,
        bootstrapSamples,
      });

      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf-8');
      fs.writeFileSync(csvPath, serializeBenchmarkSummaryCsv(report), 'utf-8');
      const chartFiles = generateBenchmarkCharts(report, chartsDir);
      fs.writeFileSync(mdPath, renderBenchmarkReportMarkdown(report), 'utf-8');

      const validation = validateBenchmarkReport(report);
      console.log(
        JSON.stringify(
          {
            command: 'benchmark run',
            valid: validation.valid,
            errors: validation.errors,
            artifacts: {
              json: path.relative(process.cwd(), jsonPath),
              csv: path.relative(process.cwd(), csvPath),
              report: path.relative(process.cwd(), mdPath),
              charts: chartFiles.map((f) => path.relative(process.cwd(), f)),
            },
            summary: {
              scoredCases: report.datasetManifest.scoredRequestsCount,
              workedReferenceCases: report.datasetManifest.workedReferenceRequestsCount,
              zeroFutureDataLeakage: report.leakageVerification.zeroFutureDataLeakage,
              csvValid: report.csvExportVerification.valid,
              durationMs: report.engineeringEnvironment.totalBenchmarkDurationMs,
            },
          },
          null,
          2,
        ),
      );
      if (!validation.valid) process.exitCode = 1;
      return;
    }

    if (!fs.existsSync(jsonPath)) {
      console.error(`Error: ${jsonPath} not found. Run "npm run marketmind -- benchmark run" first.`);
      process.exitCode = 1;
      return;
    }

    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as BenchmarkLabReport;

    if (action === 'compare') {
      console.log('=== MarketMind Benchmark Comparison: Real Scored (n=500) ===');
      for (const m of report.tracks.realScoredAll500.models) {
        console.log(
          `${m.shortLabel.padEnd(15)} | HardViol: ${m.constraintCorrectness.hardSecondaryViolationRatePct.toFixed(2)}% | Bayes<90%: ${m.constraintCorrectness.bayesianRiskBelow90RatePct.toFixed(2)}% | Unsupported: ${m.evidenceQuality.unsupportedAllocationRatePct.toFixed(2)}% | Abstain: ${m.abstentionQuality.abstentionRatePct.toFixed(1)}% | Deployed: $${m.decisionQuality.totalAllocatedUsd.toLocaleString()} | MeanP: ${m.statisticalQuality.meanPosteriorComplianceProbPct?.toFixed(2) ?? 'N/A'}% | Lat: ${m.engineeringPerformance.meanLatencyMs.toFixed(2)}ms`,
        );
      }
      console.log('\n=== Track 3: Synthetic Ground-Truth (n=12, SYNTHETIC ONLY) ===');
      for (const m of report.tracks.syntheticGroundTruth12.models) {
        console.log(
          `${m.shortLabel.padEnd(15)} | Regret: ${m.meanOracleRegretPct.toFixed(2)}% | TrueViol: ${m.hardTrueConstraintViolationRatePct.toFixed(1)}% | CorrectAbstain: ${m.correctAbstentionRatePct.toFixed(1)}% | Brier: ${m.secondaryBrierScore !== null ? m.secondaryBrierScore.toFixed(4) : 'N/A'} | 95%CrI: ${m.secondaryCi95CoveragePct !== null ? m.secondaryCi95CoveragePct.toFixed(1) + '%' : 'N/A'}`,
        );
      }
      return;
    }

    if (action === 'report') {
      fs.writeFileSync(csvPath, serializeBenchmarkSummaryCsv(report), 'utf-8');
      const chartFiles = generateBenchmarkCharts(report, chartsDir);
      fs.writeFileSync(mdPath, renderBenchmarkReportMarkdown(report), 'utf-8');
      console.log(
        JSON.stringify(
          {
            command: 'benchmark report',
            report: path.relative(process.cwd(), mdPath),
            csv: path.relative(process.cwd(), csvPath),
            charts: chartFiles.map((f) => path.relative(process.cwd(), f)),
          },
          null,
          2,
        ),
      );
      return;
    }

    if (action === 'validate') {
      const validation = validateBenchmarkReport(report);
      console.log(JSON.stringify({ command: 'benchmark validate', ...validation }, null, 2));
      if (!validation.valid) process.exitCode = 1;
      return;
    }

    console.error(`Unknown benchmark subcommand: "${action}". Use run | compare | report | validate.`);
    process.exitCode = 1;
    return;
  }

  console.log(`MarketMind Intelligence Engine CLI (v2.1 — Official 8-Column CSV Compliant)
Usage:
  npm run marketmind -- run --input <requests.csv> --output <output.csv> [--format official|analytics] [--evidence <dir|json|sqlite>]
  npm run marketmind -- validate --input <output.csv> [--requests <requests.csv>] [--format official|analytics]
  npm run marketmind -- benchmark <run|compare|report|validate> [--outDir docs/benchmarks] [--seed 20260401]
  npm run marketmind -- ablation [--output <ablation_report.json>]
  npm run marketmind -- evaluate [--input <output.csv>] [--requests <requests.csv>] [--evidence <path>]
  npm run marketmind -- explain --case <CASE_ID> [--input <requests.csv>] [--evidence <path>]
  npm run marketmind -- inventory [--input <requests.csv>] [--evidence <path>]
  npm run marketmind -- memory [--file <decision_memory.json>]
  npm run db:migrate`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
