/**
 * Decimal-safe monetary arithmetic using exact integer micro-dollars (1 USD = 10,000 micro-USD,
 * matching PostgreSQL NUMERIC(14, 4)). Eliminates IEEE-754 floating-point drift in financial
 * reconciliation and budget constraint checks.
 */

export const MICRO_USD_SCALE = 10_000n;
export const MICRO_USD_SCALE_NUM = 10_000;

const DECIMAL_STR_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a number or decimal string into exact integer micro-USD (1e-4 USD).
 * Throws if the input is NaN, Infinity, or not a valid decimal representation.
 */
export function toMicroUsd(value: number | string): bigint {
  let normalized: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid monetary value: ${value}`);
    }
    // Use 6 decimal places then round half-up to 4 decimal places (micro-USD)
    normalized = value.toFixed(6);
  } else {
    normalized = value.trim();
    if (!normalized) {
      throw new Error('Empty monetary value');
    }
    if (!DECIMAL_STR_RE.test(normalized)) {
      const parsed = Number(normalized);
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid monetary string: "${value}"`);
      }
      normalized = parsed.toFixed(6);
    }
  }

  const m = normalized.match(DECIMAL_STR_RE);
  if (!m) {
    throw new Error(`Invalid monetary format: "${value}"`);
  }

  const sign = m[1] === '-' ? -1n : 1n;
  const intPart = BigInt(m[2]);
  const fracRaw = m[3] ?? '';

  // Round half-away-from-zero at the 4th decimal digit
  const padded = fracRaw.padEnd(5, '0');
  const firstFour = BigInt(padded.slice(0, 4));
  const fifthDigit = Number(padded[4] ?? '0');
  const roundedFrac = fifthDigit >= 5 ? firstFour + 1n : firstFour;

  return sign * (intPart * MICRO_USD_SCALE + roundedFrac);
}

/**
 * Converts exact micro-USD back to a clean JS number rounded to up to 4 decimals (default 2).
 */
export function fromMicroUsd(micro: bigint, decimals = 2): number {
  const sign = micro < 0n ? -1 : 1;
  const abs = micro < 0n ? -micro : micro;
  const scaled = Number(abs) / MICRO_USD_SCALE_NUM;
  const factor = 10 ** decimals;
  return sign * (Math.round(scaled * factor) / factor);
}

/**
 * Formats micro-USD into a canonical numeric string suitable for CSV export (no currency symbol,
 * strips unnecessary trailing fractional zeros while preserving exact precision up to 4 decimals).
 */
export function formatMicroUsdCsv(micro: bigint): string {
  const sign = micro < 0n ? '-' : '';
  const abs = micro < 0n ? -micro : micro;
  const whole = abs / MICRO_USD_SCALE;
  const frac = abs % MICRO_USD_SCALE;
  if (frac === 0n) {
    return `${sign}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(4, '0').replace(/0+$/, '');
  return `${sign}${whole.toString()}.${fracStr}`;
}

export function sumMicroUsd(values: Array<number | string | bigint>): bigint {
  let total = 0n;
  for (const v of values) {
    total += typeof v === 'bigint' ? v : toMicroUsd(v);
  }
  return total;
}

export interface BudgetReconciliationResult {
  reconciled: boolean;
  budgetMicroUsd: bigint;
  allocatedMicroUsd: bigint;
  unallocatedMicroUsd: bigint;
  discrepancyMicroUsd: bigint;
  allocatedUsd: number;
  unallocatedUsd: number;
  budgetUsd: number;
  exceedsBudget: boolean;
  hasNegativeAllocation: boolean;
}

/**
 * Independently reconciles allocations + unallocated against total budget using exact
 * integer micro-USD arithmetic. Tolerance defaults to 0 micro-USD (exact), or optional
 * maxToleranceMicroUsd (e.g. 100n = $0.01 for cent-rounded challenge outputs).
 */
export function reconcileBudgetExact(params: {
  budgetUsd: number | string;
  allocationsUsd: Array<number | string>;
  unallocatedUsd: number | string;
  maxToleranceMicroUsd?: bigint;
}): BudgetReconciliationResult {
  const tolerance = params.maxToleranceMicroUsd ?? 0n;
  const budgetMicroUsd = toMicroUsd(params.budgetUsd);
  let allocatedMicroUsd = 0n;
  let hasNegativeAllocation = false;

  for (const item of params.allocationsUsd) {
    const m = toMicroUsd(item);
    if (m < 0n) hasNegativeAllocation = true;
    allocatedMicroUsd += m;
  }

  const unallocatedMicroUsd = toMicroUsd(params.unallocatedUsd);
  if (unallocatedMicroUsd < 0n) hasNegativeAllocation = true;

  const discrepancyMicroUsd = allocatedMicroUsd + unallocatedMicroUsd - budgetMicroUsd;
  const absDiff = discrepancyMicroUsd < 0n ? -discrepancyMicroUsd : discrepancyMicroUsd;
  const exceedsBudget = allocatedMicroUsd > budgetMicroUsd + tolerance;

  const reconciled =
    !hasNegativeAllocation &&
    !exceedsBudget &&
    budgetMicroUsd >= 0n &&
    absDiff <= tolerance;

  return {
    reconciled,
    budgetMicroUsd,
    allocatedMicroUsd,
    unallocatedMicroUsd,
    discrepancyMicroUsd,
    allocatedUsd: fromMicroUsd(allocatedMicroUsd, 4),
    unallocatedUsd: fromMicroUsd(unallocatedMicroUsd, 4),
    budgetUsd: fromMicroUsd(budgetMicroUsd, 4),
    exceedsBudget,
    hasNegativeAllocation,
  };
}
