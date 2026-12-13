/**
 * RFC-4180 compliant CSV parser and serializer with UTF-8 BOM handling,
 * column-count diagnostics, and spreadsheet formula-injection protection.
 */

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;
const STRICT_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;

export interface ParsedCsvDetailed {
  headers: string[];
  rows: Record<string, string>[];
  rawRecords: string[][];
  hadBom: boolean;
  columnCountMismatches: Array<{ rowNumber: number; expected: number; actual: number }>;
}

export function parseCsvDetailed(content: string): ParsedCsvDetailed {
  const hadBom = content.charCodeAt(0) === 0xfeff;
  const cleaned = hadBom ? content.slice(1) : content;
  const records: string[][] = [];
  let currentRecord: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < cleaned.length && cleaned[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRecord.push(currentField);
        currentField = '';
      } else if (ch === '\r') {
        if (i + 1 < cleaned.length && cleaned[i + 1] === '\n') {
          i++;
        }
        currentRecord.push(currentField);
        records.push(currentRecord);
        currentRecord = [];
        currentField = '';
      } else if (ch === '\n') {
        currentRecord.push(currentField);
        records.push(currentRecord);
        currentRecord = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unterminated quoted field.');
  }

  if (currentField.length > 0 || currentRecord.length > 0) {
    currentRecord.push(currentField);
    records.push(currentRecord);
  }

  const nonEmpty = records.filter((rec) => rec.length > 1 || (rec.length === 1 && rec[0].trim() !== ''));
  if (nonEmpty.length === 0) {
    return { headers: [], rows: [], rawRecords: [], hadBom, columnCountMismatches: [] };
  }

  const headers = nonEmpty[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  const rawRecords: string[][] = [];
  const columnCountMismatches: Array<{ rowNumber: number; expected: number; actual: number }> = [];

  for (let r = 1; r < nonEmpty.length; r++) {
    const rec = nonEmpty[r];
    if (rec.length !== headers.length) {
      columnCountMismatches.push({
        rowNumber: r + 1,
        expected: headers.length,
        actual: rec.length,
      });
    }
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = rec[c] ?? '';
    }
    rows.push(obj);
    rawRecords.push(rec);
  }

  return { headers, rows, rawRecords, hadBom, columnCountMismatches };
}

export function parseCsv(content: string): { headers: string[]; rows: Record<string, string>[] } {
  const parsed = parseCsvDetailed(content);
  return { headers: parsed.headers, rows: parsed.rows };
}

/**
 * Neutralizes spreadsheet formula injection on untrusted textual cells starting with
 * =, +, -, @, TAB, or CR (even after leading whitespace) without altering legitimate numeric columns.
 */
export function sanitizeSpreadsheetTextCell(value: string): string {
  if (!value) return value;
  if (FORMULA_TRIGGER_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface SafeCsvSerializeOptions {
  /** Column names whose values are strictly numeric and must not receive formula-escape prefixes */
  numericColumns?: Iterable<string>;
  /** Column names whose values are JSON arrays/objects and must remain valid JSON */
  jsonColumns?: Iterable<string>;
  /** Whether to neutralize formula injection prefixes on textual cells (default: true) */
  protectFormulas?: boolean;
}

export function serializeSafeCsv(
  headers: string[],
  rows: Array<Record<string, string | number | boolean | null | undefined>>,
  options?: SafeCsvSerializeOptions,
): string {
  const numericSet = new Set(options?.numericColumns ?? []);
  const jsonSet = new Set(options?.jsonColumns ?? []);
  const protect = options?.protectFormulas !== false;

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    const line = headers
      .map((header) => {
        const val = row[header];
        if (val === null || val === undefined) return '';
        if (typeof val === 'number' || typeof val === 'boolean') {
          return escapeCsvCell(val);
        }
        const str = String(val);
        if (numericSet.has(header)) {
          // Never corrupt valid numeric values
          if (STRICT_NUMBER_RE.test(str.trim())) {
            return escapeCsvCell(str.trim());
          }
          return escapeCsvCell(protect ? sanitizeSpreadsheetTextCell(str) : str);
        }
        if (jsonSet.has(header)) {
          // Valid JSON arrays/objects begin with '[' or '{' and never trigger spreadsheet formulas
          const trimmed = str.trim();
          if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
            return escapeCsvCell(str);
          }
          return escapeCsvCell(protect ? sanitizeSpreadsheetTextCell(str) : str);
        }
        return escapeCsvCell(protect ? sanitizeSpreadsheetTextCell(str) : str);
      })
      .join(',');
    lines.push(line);
  }
  return `${lines.join('\n')}\n`;
}

export function serializeCsv(
  headers: string[],
  rows: Array<Record<string, string | number | boolean | null | undefined>>,
): string {
  return serializeSafeCsv(headers, rows, { protectFormulas: false });
}
