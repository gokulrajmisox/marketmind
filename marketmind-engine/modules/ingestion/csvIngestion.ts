import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  ComparisonOperator,
  MarketingRequest,
  PrimaryObjective,
  RawMarketingRequestRow,
} from '../domain/types';
import { toMicroUsd } from '../statistics/decimalMath';
import { parseCsvDetailed } from './csvParser';
import { inferClientId, parseInlineFacts } from './requestParser';

export const OFFICIAL_INPUT_CSV_HEADERS = [
  'case_id',
  'campaign_id',
  'question',
  'as_of',
  'decision_deadline',
  'budget_usd',
  'objective',
  'success_event',
  'outcome_value_usd',
  'incentive_cost_usd',
  'secondary_metric',
  'secondary_operator',
  'secondary_limit_pct',
] as const;

const REQUIRED_HEADERS_SET = new Set<string>(OFFICIAL_INPUT_CSV_HEADERS);
const VALID_OBJECTIVES = new Set<PrimaryObjective>([
  'cost_per_outcome',
  'net_value',
  'max_confirmed_outcomes',
]);
const VALID_OPERATORS = new Set<ComparisonOperator>(['<=', '<', '>=', '>', '=']);
const CASE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CsvRowValidationError {
  rowNumber: number;
  caseId: string | null;
  errorCode: string;
  errorMessage: string;
  rawRow: Record<string, string>;
}

export interface IngestedRequestRecord {
  rowNumber: number;
  request: MarketingRequest;
  rawRow: Record<string, string>;
}

export interface CsvIngestionReport {
  batchId: string;
  sourceName: string;
  datasetVersion: string;
  contentSha256: string;
  hadUtf8Bom: boolean;
  headers: string[];
  missingRequiredColumns: string[];
  unexpectedColumns: string[];
  columnOrderMatchesOfficial: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  rejectedRows: number;
  validationErrors: CsvRowValidationError[];
  validRequests: IngestedRequestRecord[];
  processingDurationMs: number;
  status: 'completed' | 'completed_with_errors' | 'failed';
}

function isValidIsoCalendarDate(value: string): boolean {
  const m = value.match(ISO_DATE_RE);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function parseStrictFiniteDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  // Also validate decimal-safe micro-USD parsing
  toMicroUsd(trimmed);
  return num;
}

/**
 * Validates and ingests a marketing_requests CSV string without ever silently discarding
 * malformed or duplicate rows. Preserves every original row for audit traceability.
 */
export function ingestMarketingRequestsCsv(
  csvContent: string,
  options?: { sourceName?: string; datasetVersion?: string; rejectUnexpectedColumns?: boolean },
): CsvIngestionReport {
  const started = Date.now();
  const batchId = `imp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const sourceName = options?.sourceName ?? 'marketing_requests.csv';
  const datasetVersion = options?.datasetVersion ?? 'custom';
  const contentSha256 = crypto.createHash('sha256').update(csvContent, 'utf-8').digest('hex');

  let parsed;
  try {
    parsed = parseCsvDetailed(csvContent);
  } catch (err) {
    return {
      batchId,
      sourceName,
      datasetVersion,
      contentSha256,
      hadUtf8Bom: csvContent.charCodeAt(0) === 0xfeff,
      headers: [],
      missingRequiredColumns: [...OFFICIAL_INPUT_CSV_HEADERS],
      unexpectedColumns: [],
      columnOrderMatchesOfficial: false,
      totalRows: 0,
      validRows: 0,
      invalidRows: 0,
      duplicateRows: 0,
      rejectedRows: 0,
      validationErrors: [
        {
          rowNumber: 1,
          caseId: null,
          errorCode: 'CSV_SYNTAX_ERROR',
          errorMessage: err instanceof Error ? err.message : 'Malformed CSV syntax',
          rawRow: {},
        },
      ],
      validRequests: [],
      processingDurationMs: Date.now() - started,
      status: 'failed',
    };
  }

  const missingRequiredColumns = OFFICIAL_INPUT_CSV_HEADERS.filter((h) => !parsed.headers.includes(h));
  const unexpectedColumns = parsed.headers.filter((h) => !REQUIRED_HEADERS_SET.has(h));
  const columnOrderMatchesOfficial =
    parsed.headers.length === OFFICIAL_INPUT_CSV_HEADERS.length &&
    OFFICIAL_INPUT_CSV_HEADERS.every((h, idx) => parsed.headers[idx] === h);

  const validationErrors: CsvRowValidationError[] = [];
  const validRequests: IngestedRequestRecord[] = [];

  if (missingRequiredColumns.length > 0) {
    validationErrors.push({
      rowNumber: 1,
      caseId: null,
      errorCode: 'MISSING_REQUIRED_COLUMNS',
      errorMessage: `Missing required CSV columns: ${missingRequiredColumns.join(', ')}`,
      rawRow: {},
    });
    return {
      batchId,
      sourceName,
      datasetVersion,
      contentSha256,
      hadUtf8Bom: parsed.hadBom,
      headers: parsed.headers,
      missingRequiredColumns,
      unexpectedColumns,
      columnOrderMatchesOfficial,
      totalRows: parsed.rows.length,
      validRows: 0,
      invalidRows: parsed.rows.length,
      duplicateRows: 0,
      rejectedRows: parsed.rows.length,
      validationErrors,
      validRequests: [],
      processingDurationMs: Date.now() - started,
      status: 'failed',
    };
  }

  if (options?.rejectUnexpectedColumns && unexpectedColumns.length > 0) {
    validationErrors.push({
      rowNumber: 1,
      caseId: null,
      errorCode: 'UNEXPECTED_COLUMNS',
      errorMessage: `Unexpected CSV columns not in official schema: ${unexpectedColumns.join(', ')}`,
      rawRow: {},
    });
  }

  const mismatchByRow = new Map<number, { expected: number; actual: number }>();
  for (const m of parsed.columnCountMismatches) {
    mismatchByRow.set(m.rowNumber, { expected: m.expected, actual: m.actual });
  }

  const seenCaseIds = new Set<string>();
  let duplicateRows = 0;
  let invalidRows = 0;

  for (let i = 0; i < parsed.rows.length; i++) {
    const rowNumber = i + 2; // 1-indexed including header row
    const raw = parsed.rows[i];
    const rowErrors: Array<{ code: string; message: string }> = [];

    const mismatch = mismatchByRow.get(rowNumber);
    if (mismatch) {
      rowErrors.push({
        code: 'COLUMN_COUNT_MISMATCH',
        message: `Row has ${mismatch.actual} columns, expected ${mismatch.expected}.`,
      });
    }

    const caseId = (raw.case_id ?? '').trim();
    const campaignId = (raw.campaign_id ?? '').trim();
    const question = (raw.question ?? '').trim();
    const asOf = (raw.as_of ?? '').trim();
    const decisionDeadline = (raw.decision_deadline ?? '').trim();
    const budgetRaw = (raw.budget_usd ?? '').trim();
    const objective = (raw.objective ?? '').trim() as PrimaryObjective;
    const successEvent = (raw.success_event ?? '').trim();
    const outcomeValueRaw = (raw.outcome_value_usd ?? '').trim();
    const incentiveCostRaw = (raw.incentive_cost_usd ?? '').trim();
    const secondaryMetric = (raw.secondary_metric ?? '').trim();
    const secondaryOperator = (raw.secondary_operator ?? '').trim() as ComparisonOperator;
    const secondaryLimitRaw = (raw.secondary_limit_pct ?? '').trim();

    if (!caseId) {
      rowErrors.push({ code: 'MISSING_CASE_ID', message: 'Missing required case_id.' });
    } else if (!CASE_ID_RE.test(caseId)) {
      rowErrors.push({ code: 'INVALID_CASE_ID', message: `Invalid case_id format "${caseId}".` });
    } else if (seenCaseIds.has(caseId)) {
      duplicateRows++;
      validationErrors.push({
        rowNumber,
        caseId,
        errorCode: 'DUPLICATE_CASE_ID',
        errorMessage: `Duplicate case_id "${caseId}" detected in CSV batch.`,
        rawRow: raw,
      });
      continue;
    }

    if (!campaignId) {
      rowErrors.push({ code: 'MISSING_CAMPAIGN_ID', message: 'Missing required campaign_id.' });
    }
    if (!question) {
      rowErrors.push({ code: 'MISSING_QUESTION', message: 'Missing required question.' });
    }
    if (!isValidIsoCalendarDate(asOf)) {
      rowErrors.push({ code: 'INVALID_AS_OF_DATE', message: `Invalid ISO date as_of "${asOf}".` });
    }
    if (!isValidIsoCalendarDate(decisionDeadline)) {
      rowErrors.push({
        code: 'INVALID_DECISION_DEADLINE',
        message: `Invalid ISO date decision_deadline "${decisionDeadline}".`,
      });
    }
    if (isValidIsoCalendarDate(asOf) && isValidIsoCalendarDate(decisionDeadline) && asOf > decisionDeadline) {
      rowErrors.push({
        code: 'INVERTED_DATE_RANGE',
        message: `as_of (${asOf}) cannot be after decision_deadline (${decisionDeadline}).`,
      });
    }

    const budgetUsd = parseStrictFiniteDecimal(budgetRaw);
    if (budgetUsd === null || budgetUsd < 0) {
      rowErrors.push({
        code: 'INVALID_BUDGET_USD',
        message: `Invalid budget_usd "${budgetRaw}". Must be a finite nonnegative number.`,
      });
    }

    if (!VALID_OBJECTIVES.has(objective)) {
      rowErrors.push({
        code: 'INVALID_OBJECTIVE',
        message: `Unsupported objective "${raw.objective}". Allowed: cost_per_outcome, net_value, max_confirmed_outcomes.`,
      });
    }
    if (!successEvent) {
      rowErrors.push({ code: 'MISSING_SUCCESS_EVENT', message: 'Missing required success_event.' });
    }

    let outcomeValueUsd: number | null = null;
    if (outcomeValueRaw !== '') {
      const parsedVal = parseStrictFiniteDecimal(outcomeValueRaw);
      if (parsedVal === null || parsedVal < 0) {
        rowErrors.push({
          code: 'INVALID_OUTCOME_VALUE_USD',
          message: `Invalid outcome_value_usd "${outcomeValueRaw}".`,
        });
      } else {
        outcomeValueUsd = parsedVal;
      }
    }

    let incentiveCostUsd: number | null = null;
    if (incentiveCostRaw !== '') {
      const parsedVal = parseStrictFiniteDecimal(incentiveCostRaw);
      if (parsedVal === null || parsedVal < 0) {
        rowErrors.push({
          code: 'INVALID_INCENTIVE_COST_USD',
          message: `Invalid incentive_cost_usd "${incentiveCostRaw}".`,
        });
      } else {
        incentiveCostUsd = parsedVal;
      }
    }

    if (!secondaryMetric) {
      rowErrors.push({ code: 'MISSING_SECONDARY_METRIC', message: 'Missing required secondary_metric.' });
    }
    if (!VALID_OPERATORS.has(secondaryOperator)) {
      rowErrors.push({
        code: 'INVALID_SECONDARY_OPERATOR',
        message: `Unsupported secondary_operator "${raw.secondary_operator}".`,
      });
    }

    const secondaryLimitPct = parseStrictFiniteDecimal(secondaryLimitRaw);
    if (secondaryLimitPct === null || secondaryLimitPct < 0 || secondaryLimitPct > 100) {
      rowErrors.push({
        code: 'INVALID_SECONDARY_LIMIT_PCT',
        message: `Invalid secondary_limit_pct "${secondaryLimitRaw}". Must be within [0, 100].`,
      });
    }

    if (rowErrors.length > 0) {
      invalidRows++;
      for (const re of rowErrors) {
        validationErrors.push({
          rowNumber,
          caseId: caseId || null,
          errorCode: re.code,
          errorMessage: re.message,
          rawRow: raw,
        });
      }
      continue;
    }

    seenCaseIds.add(caseId);
    const parsedRequest: MarketingRequest = {
      caseId,
      clientId: inferClientId(campaignId),
      campaignId,
      question,
      asOf,
      decisionDeadline,
      budgetUsd: budgetUsd as number,
      objective,
      successEvent,
      outcomeValueUsd,
      incentiveCostUsd,
      secondaryMetric,
      secondaryOperator,
      secondaryLimitPct: secondaryLimitPct as number,
      inlineFacts: parseInlineFacts(question),
    };

    validRequests.push({
      rowNumber,
      request: parsedRequest,
      rawRow: raw as unknown as Record<string, string> & RawMarketingRequestRow,
    });
  }

  const rejectedRows = invalidRows + duplicateRows;
  const status: CsvIngestionReport['status'] =
    validRequests.length === 0 && parsed.rows.length > 0
      ? 'failed'
      : rejectedRows > 0 || (options?.rejectUnexpectedColumns && unexpectedColumns.length > 0)
        ? 'completed_with_errors'
        : 'completed';

  return {
    batchId,
    sourceName,
    datasetVersion,
    contentSha256,
    hadUtf8Bom: parsed.hadBom,
    headers: parsed.headers,
    missingRequiredColumns,
    unexpectedColumns,
    columnOrderMatchesOfficial,
    totalRows: parsed.rows.length,
    validRows: validRequests.length,
    invalidRows,
    duplicateRows,
    rejectedRows,
    validationErrors,
    validRequests,
    processingDurationMs: Date.now() - started,
    status,
  };
}

export function ingestMarketingRequestsCsvFile(
  filePath: string,
  options?: { datasetVersion?: string; rejectUnexpectedColumns?: boolean },
): CsvIngestionReport {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return ingestMarketingRequestsCsv(raw, {
    sourceName: filePath,
    datasetVersion: options?.datasetVersion ?? 'challenge_file',
    rejectUnexpectedColumns: options?.rejectUnexpectedColumns,
  });
}
