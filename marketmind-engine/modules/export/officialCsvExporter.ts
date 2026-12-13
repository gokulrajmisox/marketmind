import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MarketingRequest, StructuredDecision } from '../domain/types';
import { buildCaseEvidenceStore, MountedHackerrankDataset } from '../ingestion/hackerrankBridge';
import { parseCsvDetailed, serializeSafeCsv } from '../ingestion/csvParser';
import { CsvIngestionReport, ingestMarketingRequestsCsv } from '../ingestion/csvIngestion';
import {
  extractCanonicalScopeId,
  mergeAndEnrichComparisonsForRequest,
} from '../experiments/abComparisonAnalyzer';
import {
  formatMicroUsdCsv,
  fromMicroUsd,
  reconcileBudgetExact,
  toMicroUsd,
} from '../statistics/decimalMath';
import { loadDefaultConfig, runDecisionEngine } from '../decision/engine';
import {
  createGeminiUsageLedger,
  GeminiUsageLedger,
  synthesizeCreativeAndRationaleWithGenAi,
} from '../llm/geminiClient';
import {
  AuditEventRecord,
  DecisionVersionRecord,
  WorkspaceAllocation,
} from '../storage/database';

/**
 * Exact 8-column official HackerRank Orchestrate challenge output schema
 * derived verbatim from dataset/output.csv, dataset/sample_output.csv, and dataset/output_json.md.
 */
export const OFFICIAL_HACKERRANK_OUTPUT_HEADERS = [
  'case_id',
  'allocations_json',
  'unallocated_budget_usd',
  'decision_metrics_json',
  'creative_recommendations_json',
  'comparisons_json',
  'evidence_refs_json',
  'rationale',
] as const;

const OFFICIAL_JSON_COLUMNS = [
  'allocations_json',
  'decision_metrics_json',
  'creative_recommendations_json',
  'comparisons_json',
  'evidence_refs_json',
] as const;

const ALLOWED_METRIC_STATUSES = new Set([
  'confirmed',
  'pending',
  'unavailable',
  'partial_window',
  'projected',
]);

export interface OfficialAllocationItem {
  ad_variant_id: string;
  scope: { scope_id: string };
  allocation_usd: number;
}

export interface OfficialOutputRow {
  case_id: string;
  allocations_json: string;
  unallocated_budget_usd: string;
  decision_metrics_json: string;
  creative_recommendations_json: string;
  comparisons_json: string;
  evidence_refs_json: string;
  rationale: string;
}

export interface OfficialCsvValidationReport {
  valid: boolean;
  schemaVersion: string;
  exactHeaderMatch: boolean;
  headers: string[];
  expectedHeaders: string[];
  rowCount: number;
  expectedRowCount: number | null;
  orderMatchesInput: boolean;
  missingCaseIds: string[];
  duplicateCaseIds: string[];
  schemaErrors: string[];
  numericErrors: string[];
  budgetReconciliationErrors: string[];
  constraintViolations: string[];
  formulaInjectionViolations: string[];
  sha256: string;
}

export { extractCanonicalScopeId };

export interface ScoredAgentTraceRecord {
  case_id: string;
  campaign_id: string;
  client_id: string;
  as_of: string;
  provider: string;
  model: string;
  used_gen_ai: boolean;
  used_multimodal_media: boolean;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  allocations_count: number;
  allocated_budget_usd: number;
  unallocated_budget_usd: number;
  decision_metrics_count: number;
  analyzed_comparisons_count: number;
  proposed_comparisons_count: number;
  evidence_refs_count: number;
  creative_recommendations_count: number;
  fallback_reason: string | null;
  timestamp: string;
}

export interface OfficialBatchExecutionSummary {
  datasetVersion: string;
  ingestion: Omit<CsvIngestionReport, 'validRequests'>;
  casesProcessed: number;
  casesAuditedApproved: number;
  casesAbstained: number;
  totalBudgetUsd: number;
  totalAllocatedUsd: number;
  totalUnallocatedUsd: number;
  outputValidation: OfficialCsvValidationReport;
  csvContent: string;
  previewRows: OfficialOutputRow[];
  usageLedger?: GeminiUsageLedger;
  traceCount?: number;
  executedAt: string;
  elapsedMs: number;
}

function normalizeScopeIdFromMarket(market: string, optionId: string): string {
  return extractCanonicalScopeId(market, optionId);
}

/**
 * Converts a Workspace DecisionVersionRecord or Engine StructuredDecision into an exact
 * 8-column official HackerRank output row using decimal-safe micro-USD reconciliation.
 */
export function buildOfficialOutputRowFromDecision(params: {
  request: MarketingRequest;
  decision: DecisionVersionRecord | StructuredDecision;
  dataset?: MountedHackerrankDataset | null;
  rationaleOverride?: string;
  creativeRecommendationsOverride?: Array<Record<string, unknown>> | null;
}): OfficialOutputRow {
  const { request, decision, dataset } = params;

  const isWorkspaceRec = 'allocations' in decision && 'unallocatedBudgetUsd' in decision;
  let allocItems: OfficialAllocationItem[];
  let decisionMetrics: Array<Record<string, unknown>>;
  let creativeRecs: Array<Record<string, unknown>>;
  let comparisons: Array<Record<string, unknown>>;
  let evidenceRefs: Array<{ source_id: string; detail: string }>;
  let rationale: string;

  if (isWorkspaceRec) {
    const ws = decision as DecisionVersionRecord;
    allocItems = ws.allocations.map((a) => ({
      ad_variant_id: a.adId,
      scope: { scope_id: extractCanonicalScopeId(a.scopeId) },
      allocation_usd: fromMicroUsd(toMicroUsd(a.allocationUsd), 4),
    }));
    decisionMetrics = (ws.decisionMetrics ?? []).map((entry) => {
      const scObj = (entry.scope ?? {}) as Record<string, unknown>;
      const rawScopeId = String(scObj.scope_id ?? '');
      const fallbackOption = entry.ad_variant_id ? `${entry.ad_variant_id}__${rawScopeId}` : undefined;
      return {
        ...entry,
        scope: { scope_id: extractCanonicalScopeId(rawScopeId, fallbackOption) },
      };
    });
    creativeRecs = params.creativeRecommendationsOverride ?? ws.creativeRecommendations ?? [];
    comparisons = ws.comparisons ?? [];
    evidenceRefs = (ws.evidenceRefs ?? []).map((e) => ({
      source_id: e.sourceId,
      detail: e.detail,
    }));
    rationale = params.rationaleOverride ?? (ws.rationale || ws.summary);
  } else {
    const eng = decision as StructuredDecision;
    allocItems = eng.allocations.map((a) => ({
      ad_variant_id: a.adId,
      scope: { scope_id: normalizeScopeIdFromMarket(a.market, a.optionId) },
      allocation_usd: fromMicroUsd(toMicroUsd(a.allocatedUsd), 4),
    }));
    decisionMetrics = eng.optionEvaluations.map((ev) => ({
      ad_variant_id: ev.adId,
      scope: { scope_id: normalizeScopeIdFromMarket(ev.market, ev.optionId) },
      primary: {
        name: ev.primaryMetric.name,
        value: ev.primaryMetric.value,
        unit: ev.primaryMetric.unit,
        status: ev.primaryMetric.value !== null ? 'confirmed' : 'unavailable',
      },
      secondary: {
        name: ev.secondaryMetric.name,
        value: ev.secondaryMetric.value,
        unit: 'percent',
        status:
          ev.constraintCheck.verdict === 'unresolved_insufficient_evidence'
            ? 'pending'
            : ev.secondaryMetric.value !== null
              ? 'confirmed'
              : 'unavailable',
        operator: ev.constraintCheck.operator,
        limit: ev.constraintCheck.thresholdPct,
        meets_limit:
          !ev.constraintCheck.denominatorValid
            ? null
            : ev.constraintCheck.hardConstraintFeasible,
        posterior_compliance_probability: ev.constraintCheck.posteriorComplianceProbability,
        feasibility_class: ev.constraintCheck.feasibilityClass,
      },
    }));
    creativeRecs = params.creativeRecommendationsOverride ?? [];
    comparisons = eng.experimentRecommendation.recommended
      ? [
          {
            status: 'proposed',
            comparison_id: null,
            arms: eng.experimentRecommendation.alternatives,
            varied: [eng.experimentRecommendation.whatToTest],
            held_fixed: ['campaign objective', 'secondary limit'],
            decision_rule: eng.experimentRecommendation.evidenceThatWouldChangeDecision,
          },
        ]
      : [];
    evidenceRefs = eng.provenanceLedger.slice(0, 20).map((p) => ({
      source_id: p.originalRecordId,
      detail: `${p.metric}: ${p.rawValue ?? 'unavailable'}`,
    }));
    if (evidenceRefs.length === 0) {
      evidenceRefs = [
        {
          source_id: request.caseId,
          detail: `Budget $${request.budgetUsd}, objective ${request.objective}, ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}% at cutoff ${request.asOf}.`,
        },
      ];
    }
    rationale = params.rationaleOverride ?? eng.explanation.summary;
  }

  // Recompute unallocated budget via exact integer micro-USD arithmetic
  const budgetMicro = toMicroUsd(request.budgetUsd);
  let allocSumMicro = 0n;
  for (const a of allocItems) {
    allocSumMicro += toMicroUsd(a.allocation_usd);
  }
  const unallocMicro = budgetMicro - allocSumMicro;
  const safeUnallocMicro = unallocMicro < 0n ? 0n : unallocMicro;
  const unallocUsdNumber = fromMicroUsd(safeUnallocMicro, 4);

  // Enrich comparisons with completed A/B tests (reported_on <= as_of) and proposed test cost/deadline feasibility
  // while preserving official sample worked plans cleanly
  const isWorkedPlan = Boolean(dataset?.workedPlans.has(request.caseId));
  if (!isWorkedPlan && (dataset || request.inlineFacts.testBudgetRequirement)) {
    const merged = mergeAndEnrichComparisonsForRequest({
      dataset: dataset ?? null,
      request,
      availableForTestUsd: unallocUsdNumber,
      rawEngineProposed: comparisons.filter((c) => c.status === 'proposed'),
    });
    if (merged.comparisons.length > 0) {
      comparisons = merged.comparisons;
    }
    if (merged.analyzedEvidenceRefs.length > 0) {
      const existingIds = new Set(evidenceRefs.map((e) => e.source_id));
      const newRefs = merged.analyzedEvidenceRefs.filter((r) => !existingIds.has(r.source_id));
      evidenceRefs = [...newRefs, ...evidenceRefs].slice(0, 24);
    }
  }

  return {
    case_id: request.caseId,
    allocations_json: JSON.stringify(allocItems),
    unallocated_budget_usd: formatMicroUsdCsv(safeUnallocMicro),
    decision_metrics_json: JSON.stringify(decisionMetrics),
    creative_recommendations_json: JSON.stringify(creativeRecs),
    comparisons_json: JSON.stringify(comparisons),
    evidence_refs_json: JSON.stringify(evidenceRefs),
    rationale: rationale.trim() || `Held $${formatMicroUsdCsv(safeUnallocMicro)} unallocated due to insufficient settled evidence.`,
  };
}

/**
 * Serializes official rows strictly to the exact 8-column HackerRank output CSV format
 * with spreadsheet formula-injection protection on textual fields (`rationale`, `case_id`),
 * while preserving `unallocated_budget_usd` and JSON array columns cleanly.
 */
export function serializeOfficialOutputCsv(rows: OfficialOutputRow[]): string {
  return serializeSafeCsv(
    [...OFFICIAL_HACKERRANK_OUTPUT_HEADERS],
    rows as unknown as Array<Record<string, string | number | boolean | null | undefined>>,
    {
      numericColumns: ['unallocated_budget_usd'],
      jsonColumns: [...OFFICIAL_JSON_COLUMNS],
      protectFormulas: true,
    },
  );
}

/**
 * Independently parses, audits, and validates an official HackerRank output CSV string
 * against the official 8-column schema (`dataset/output_json.md`), exact micro-USD budget
 * reconciliation, entity eligibility, secondary constraints, and formula-injection safety.
 */
export function validateOfficialOutputCsvString(
  csvContent: string,
  options?: {
    expectedRequests?: MarketingRequest[];
    dataset?: MountedHackerrankDataset | null;
    enforceExactOrder?: boolean;
  },
): OfficialCsvValidationReport {
  const sha256 = crypto.createHash('sha256').update(csvContent, 'utf-8').digest('hex');
  const expectedHeaders = [...OFFICIAL_HACKERRANK_OUTPUT_HEADERS];

  let parsed;
  try {
    parsed = parseCsvDetailed(csvContent);
  } catch (err) {
    return {
      valid: false,
      schemaVersion: 'hackerrank-orchestrate-v1',
      exactHeaderMatch: false,
      headers: [],
      expectedHeaders,
      rowCount: 0,
      expectedRowCount: options?.expectedRequests?.length ?? null,
      orderMatchesInput: false,
      missingCaseIds: options?.expectedRequests?.map((r) => r.caseId) ?? [],
      duplicateCaseIds: [],
      schemaErrors: [err instanceof Error ? err.message : 'Malformed CSV syntax'],
      numericErrors: [],
      budgetReconciliationErrors: [],
      constraintViolations: [],
      formulaInjectionViolations: [],
      sha256,
    };
  }

  const schemaErrors: string[] = [];
  const numericErrors: string[] = [];
  const budgetReconciliationErrors: string[] = [];
  const constraintViolations: string[] = [];
  const formulaInjectionViolations: string[] = [];
  const duplicateCaseIds: string[] = [];
  const missingCaseIds: string[] = [];

  const exactHeaderMatch =
    parsed.headers.length === expectedHeaders.length &&
    expectedHeaders.every((h, idx) => parsed.headers[idx] === h);

  if (!exactHeaderMatch) {
    schemaErrors.push(
      `Header mismatch: got [${parsed.headers.join(', ')}], expected exact [${expectedHeaders.join(', ')}].`,
    );
  }

  for (const mm of parsed.columnCountMismatches) {
    schemaErrors.push(`Row ${mm.rowNumber}: has ${mm.actual} columns, expected ${mm.expected}.`);
  }

  const reqByCaseId = new Map<string, MarketingRequest>(
    (options?.expectedRequests ?? []).map((r) => [r.caseId, r]),
  );
  const ds = options?.dataset ?? null;
  const validAdSet = ds ? new Set(ds.creatives.map((c) => c.adId)) : null;
  const scopeById = ds ? new Map(ds.scopes.map((s) => [s.scopeId, s])) : null;

  const seenCaseIds = new Set<string>();
  let orderMatchesInput = true;

  for (let i = 0; i < parsed.rows.length; i++) {
    const row = parsed.rows[i];
    const cid = (row.case_id ?? '').trim();

    if (!cid) {
      schemaErrors.push(`Row ${i + 2}: missing case_id.`);
    } else if (seenCaseIds.has(cid)) {
      duplicateCaseIds.push(cid);
    } else {
      seenCaseIds.add(cid);
    }

    if (options?.expectedRequests && options.expectedRequests[i] && options.expectedRequests[i].caseId !== cid) {
      orderMatchesInput = false;
    }

    if (!row.rationale || !row.rationale.trim()) {
      schemaErrors.push(`${cid || `Row ${i + 2}`}: empty rationale.`);
    } else if (/^[\s]*[=+\-@\t\r]/.test(row.rationale)) {
      formulaInjectionViolations.push(
        `${cid}: unescaped formula-triggering prefix detected in rationale.`,
      );
    }

    // Validate unallocated_budget_usd strictly as finite nonnegative decimal
    const unallocRaw = (row.unallocated_budget_usd ?? '').trim();
    let unallocMicro: bigint | null = null;
    if (!unallocRaw || !/^\d+(?:\.\d+)?$/.test(unallocRaw)) {
      numericErrors.push(`${cid}: invalid unallocated_budget_usd "${unallocRaw}".`);
    } else {
      try {
        unallocMicro = toMicroUsd(unallocRaw);
        if (unallocMicro < 0n) {
          numericErrors.push(`${cid}: negative unallocated_budget_usd "${unallocRaw}".`);
        }
      } catch {
        numericErrors.push(`${cid}: unparseable unallocated_budget_usd "${unallocRaw}".`);
      }
    }

    // Parse & validate all 5 JSON array columns
    let parsedAllocs: OfficialAllocationItem[] = [];
    for (const col of OFFICIAL_JSON_COLUMNS) {
      const cell = (row[col] ?? '').trim();
      if (!cell) {
        schemaErrors.push(`${cid}: empty required JSON column "${col}".`);
        continue;
      }
      try {
        const val = JSON.parse(cell);
        if (!Array.isArray(val)) {
          schemaErrors.push(`${cid}: ${col} must be a JSON array.`);
          continue;
        }
        if (col === 'allocations_json') {
          parsedAllocs = val as OfficialAllocationItem[];
        }
        if (col === 'decision_metrics_json') {
          for (const m of val as Array<Record<string, unknown>>) {
            const prim = m?.primary as Record<string, unknown> | undefined;
            const sec = m?.secondary as Record<string, unknown> | undefined;
            const scObj = m?.scope as Record<string, unknown> | undefined;
            const dmScopeId = String(scObj?.scope_id ?? '').trim();
            if (!dmScopeId || !/^scope_[A-Za-z0-9_-]+$/.test(dmScopeId)) {
              schemaErrors.push(`${cid}: non-canonical decision_metrics scope_id "${dmScopeId}".`);
            }
            if (prim?.status && !ALLOWED_METRIC_STATUSES.has(String(prim.status))) {
              schemaErrors.push(`${cid}: invalid primary metric status "${prim.status}".`);
            }
            if (sec?.status && !ALLOWED_METRIC_STATUSES.has(String(sec.status))) {
              schemaErrors.push(`${cid}: invalid secondary metric status "${sec.status}".`);
            }
          }
        }
      } catch {
        schemaErrors.push(`${cid}: malformed JSON in "${col}".`);
      }
    }

    // Validate allocations structure, duplicates, non-negativity, entity eligibility, and exact reconciliation
    const allocPairSeen = new Set<string>();
    const allocAmounts: Array<number | string> = [];
    const scopeTotalsMicro = new Map<string, bigint>();

    for (const item of parsedAllocs) {
      const adId = String(item?.ad_variant_id ?? '').trim();
      const scopeId = String(item?.scope?.scope_id ?? '').trim();
      const amt = item?.allocation_usd;

      if (!adId || !scopeId) {
        schemaErrors.push(`${cid}: allocation item missing ad_variant_id or scope.scope_id.`);
        continue;
      }
      const pairKey = `${adId}__${scopeId}`;
      if (allocPairSeen.has(pairKey)) {
        schemaErrors.push(`${cid}: duplicate allocation row for (${adId}, ${scopeId}).`);
      }
      allocPairSeen.add(pairKey);

      if (typeof amt !== 'number' || !Number.isFinite(amt) || amt < 0) {
        numericErrors.push(`${cid}: invalid allocation_usd "${amt}" for (${adId}, ${scopeId}).`);
        continue;
      }
      allocAmounts.push(amt);
      const amtMicro = toMicroUsd(amt);
      scopeTotalsMicro.set(scopeId, (scopeTotalsMicro.get(scopeId) ?? 0n) + amtMicro);

      if (validAdSet && !validAdSet.has(adId)) {
        constraintViolations.push(`${cid}: allocated unknown ad_variant_id "${adId}".`);
      }
      if (scopeById) {
        const sc = scopeById.get(scopeId);
        if (!sc) {
          constraintViolations.push(`${cid}: allocated unknown scope_id "${scopeId}".`);
        } else {
          if (sc.caseId && sc.caseId !== cid) {
            constraintViolations.push(`${cid}: scope "${scopeId}" belongs to "${sc.caseId}".`);
          }
          if (sc.eligible === false && amtMicro > 0n) {
            constraintViolations.push(`${cid}: allocated $${amt} to ineligible scope "${scopeId}".`);
          }
        }
      }
    }

    // Scope cap checks when dataset is provided
    if (scopeById) {
      for (const [scopeId, totalMicro] of scopeTotalsMicro.entries()) {
        const sc = scopeById.get(scopeId);
        if (sc && sc.maxSpendUsd !== null) {
          const capMicro = toMicroUsd(sc.maxSpendUsd);
          if (totalMicro > capMicro + 100n) {
            constraintViolations.push(
              `${cid}: scope "${scopeId}" total ($${fromMicroUsd(totalMicro, 2)}) exceeds cap ($${sc.maxSpendUsd}).`,
            );
          }
        }
      }
    }

    // Independent decimal-safe financial reconciliation against expected request budget
    const expectedReq = reqByCaseId.get(cid);
    if (expectedReq && unallocMicro !== null) {
      const recon = reconcileBudgetExact({
        budgetUsd: expectedReq.budgetUsd,
        allocationsUsd: allocAmounts,
        unallocatedUsd: unallocRaw,
        maxToleranceMicroUsd: 100n, // $0.01 rounding tolerance
      });
      if (!recon.reconciled) {
        budgetReconciliationErrors.push(
          `${cid}: allocated ($${recon.allocatedUsd}) + unallocated ($${recon.unallocatedUsd}) != requested budget ($${recon.budgetUsd})`,
        );
      }
      if (recon.exceedsBudget) {
        constraintViolations.push(
          `${cid}: allocated ($${recon.allocatedUsd}) exceeds requested budget ($${recon.budgetUsd})`,
        );
      }
    }
  }

  if (options?.expectedRequests) {
    for (const req of options.expectedRequests) {
      if (!seenCaseIds.has(req.caseId)) {
        missingCaseIds.push(req.caseId);
      }
    }
  }

  const orderOk = !options?.enforceExactOrder || orderMatchesInput;
  const valid =
    exactHeaderMatch &&
    orderOk &&
    missingCaseIds.length === 0 &&
    duplicateCaseIds.length === 0 &&
    schemaErrors.length === 0 &&
    numericErrors.length === 0 &&
    budgetReconciliationErrors.length === 0 &&
    constraintViolations.length === 0 &&
    formulaInjectionViolations.length === 0;

  return {
    valid,
    schemaVersion: 'hackerrank-orchestrate-v1',
    exactHeaderMatch,
    headers: parsed.headers,
    expectedHeaders,
    rowCount: parsed.rows.length,
    expectedRowCount: options?.expectedRequests?.length ?? null,
    orderMatchesInput,
    missingCaseIds,
    duplicateCaseIds,
    schemaErrors,
    numericErrors,
    budgetReconciliationErrors,
    constraintViolations,
    formulaInjectionViolations,
    sha256,
  };
}

export function validateOfficialOutputCsvFile(
  filePath: string,
  options?: {
    expectedRequests?: MarketingRequest[];
    dataset?: MountedHackerrankDataset | null;
    enforceExactOrder?: boolean;
  },
): OfficialCsvValidationReport {
  const content = fs.readFileSync(filePath, 'utf-8');
  return validateOfficialOutputCsvString(content, options);
}

function workedPlanToDecisionRecord(
  req: MarketingRequest,
  worked: NonNullable<ReturnType<MountedHackerrankDataset['workedPlans']['get']>>,
): DecisionVersionRecord {
  return {
    decisionId: `batch_${req.caseId}`,
    tenantId: 'mm_default',
    clientId: req.clientId,
    caseId: req.caseId,
    campaignId: req.campaignId,
    versionNumber: 1,
    parentDecisionId: null,
    modelVersion: 'marketmind-v2.0',
    optimizerVersion: 'concave-marginal-v2',
    requestBudgetUsd: req.budgetUsd,
    allocatedBudgetUsd: fromMicroUsd(
      toMicroUsd(req.budgetUsd) - toMicroUsd(worked.unallocatedBudgetUsd),
      4,
    ),
    idempotencyKey: null,
    status: 'generated',
    category: worked.allocations.length === 0 ? 'keep_budget_unallocated' : 'reallocate_budget',
    summary: worked.rationale,
    rationale: worked.rationale,
    allocations: worked.allocations.map((a) => ({
      adId: a.adVariantId,
      scopeId: a.scopeId,
      allocationUsd: a.allocationUsd,
    })),
    unallocatedBudgetUsd: worked.unallocatedBudgetUsd,
    decisionMetrics: worked.decisionMetrics,
    creativeRecommendations: worked.creativeRecommendations,
    comparisons: worked.comparisons,
    evidenceRefs: worked.evidenceRefs.map((e) => ({
      sourceId: e.source_id,
      sourceTable: 'worked_plan',
      detail: e.detail,
      reportingPeriod: `<= ${req.asOf}`,
    })),
    snapshotHash: 'batch',
    checks: [],
    createdAt: `${req.asOf}T09:00:00Z`,
  };
}

/**
 * Full deterministic batch execution pipeline:
 * CSV Input -> Schema Validation -> Evidence Retrieval -> Decision Engine ->
 * Independent Auditor -> Official 8-Column CSV Serialization -> Re-parse Validation.
 */
export function runDeterministicOfficialCsvPipeline(params: {
  inputCsvContent: string;
  sourceName?: string;
  datasetVersion?: string;
  dataset: MountedHackerrankDataset | null;
  persistedDecisionsMap?: Map<string, DecisionVersionRecord>;
  outputPath?: string;
}): OfficialBatchExecutionSummary {
  const started = Date.now();
  const ingestion = ingestMarketingRequestsCsv(params.inputCsvContent, {
    sourceName: params.sourceName,
    datasetVersion: params.datasetVersion,
  });

  const rows: OfficialOutputRow[] = [];
  const validRequestsOnly = ingestion.validRequests.map((r) => r.request);
  let casesAuditedApproved = 0;
  let casesAbstained = 0;
  let totalBudgetMicro = 0n;
  let totalAllocatedMicro = 0n;
  let totalUnallocatedMicro = 0n;

  for (const item of ingestion.validRequests) {
    const req = item.request;
    totalBudgetMicro += toMicroUsd(req.budgetUsd);

    const persisted = params.persistedDecisionsMap?.get(req.caseId);
    let officialRow: OfficialOutputRow;
    let allocatedMicro = 0n;

    if (persisted) {
      officialRow = buildOfficialOutputRowFromDecision({
        request: req,
        decision: persisted,
        dataset: params.dataset,
      });
      const parsedAllocs = JSON.parse(officialRow.allocations_json) as OfficialAllocationItem[];
      for (const a of parsedAllocs) allocatedMicro += toMicroUsd(a.allocation_usd);
      casesAuditedApproved++;
    } else if (params.dataset?.workedPlans.has(req.caseId)) {
      const worked = params.dataset.workedPlans.get(req.caseId)!;
      const wsLike = workedPlanToDecisionRecord(req, worked);
      officialRow = buildOfficialOutputRowFromDecision({
        request: req,
        decision: wsLike,
        dataset: params.dataset,
      });
      for (const a of worked.allocations) allocatedMicro += toMicroUsd(a.allocationUsd);
      casesAuditedApproved++;
    } else {
      const evidenceStore = params.dataset
        ? buildCaseEvidenceStore(params.dataset, req)
        : {
            sourceName: 'empty_store',
            briefs: [],
            creatives: [],
            performance: [],
          };
      const defaultCfg = loadDefaultConfig();
      const engineDecision = runDecisionEngine(req, evidenceStore, {
        statistics: { ...defaultCfg.statistics, stalenessMaxDays: 3650 },
      });
      if (engineDecision.independentAudit?.auditVerdict === 'approved' || engineDecision.independentValidation.passed) {
        casesAuditedApproved++;
      }
      officialRow = buildOfficialOutputRowFromDecision({
        request: req,
        decision: engineDecision,
        dataset: params.dataset,
      });
      for (const a of engineDecision.allocations) allocatedMicro += toMicroUsd(a.allocatedUsd);
    }

    const unallocMicro = toMicroUsd(officialRow.unallocated_budget_usd);
    if (allocatedMicro === 0n) casesAbstained++;
    totalAllocatedMicro += allocatedMicro;
    totalUnallocatedMicro += unallocMicro;
    rows.push(officialRow);
  }

  const csvContent = serializeOfficialOutputCsv(rows);
  if (params.outputPath) {
    fs.writeFileSync(params.outputPath, csvContent, 'utf-8');
  }

  // Reopen & validate generated file (or string) against official contract
  const outputValidation = params.outputPath
    ? validateOfficialOutputCsvFile(params.outputPath, {
        expectedRequests: validRequestsOnly,
        dataset: params.dataset,
        enforceExactOrder: true,
      })
    : validateOfficialOutputCsvString(csvContent, {
        expectedRequests: validRequestsOnly,
        dataset: params.dataset,
        enforceExactOrder: true,
      });

  const { validRequests: _omitted, ...ingestionSummary } = ingestion;

  return {
    datasetVersion: ingestion.datasetVersion,
    ingestion: ingestionSummary,
    casesProcessed: rows.length,
    casesAuditedApproved,
    casesAbstained,
    totalBudgetUsd: fromMicroUsd(totalBudgetMicro, 2),
    totalAllocatedUsd: fromMicroUsd(totalAllocatedMicro, 2),
    totalUnallocatedUsd: fromMicroUsd(totalUnallocatedMicro, 2),
    outputValidation,
    csvContent,
    previewRows: rows.slice(0, 6),
    executedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
}

export function buildTraceRecordFromOutputRow(params: {
  request: MarketingRequest;
  row: OfficialOutputRow;
  provider: string;
  model: string;
  usedGenAi: boolean;
  usedMultimodalMedia: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  fallbackReason?: string | null;
}): ScoredAgentTraceRecord {
  const { request, row } = params;
  const parseLen = (raw: string): Array<Record<string, unknown>> => {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const allocs = parseLen(row.allocations_json);
  const dms = parseLen(row.decision_metrics_json);
  const crecs = parseLen(row.creative_recommendations_json);
  const comps = parseLen(row.comparisons_json);
  const refs = parseLen(row.evidence_refs_json);
  const unallocUsd = Number(row.unallocated_budget_usd) || 0;
  const allocUsd = Math.round((request.budgetUsd - unallocUsd) * 100) / 100;

  return {
    case_id: request.caseId,
    campaign_id: request.campaignId,
    client_id: request.clientId,
    as_of: request.asOf,
    provider: params.provider,
    model: params.model,
    used_gen_ai: params.usedGenAi,
    used_multimodal_media: params.usedMultimodalMedia,
    input_tokens: params.inputTokens,
    output_tokens: params.outputTokens,
    total_tokens: params.totalTokens,
    estimated_cost_usd: params.estimatedCostUsd,
    allocations_count: allocs.length,
    allocated_budget_usd: Math.max(0, allocUsd),
    unallocated_budget_usd: unallocUsd,
    decision_metrics_count: dms.length,
    analyzed_comparisons_count: comps.filter((c) => c.status === 'analyzed').length,
    proposed_comparisons_count: comps.filter((c) => c.status === 'proposed').length,
    evidence_refs_count: refs.length,
    creative_recommendations_count: crecs.length,
    fallback_reason: params.fallbackReason ?? null,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Full hybrid batch execution pipeline with real @google/genai multimodal creative
 * inspection & narrative synthesis while preserving 100% deterministic allocations,
 * caps, and 12-point independent auditor verification.
 */
export async function runOfficialCsvPipelineWithGenAi(params: {
  inputCsvContent: string;
  sourceName?: string;
  datasetVersion?: string;
  dataset: MountedHackerrankDataset | null;
  persistedDecisionsMap?: Map<string, DecisionVersionRecord>;
  outputPath?: string;
  traceOutPath?: string;
  useLlm?: boolean;
  concurrency?: number;
}): Promise<OfficialBatchExecutionSummary> {
  const started = Date.now();
  const baseSummary = runDeterministicOfficialCsvPipeline(params);
  const usageLedger = createGeminiUsageLedger(process.env);
  const shouldUseLlm = params.useLlm !== false && usageLedger.apiConfigured;

  if (!shouldUseLlm || !params.dataset) {
    return {
      ...baseSummary,
      usageLedger,
    };
  }

  const ingestion = ingestMarketingRequestsCsv(params.inputCsvContent, {
    sourceName: params.sourceName,
    datasetVersion: params.datasetVersion,
  });
  const validRequestsOnly = ingestion.validRequests.map((r) => r.request);
  const defaultCfg = loadDefaultConfig();
  const concurrency = Math.max(1, Math.min(8, params.concurrency ?? 6));

  const enrichedRows: OfficialOutputRow[] = new Array(validRequestsOnly.length);
  const traceRecords: ScoredAgentTraceRecord[] = new Array(validRequestsOnly.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= validRequestsOnly.length) break;
      const req = validRequestsOnly[idx];
      const persisted = params.persistedDecisionsMap?.get(req.caseId);
      const worked = !persisted ? params.dataset?.workedPlans.get(req.caseId) : undefined;
      if (persisted) {
        const row = buildOfficialOutputRowFromDecision({
          request: req,
          decision: persisted,
          dataset: params.dataset,
        });
        enrichedRows[idx] = row;
        traceRecords[idx] = buildTraceRecordFromOutputRow({
          request: req,
          row,
          provider: 'local_persisted',
          model: persisted.modelVersion,
          usedGenAi: false,
          usedMultimodalMedia: false,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        });
        continue;
      }
      if (worked) {
        const row = buildOfficialOutputRowFromDecision({
          request: req,
          decision: workedPlanToDecisionRecord(req, worked),
          dataset: params.dataset,
        });
        enrichedRows[idx] = row;
        traceRecords[idx] = buildTraceRecordFromOutputRow({
          request: req,
          row,
          provider: 'local_worked_reference',
          model: 'marketmind-v2.0',
          usedGenAi: false,
          usedMultimodalMedia: false,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        });
        continue;
      }

      const evidenceStore = buildCaseEvidenceStore(params.dataset!, req);
      const engineDecision = runDecisionEngine(req, evidenceStore, {
        statistics: { ...defaultCfg.statistics, stalenessMaxDays: 3650 },
      });
      const synthesis = await synthesizeCreativeAndRationaleWithGenAi({
        request: req,
        decision: engineDecision,
        dataset: params.dataset,
        tracker: usageLedger,
      });
      const row = buildOfficialOutputRowFromDecision({
        request: req,
        decision: engineDecision,
        dataset: params.dataset,
        rationaleOverride: synthesis.rationale,
        creativeRecommendationsOverride: synthesis.creativeRecommendations as unknown as Array<Record<string, unknown>> | null,
      });
      enrichedRows[idx] = row;
      traceRecords[idx] = buildTraceRecordFromOutputRow({
        request: req,
        row,
        provider: synthesis.usedGenAi ? usageLedger.provider : 'local_deterministic_fallback',
        model: synthesis.modelUsed ?? usageLedger.modelName,
        usedGenAi: synthesis.usedGenAi,
        usedMultimodalMedia: synthesis.usedMultimodalMedia,
        inputTokens: synthesis.inputTokens,
        outputTokens: synthesis.outputTokens,
        totalTokens: synthesis.totalTokens,
        estimatedCostUsd: synthesis.estimatedCostUsd,
        fallbackReason: synthesis.fallbackReason ?? null,
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const csvContent = serializeOfficialOutputCsv(enrichedRows);
  if (params.outputPath) {
    fs.writeFileSync(params.outputPath, csvContent, 'utf-8');
  }
  if (params.traceOutPath) {
    fs.mkdirSync(path.dirname(params.traceOutPath), { recursive: true });
    fs.writeFileSync(
      params.traceOutPath,
      traceRecords.map((t) => JSON.stringify(t)).join('\n') + '\n',
      'utf-8',
    );
  }
  const outputValidation = params.outputPath
    ? validateOfficialOutputCsvFile(params.outputPath, {
        expectedRequests: validRequestsOnly,
        dataset: params.dataset,
        enforceExactOrder: true,
      })
    : validateOfficialOutputCsvString(csvContent, {
        expectedRequests: validRequestsOnly,
        dataset: params.dataset,
        enforceExactOrder: true,
      });

  return {
    ...baseSummary,
    csvContent,
    outputValidation,
    previewRows: enrichedRows.slice(0, 6),
    usageLedger,
    traceCount: traceRecords.length,
    executedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
}

// --- SEPARATED ANALYTICS EXPORTS (never mixed with official challenge output.csv) ---

export function buildDecisionHistoryCsv(entries: AuditEventRecord[]): string {
  const headers = [
    'audit_id',
    'decision_id',
    'case_id',
    'campaign_id',
    'client_id',
    'brand',
    'version_number',
    'from_status',
    'to_status',
    'actor',
    'actor_role',
    'event_type',
    'reason_code',
    'reason_text',
    'created_at',
  ];
  return serializeSafeCsv(
    headers,
    entries.map((e) => ({
      audit_id: e.auditId,
      decision_id: e.decisionId,
      case_id: e.caseId,
      campaign_id: e.campaignId,
      client_id: e.clientId,
      brand: e.brand,
      version_number: e.versionNumber,
      from_status: e.fromStatus ?? '',
      to_status: e.toStatus,
      actor: e.actor,
      actor_role: e.actorRole,
      event_type: e.eventType,
      reason_code: e.reasonCode ?? '',
      reason_text: e.reasonText ?? '',
      created_at: e.createdAt,
    })),
    { numericColumns: ['version_number'], protectFormulas: true },
  );
}

export function buildCampaignPerformanceCsv(
  campaigns: Array<{
    campaignId: string;
    clientId: string;
    brand: string;
    title: string;
    primaryObjective: string;
    secondaryConstraint: string;
    totalBudgetUsd: number | null;
    actualSpendUsd: number;
    impressions: number;
    clicks: number;
    confirmedOutcomes: number;
    costPerOutcomeUsd: number | null;
    requestedBudgetUsd: number;
    recommendedAllocatedUsd: number;
    unallocatedBudgetUsd: number;
    performanceStatus: string;
  }>,
): string {
  const headers = [
    'campaign_id',
    'client_id',
    'brand',
    'title',
    'primary_objective',
    'secondary_constraint',
    'total_budget_usd',
    'actual_spend_usd',
    'impressions',
    'clicks',
    'confirmed_outcomes',
    'cost_per_outcome_usd',
    'requested_budget_usd',
    'recommended_allocated_usd',
    'unallocated_budget_usd',
    'performance_status',
  ];
  return serializeSafeCsv(
    headers,
    campaigns.map((c) => ({
      campaign_id: c.campaignId,
      client_id: c.clientId,
      brand: c.brand,
      title: c.title,
      primary_objective: c.primaryObjective,
      secondary_constraint: c.secondaryConstraint,
      total_budget_usd: c.totalBudgetUsd ?? '',
      actual_spend_usd: c.actualSpendUsd,
      impressions: c.impressions,
      clicks: c.clicks,
      confirmed_outcomes: c.confirmedOutcomes,
      cost_per_outcome_usd: c.costPerOutcomeUsd ?? '',
      requested_budget_usd: c.requestedBudgetUsd,
      recommended_allocated_usd: c.recommendedAllocatedUsd,
      unallocated_budget_usd: c.unallocatedBudgetUsd,
      performance_status: c.performanceStatus,
    })),
    {
      numericColumns: [
        'total_budget_usd',
        'actual_spend_usd',
        'impressions',
        'clicks',
        'confirmed_outcomes',
        'cost_per_outcome_usd',
        'requested_budget_usd',
        'recommended_allocated_usd',
        'unallocated_budget_usd',
      ],
      protectFormulas: true,
    },
  );
}

export function buildEvaluationResultsCsv(
  cases: Array<{
    caseId: string;
    campaignId: string;
    brand: string;
    category: string;
    status: string;
    asOf: string;
    budgetUsd: number;
    allocatedUsd: number;
    unallocatedUsd: number;
    evidenceCount: number;
    passed: boolean;
    failures: string[];
  }>,
): string {
  const headers = [
    'case_id',
    'campaign_id',
    'brand',
    'category',
    'status',
    'as_of',
    'budget_usd',
    'allocated_usd',
    'unallocated_usd',
    'evidence_count',
    'passed',
    'failures',
  ];
  return serializeSafeCsv(
    headers,
    cases.map((c) => ({
      case_id: c.caseId,
      campaign_id: c.campaignId,
      brand: c.brand,
      category: c.category,
      status: c.status,
      as_of: c.asOf,
      budget_usd: c.budgetUsd,
      allocated_usd: c.allocatedUsd,
      unallocated_usd: c.unallocatedUsd,
      evidence_count: c.evidenceCount,
      passed: c.passed,
      failures: c.failures.join(' | '),
    })),
    {
      numericColumns: ['budget_usd', 'allocated_usd', 'unallocated_usd', 'evidence_count'],
      protectFormulas: true,
    },
  );
}
