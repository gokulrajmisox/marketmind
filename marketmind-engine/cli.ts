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
} from './modules/ingestion/evidenceLoader';
import { runDecisionEngine } from './modules/decision/engine';
import {
  exportDecisionsToCsvFile,
  validateExportedCsvFile,
} from './modules/export/csvExporter';
import { evaluateBenchmarkDecisions } from './modules/evaluation/evaluator';
import { runControlledAblationStudy } from './modules/evaluation/ablationRunner';
import { DecisionMemoryStore } from './modules/memory/decisionMemory';
import { resolveSafeWorkspacePath } from './modules/ingestion/evidenceLoader';

const DEFAULT_REQUESTS = 'public/assets/aistudio/marketing_requests_d45e308c.csv';

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] ?? 'help';
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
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
  return { command, flags };
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === 'inventory') {
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? DEFAULT_REQUESTS);
    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();
    const report = generateDataInventoryReport(inputPath, evidence);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (command === 'run') {
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? DEFAULT_REQUESTS);
    const outputPath = resolveSafeWorkspacePath(process.cwd(), flags.output ?? 'marketmind-engine/results.csv');
    const evidence = flags.evidence
      ? await loadEvidenceStore(flags.evidence)
      : createEmptyEvidenceStore();

    const requests = loadRequestsFromCsvFile(inputPath);
    const started = Date.now();
    const decisions = requests.map((req) => runDecisionEngine(req, evidence));
    const elapsedMs = Date.now() - started;

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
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
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? 'marketmind-engine/results.csv');
    const reqPath = resolveSafeWorkspacePath(process.cwd(), flags.requests ?? DEFAULT_REQUESTS);
    const expectedRequests = fs.existsSync(reqPath) ? loadRequestsFromCsvFile(reqPath) : undefined;
    const report = validateExportedCsvFile(inputPath, expectedRequests);
    console.log(JSON.stringify(report, null, 2));
    if (!report.valid) process.exitCode = 1;
    return;
  }

  if (command === 'evaluate') {
    const reqPath = resolveSafeWorkspacePath(process.cwd(), flags.requests ?? DEFAULT_REQUESTS);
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
        csvValidation = validateExportedCsvFile(resultsPath, requests);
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
    const inputPath = resolveSafeWorkspacePath(process.cwd(), flags.input ?? DEFAULT_REQUESTS);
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

  console.log(`MarketMind Intelligence Engine CLI (v2.0)
Usage:
  npm run marketmind -- run --input <requests.csv> --output <results.csv> [--evidence <dir|json|sqlite>] [--memory <file.json>]
  npm run marketmind -- ablation [--output <ablation_report.json>]
  npm run marketmind -- evaluate [--input <results.csv>] [--requests <requests.csv>] [--evidence <path>]
  npm run marketmind -- explain --case <CASE_ID> [--input <requests.csv>] [--evidence <path>]
  npm run marketmind -- validate --input <results.csv> [--requests <requests.csv>]
  npm run marketmind -- inventory [--input <requests.csv>] [--evidence <path>]
  npm run marketmind -- memory [--file <decision_memory.json>]`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
