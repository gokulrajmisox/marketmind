import fs from 'node:fs';
import { MarketingRequest, StructuredDecision } from '../domain/types';
import { parseCsv, serializeCsv } from '../ingestion/csvParser';
import { roundTo } from '../statistics/mathUtils';

export const OUTPUT_CSV_HEADERS = [
  'case_id',
  'campaign_id',
  'as_of',
  'decision_deadline',
  'budget_usd',
  'objective',
  'success_event',
  'secondary_metric',
  'secondary_operator',
  'secondary_limit_pct',
  'action',
  'total_allocated_usd',
  'unallocated_usd',
  'allocations_json',
  'reliability_score',
  'reliability_band',
  'abstained',
  'evidence_state',
  'abstention_reasons',
  'validation_passed',
  'decision_hash',
  'summary',
] as const;

export interface CsvValidationReport {
  valid: boolean;
  rowCount: number;
  expectedCaseCount: number | null;
  missingCaseIds: string[];
  duplicateCaseIds: string[];
  missingRequiredCells: string[];
  numericErrors: string[];
  budgetReconciliationErrors: string[];
  jsonParseErrors: string[];
}

export function decisionsToCsvString(decisions: StructuredDecision[]): string {
  const rows = decisions.map((d) => ({
    case_id: d.caseId,
    campaign_id: d.campaignId,
    as_of: d.asOf,
    decision_deadline: d.decisionDeadline,
    budget_usd: roundTo(d.budgetUsd, 2),
    objective: d.objective,
    success_event: d.successEvent,
    secondary_metric: d.secondaryConstraint.metric,
    secondary_operator: d.secondaryConstraint.operator,
    secondary_limit_pct: d.secondaryConstraint.limitPct,
    action: d.action,
    total_allocated_usd: roundTo(d.totalAllocatedUsd, 2),
    unallocated_usd: roundTo(d.unallocatedUsd, 2),
    allocations_json: JSON.stringify(
      d.allocations.map((a) => ({
        option_id: a.optionId,
        ad_id: a.adId,
        creative_id: a.creativeId,
        market: a.market,
        allocated_usd: a.allocatedUsd,
        estimated_outcomes: a.estimatedOutcomes,
        constraint_status: a.constraintStatus,
      })),
    ),
    reliability_score: d.reliabilityScore,
    reliability_band: d.reliabilityBand,
    abstained: d.abstention.abstained,
    evidence_state: d.abstention.evidenceState,
    abstention_reasons: d.abstention.reasons.join(' | '),
    validation_passed: d.independentValidation.passed,
    decision_hash: d.reproducibility.decisionHash,
    summary: d.explanation.summary,
  }));

  return serializeCsv([...OUTPUT_CSV_HEADERS], rows);
}

export function exportDecisionsToCsvFile(decisions: StructuredDecision[], outputPath: string): CsvValidationReport {
  const csv = decisionsToCsvString(decisions);
  fs.writeFileSync(outputPath, csv, 'utf-8');
  return validateExportedCsvFile(outputPath);
}

/**
 * Re-opens and parses the generated CSV file to verify schema, case coverage,
 * duplicate IDs, missing values, numeric validity, JSON integrity, and budget reconciliation.
 */
export function validateExportedCsvFile(
  csvPath: string,
  expectedRequests?: MarketingRequest[],
): CsvValidationReport {
  const raw = fs.readFileSync(csvPath, 'utf-8');
  return validateExportedCsvString(raw, expectedRequests);
}

export function validateExportedCsvString(
  csvContent: string,
  expectedRequests?: MarketingRequest[],
): CsvValidationReport {
  const { headers, rows } = parseCsv(csvContent);

  const missingRequiredCells: string[] = [];
  const duplicateCaseIds: string[] = [];
  const numericErrors: string[] = [];
  const budgetReconciliationErrors: string[] = [];
  const jsonParseErrors: string[] = [];

  for (const requiredHeader of OUTPUT_CSV_HEADERS) {
    if (!headers.includes(requiredHeader)) {
      missingRequiredCells.push(`Missing header column: ${requiredHeader}`);
    }
  }

  const seenCaseIds = new Set<string>();
  const requiredNonEmpty = [
    'case_id',
    'campaign_id',
    'as_of',
    'decision_deadline',
    'budget_usd',
    'objective',
    'success_event',
    'secondary_metric',
    'secondary_operator',
    'secondary_limit_pct',
    'action',
    'total_allocated_usd',
    'unallocated_usd',
    'allocations_json',
    'reliability_score',
    'reliability_band',
    'abstained',
    'evidence_state',
    'validation_passed',
    'decision_hash',
    'summary',
  ];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const cid = (r.case_id ?? '').trim();
    if (seenCaseIds.has(cid)) {
      duplicateCaseIds.push(cid);
    } else if (cid) {
      seenCaseIds.add(cid);
    }

    for (const col of requiredNonEmpty) {
      if (!r[col] || r[col].trim() === '') {
        missingRequiredCells.push(`Row ${i + 1} (${cid || 'unknown'}): empty required column "${col}"`);
      }
    }

    const budget = Number(r.budget_usd);
    const alloc = Number(r.total_allocated_usd);
    const unalloc = Number(r.unallocated_usd);
    const rel = Number(r.reliability_score);
    const limitPct = Number(r.secondary_limit_pct);

    if (!Number.isFinite(budget) || budget < 0) numericErrors.push(`${cid}: invalid budget_usd=${r.budget_usd}`);
    if (!Number.isFinite(alloc) || alloc < 0) numericErrors.push(`${cid}: invalid total_allocated_usd=${r.total_allocated_usd}`);
    if (!Number.isFinite(unalloc) || unalloc < 0) numericErrors.push(`${cid}: invalid unallocated_usd=${r.unallocated_usd}`);
    if (!Number.isFinite(rel) || rel < 0 || rel > 1) numericErrors.push(`${cid}: invalid reliability_score=${r.reliability_score}`);
    if (!Number.isFinite(limitPct) || limitPct < 0 || limitPct > 100) numericErrors.push(`${cid}: invalid secondary_limit_pct=${r.secondary_limit_pct}`);

    if (Number.isFinite(budget) && Number.isFinite(alloc) && Number.isFinite(unalloc)) {
      if (Math.abs(alloc + unalloc - budget) > 0.01) {
        budgetReconciliationErrors.push(
          `${cid}: allocated (${alloc}) + unallocated (${unalloc}) != budget (${budget})`,
        );
      }
    }

    try {
      const parsed = JSON.parse(r.allocations_json || '[]') as Array<{ allocated_usd?: number }>;
      if (!Array.isArray(parsed)) {
        jsonParseErrors.push(`${cid}: allocations_json is not a JSON array`);
      } else {
        const sumItems = roundTo(
          parsed.reduce((s, item) => s + Number(item.allocated_usd ?? 0), 0),
          2,
        );
        if (Number.isFinite(alloc) && Math.abs(sumItems - alloc) > 0.01) {
          budgetReconciliationErrors.push(
            `${cid}: sum(allocations_json.allocated_usd)=${sumItems} != total_allocated_usd=${alloc}`,
          );
        }
      }
    } catch {
      jsonParseErrors.push(`${cid}: malformed allocations_json`);
    }
  }

  const missingCaseIds: string[] = [];
  if (expectedRequests) {
    for (const req of expectedRequests) {
      if (!seenCaseIds.has(req.caseId)) {
        missingCaseIds.push(req.caseId);
      }
    }
  }

  const valid =
    missingCaseIds.length === 0 &&
    duplicateCaseIds.length === 0 &&
    missingRequiredCells.length === 0 &&
    numericErrors.length === 0 &&
    budgetReconciliationErrors.length === 0 &&
    jsonParseErrors.length === 0;

  return {
    valid,
    rowCount: rows.length,
    expectedCaseCount: expectedRequests ? expectedRequests.length : null,
    missingCaseIds,
    duplicateCaseIds,
    missingRequiredCells,
    numericErrors,
    budgetReconciliationErrors,
    jsonParseErrors,
  };
}
