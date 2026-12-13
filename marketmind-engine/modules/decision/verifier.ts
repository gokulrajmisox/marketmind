import {
  BudgetAllocationItem,
  IndependentValidationReport,
  MarketingRequest,
  NormalizedPerformanceRecord,
  OptionEvaluation,
} from '../domain/types';
import {
  hasHighConfidenceCandidatePeer,
  isConstraintAllocationPermitted,
  resolveActiveSharedCaps,
} from '../constraints/constraintEngine';
import { roundTo } from '../statistics/mathUtils';

/**
 * STAGE 8: Independent Post-Optimization Verifier.
 * Audits the proposed allocation independently of the optimizer for budget reconciliation,
 * hard secondary constraint compliance, ad/market/shared caps, unsupported options,
 * and temporal leakage.
 */
export function verifyDecisionIndependently(params: {
  request: MarketingRequest;
  allocations: BudgetAllocationItem[];
  unallocatedUsd: number;
  evaluations: OptionEvaluation[];
  normalizedRecords: NormalizedPerformanceRecord[];
  minSampleSize?: number;
}): IndependentValidationReport {
  const {
    request,
    allocations,
    unallocatedUsd,
    evaluations,
    normalizedRecords,
    minSampleSize = 10,
  } = params;
  const hasHalfConfidencePeer = hasHighConfidenceCandidatePeer(evaluations);

  const budgetViolations: string[] = [];
  const constraintViolations: string[] = [];
  const capViolations: string[] = [];
  const unsupportedOptionViolations: string[] = [];
  const temporalLeakageViolations: string[] = [];

  const evalByOption = new Map<string, OptionEvaluation>();
  for (const ev of evaluations) {
    evalByOption.set(ev.optionId, ev);
  }
  const recById = new Map<string, NormalizedPerformanceRecord>();
  for (const rec of normalizedRecords) {
    recById.set(rec.recordId, rec);
  }

  let totalAllocated = 0;
  const marketTotals = new Map<string, number>();
  const adTotals = new Map<string, number>();

  for (const item of allocations) {
    if (!Number.isFinite(item.allocatedUsd) || item.allocatedUsd < 0) {
      budgetViolations.push(`Invalid negative or non-finite allocation on ${item.optionId}: ${item.allocatedUsd}`);
      continue;
    }
    totalAllocated += item.allocatedUsd;
    marketTotals.set(item.market, (marketTotals.get(item.market) ?? 0) + item.allocatedUsd);
    adTotals.set(item.adId, (adTotals.get(item.adId) ?? 0) + item.allocatedUsd);

    const ev = evalByOption.get(item.optionId);
    if (!ev) {
      // Allow verified inline fixed-bundle options ONLY when explicitly backed by inline option IDs
      const isInlineFixed = request.inlineFacts.fixedBookingOptions.some((o) => o.optionId === item.optionId);
      if (!isInlineFixed) {
        unsupportedOptionViolations.push(`Allocated $${item.allocatedUsd} to unknown/unsupported option ${item.optionId}.`);
      }
      continue;
    }

    if (!ev.eligibleForAllocation) {
      unsupportedOptionViolations.push(
        `Allocated $${item.allocatedUsd} to ineligible option ${item.optionId} (${ev.ineligibilityReasons.join('; ')}).`,
      );
    }

    if (
      !isConstraintAllocationPermitted(
        ev.constraintCheck,
        ev.secondaryMetric.denominator,
        hasHalfConfidencePeer,
        minSampleSize,
      )
    ) {
      constraintViolations.push(
        `Hard secondary constraint failed on allocated option ${item.optionId}: feasibilityClass=${ev.constraintCheck.feasibilityClass}, verdict=${ev.constraintCheck.verdict}.`,
      );
    }

    if (ev.adCapUsd !== null && item.allocatedUsd > ev.adCapUsd + 0.01) {
      capViolations.push(
        `Allocation $${item.allocatedUsd} on ${item.optionId} exceeds ad cap $${ev.adCapUsd}.`,
      );
    }

    if (ev.marketCapUsd !== null) {
      const mTotal = marketTotals.get(item.market) ?? 0;
      if (mTotal > ev.marketCapUsd + 0.01) {
        capViolations.push(
          `Market allocation $${roundTo(mTotal, 2)} in ${item.market} exceeds market cap $${ev.marketCapUsd}.`,
        );
      }
    }

    // Temporal anti-leakage audit on all backing records
    for (const rid of ev.recordIds) {
      const rec = recById.get(rid);
      if (rec && (rec.reportingEnd > request.asOf || rec.settledAt > request.asOf)) {
        temporalLeakageViolations.push(
          `Temporal leakage: record ${rid} (end=${rec.reportingEnd}, settled=${rec.settledAt}) is after as_of=${request.asOf}.`,
        );
      }
    }
  }

  // Verify active effective-date shared caps
  const activeSharedCaps = resolveActiveSharedCaps(request.inlineFacts.datedSharedCaps, request.asOf);
  for (const sc of activeSharedCaps) {
    const combined = sc.adIds.reduce((s, id) => s + (adTotals.get(id) ?? 0), 0);
    if (combined > sc.capUsd + 0.01) {
      capViolations.push(
        `Combined allocation $${roundTo(combined, 2)} across [${sc.adIds.join(', ')}] exceeds effective shared cap $${sc.capUsd} (effective ${sc.effectiveDate}).`,
      );
    }
  }

  totalAllocated = roundTo(totalAllocated, 2);
  const roundedUnallocated = roundTo(unallocatedUsd, 2);

  if (totalAllocated > request.budgetUsd + 0.01) {
    budgetViolations.push(
      `Total allocation $${totalAllocated} exceeds available budget $${request.budgetUsd}.`,
    );
  }
  if (!Number.isFinite(roundedUnallocated) || roundedUnallocated < -0.01) {
    budgetViolations.push(`Invalid unallocated budget: ${roundedUnallocated}.`);
  }
  const budgetReconciled = Math.abs(totalAllocated + roundedUnallocated - request.budgetUsd) <= 0.01;
  if (!budgetReconciled) {
    budgetViolations.push(
      `Budget reconciliation mismatch: allocated ($${totalAllocated}) + unallocated ($${roundedUnallocated}) != budget ($${request.budgetUsd}).`,
    );
  }

  const passed =
    budgetViolations.length === 0 &&
    constraintViolations.length === 0 &&
    capViolations.length === 0 &&
    unsupportedOptionViolations.length === 0 &&
    temporalLeakageViolations.length === 0;

  return {
    passed,
    totalAllocatedUsd: totalAllocated,
    unallocatedUsd: roundedUnallocated,
    budgetReconciled,
    budgetViolations,
    constraintViolations,
    capViolations,
    unsupportedOptionViolations,
    temporalLeakageViolations,
  };
}
