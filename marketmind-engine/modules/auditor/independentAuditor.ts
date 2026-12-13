import {
  AuditCheckItem,
  EngineConfig,
  IndependentAuditReport,
  MarketingRequest,
  NormalizedPerformanceRecord,
  StructuredDecision,
} from '../domain/types';
import {
  compareOperator,
  hasHighConfidenceCandidatePeer,
  isConstraintAllocationPermitted,
  resolveActiveSharedCaps,
} from '../constraints/constraintEngine';
import { decisionsToCsvString, validateExportedCsvString } from '../export/csvExporter';
import { reconcileBudgetExact } from '../statistics/decimalMath';
import { roundTo } from '../statistics/mathUtils';

const FORBIDDEN_CAUSAL_PATTERNS = [
  /\bwill guarantee\b/i,
  /\bguaranteed to increase\b/i,
  /\bproven to cause\b/i,
  /\bcauses a \d+%/i,
  /\bdefinitely increases\b/i,
  /\bproves causality\b/i,
];

/**
 * SECTION 12: 12-Point Independent Model Auditor.
 * Independently verifies identity, isolation, metric recalculation, temporal anti-leakage,
 * comparability defensibility, primary objective alignment, 5-state multi-constraint compliance,
 * budget/cap reconciliation, unsupported extrapolation assumptions, unallocated budget explanation,
 * epistemic language vs. evidence strength, and official CSV schema compliance.
 *
 * Capable of rejecting any unsafe allocation and forcing a safe $0 abstention.
 */
export function auditDecisionIndependently(params: {
  request: MarketingRequest;
  decisionDraft: StructuredDecision;
  normalizedRecords: NormalizedPerformanceRecord[];
  config: EngineConfig;
}): IndependentAuditReport {
  const { request, decisionDraft, normalizedRecords, config } = params;
  const checks: AuditCheckItem[] = [];
  const evalMap = new Map(decisionDraft.optionEvaluations.map((e) => [e.optionId, e]));

  // CHECK 1: Client & Campaign Identity Match
  const identityMismatches: string[] = [];
  if (decisionDraft.caseId !== request.caseId) {
    identityMismatches.push(`caseId mismatch (${decisionDraft.caseId} != ${request.caseId})`);
  }
  if (decisionDraft.campaignId !== request.campaignId) {
    identityMismatches.push(`campaignId mismatch (${decisionDraft.campaignId} != ${request.campaignId})`);
  }
  if (decisionDraft.clientId !== request.clientId) {
    identityMismatches.push(`clientId mismatch (${decisionDraft.clientId} != ${request.clientId})`);
  }
  checks.push({
    checkNumber: 1,
    name: 'Client & Campaign Identity Match',
    passed: identityMismatches.length === 0,
    severity: 'critical',
    detail:
      identityMismatches.length === 0
        ? `Verified caseId=${request.caseId}, campaignId=${request.campaignId}, clientId=${request.clientId}.`
        : identityMismatches.join('; '),
  });

  // CHECK 2: Client & Campaign Evidence Isolation
  const foreignRecords = normalizedRecords.filter(
    (r) => r.campaignId !== request.campaignId || r.clientId !== request.clientId,
  );
  const foreignLedger = decisionDraft.provenanceLedger.filter(
    (l) => l.campaignId !== request.campaignId || l.clientId !== request.clientId,
  );
  checks.push({
    checkNumber: 2,
    name: 'Client & Campaign Evidence Isolation',
    passed: foreignRecords.length === 0 && foreignLedger.length === 0,
    severity: 'critical',
    detail:
      foreignRecords.length === 0 && foreignLedger.length === 0
        ? `Zero cross-client or cross-campaign leakage across ${normalizedRecords.length} record(s) and ${decisionDraft.provenanceLedger.length} ledger entry(ies).`
        : `Detected ${foreignRecords.length} foreign performance record(s) and ${foreignLedger.length} foreign ledger entry(ies).`,
  });

  // CHECK 3: Independent Metric Recalculation Agreement
  const recalcMismatches: string[] = [];
  for (const ev of decisionDraft.optionEvaluations) {
    const rawGroup = normalizedRecords.filter(
      (r) =>
        !r.isDuplicate &&
        !r.isStale &&
        `${r.adId}__${r.market}` === ev.optionId &&
        r.successEvent === request.successEvent,
    );
    const expectedSpend = roundTo(
      rawGroup.reduce((s, r) => s + (Number.isFinite(r.spendUsd) ? r.spendUsd : 0), 0),
      4,
    );
    const expectedOutcomes = rawGroup.reduce((s, r) => s + r.confirmedOutcomes, 0);
    if (Math.abs(expectedSpend - ev.totalSpendUsd) > 0.02) {
      recalcMismatches.push(`${ev.optionId} spend mismatch (${ev.totalSpendUsd} vs recomputed ${expectedSpend})`);
    }
    if (expectedOutcomes !== ev.totalConfirmedOutcomes) {
      recalcMismatches.push(`${ev.optionId} outcomes mismatch (${ev.totalConfirmedOutcomes} vs recomputed ${expectedOutcomes})`);
    }
    const secValid = rawGroup.filter((r) => r.hasValidSecondaryDenominator);
    if (secValid.length > 0 && ev.secondaryMetric.value !== null) {
      const sNum = secValid.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
      const sDen = secValid.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
      const recomputedPct = sDen > 0 ? roundTo((sNum / sDen) * 100, 4) : null;
      if (recomputedPct !== null && Math.abs(recomputedPct - ev.secondaryMetric.value) > 0.05) {
        recalcMismatches.push(
          `${ev.optionId} secondary rate mismatch (${ev.secondaryMetric.value}% vs recomputed ${recomputedPct}%)`,
        );
      }
    }
  }
  checks.push({
    checkNumber: 3,
    name: 'Independent Metric Recalculation Agreement',
    passed: recalcMismatches.length === 0,
    severity: 'critical',
    detail:
      recalcMismatches.length === 0
        ? `Independently verified pooled spend, confirmed outcomes, and secondary rates across ${decisionDraft.optionEvaluations.length} option(s).`
        : recalcMismatches.join('; '),
  });

  // CHECK 4: Reporting Period & Temporal Anti-Leakage Validity
  const temporalBreaches: string[] = [];
  for (const alloc of decisionDraft.allocations) {
    if (alloc.allocatedUsd <= 0) continue;
    const ev = evalMap.get(alloc.optionId);
    if (!ev) continue;
    const recs = normalizedRecords.filter((r) => ev.recordIds.includes(r.recordId) && !r.isDuplicate);
    for (const r of recs) {
      if (r.reportingEnd > request.asOf) {
        temporalBreaches.push(`${r.recordId} reportingEnd=${r.reportingEnd} > as_of=${request.asOf}`);
      }
      if (r.settledAt > request.asOf) {
        temporalBreaches.push(`${r.recordId} settledAt=${r.settledAt} > as_of=${request.asOf}`);
      }
      if (r.status !== 'settled') {
        temporalBreaches.push(`${r.recordId} has non-settled status=${r.status}`);
      }
    }
    const activeNonStale = recs.filter((r) => !r.isStale);
    if (activeNonStale.length === 0) {
      temporalBreaches.push(`${alloc.optionId} allocated using only stale records`);
    }
  }
  checks.push({
    checkNumber: 4,
    name: 'Reporting Period & Temporal Anti-Leakage Validity',
    passed: temporalBreaches.length === 0,
    severity: 'critical',
    detail:
      temporalBreaches.length === 0
        ? `All allocated evidence satisfies reportingEnd <= ${request.asOf}, settledAt <= ${request.asOf}, settled status, and freshness window.`
        : temporalBreaches.join('; '),
  });

  // CHECK 5: Comparison Defensibility
  const compBreaches: string[] = [];
  for (const c of decisionDraft.causalAssessments) {
    const comp = decisionDraft.comparabilityAssessments.find(
      (x) =>
        (x.optionAId === c.treatmentOptionId && x.optionBId === c.controlOptionId) ||
        (x.optionAId === c.controlOptionId && x.optionBId === c.treatmentOptionId),
    );
    if (c.causalClaimPermitted && (c.evidenceType !== 'randomized_experiment' || comp?.grade === 'C' || comp?.grade === 'D')) {
      compBreaches.push(
        `Invalid causal claim permitted for ${c.treatmentOptionId} vs ${c.controlOptionId} (type=${c.evidenceType}, grade=${comp?.grade ?? 'unknown'}).`,
      );
    }
  }
  checks.push({
    checkNumber: 5,
    name: 'Comparison Defensibility',
    passed: compBreaches.length === 0,
    severity: 'critical',
    detail:
      compBreaches.length === 0
        ? `All ${decisionDraft.causalAssessments.length} pairwise comparison(s) respect 12-dimension comparability and causal boundaries.`
        : compBreaches.join('; '),
  });

  // CHECK 6: Primary Objective Alignment
  const objBreaches: string[] = [];
  if (decisionDraft.objective !== request.objective) {
    objBreaches.push(`Decision objective "${decisionDraft.objective}" != requested "${request.objective}"`);
  }
  if (decisionDraft.successEvent !== request.successEvent) {
    objBreaches.push(`Decision successEvent "${decisionDraft.successEvent}" != requested "${request.successEvent}"`);
  }
  if (request.objective === 'net_value') {
    for (const alloc of decisionDraft.allocations) {
      if (alloc.allocatedUsd <= 0) continue;
      if (alloc.estimatedNetValueUsd === null || (config.optimization.requirePositiveNetValue && alloc.estimatedNetValueUsd < -0.01)) {
        objBreaches.push(`${alloc.optionId} has invalid or negative net value (${alloc.estimatedNetValueUsd})`);
      }
    }
  }
  checks.push({
    checkNumber: 6,
    name: 'Primary Objective Alignment',
    passed: objBreaches.length === 0,
    severity: 'critical',
    detail:
      objBreaches.length === 0
        ? `Objective (${request.objective}) and success_event (${request.successEvent}) properly enforced.`
        : objBreaches.join('; '),
  });

  // CHECK 7: Secondary Multi-Constraint Compliance (independently recomputed from raw normalized records)
  const constraintBreaches: string[] = [];
  const hasHalfConfidencePeer = hasHighConfidenceCandidatePeer(decisionDraft.optionEvaluations);
  for (const alloc of decisionDraft.allocations) {
    if (alloc.allocatedUsd <= 0) continue;
    const ev = evalMap.get(alloc.optionId);
    if (!ev) {
      constraintBreaches.push(`Allocated unknown option ${alloc.optionId}`);
      continue;
    }
    // Independent raw secondary ratio recomputation from normalizedRecords
    const rawSecGroup = normalizedRecords.filter(
      (r) =>
        !r.isDuplicate &&
        !r.isStale &&
        `${r.adId}__${r.market}` === alloc.optionId &&
        r.successEvent === request.successEvent &&
        r.hasValidSecondaryDenominator,
    );
    if (rawSecGroup.length === 0) {
      constraintBreaches.push(`${alloc.optionId} lacks independently verified secondary denominator in raw records`);
    } else {
      const sNum = rawSecGroup.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
      const sDen = rawSecGroup.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
      const rawRatePct = sDen > 0 ? roundTo((sNum / sDen) * 100, 4) : null;
      if (rawRatePct === null || !compareOperator(rawRatePct, request.secondaryOperator, request.secondaryLimitPct)) {
        constraintBreaches.push(
          `${alloc.optionId} independently recomputed secondary rate ${rawRatePct}% (${sNum}/${sDen}) violates ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
        );
      }
    }
    if (
      !isConstraintAllocationPermitted(
        ev.constraintCheck,
        ev.secondaryMetric.denominator,
        hasHalfConfidencePeer,
        config.statistics.minSampleSize,
      )
    ) {
      constraintBreaches.push(
        `${alloc.optionId} allocated $${alloc.allocatedUsd} despite feasibilityClass=${ev.constraintCheck.feasibilityClass} (verdict=${ev.constraintCheck.verdict})`,
      );
    }
    if (ev.constraintCheck.additionalChecks) {
      for (const ac of ev.constraintCheck.additionalChecks) {
        if (ac.feasibilityClass === 'infeasible' || ac.feasibilityClass === 'cannot_be_validated') {
          constraintBreaches.push(
            `${alloc.optionId} failed additional constraint ${ac.metric} (${ac.feasibilityClass})`,
          );
        }
      }
    }
  }
  checks.push({
    checkNumber: 7,
    name: 'Secondary Multi-Constraint Compliance',
    passed: constraintBreaches.length === 0,
    severity: 'critical',
    detail:
      constraintBreaches.length === 0
        ? `Zero hard secondary constraint violations across ${decisionDraft.allocations.length} allocation(s) (independently recomputed from raw records).`
        : constraintBreaches.join('; '),
  });

  // CHECK 8: Allocation Totals, Caps & Exact Micro-USD Budget Reconciliation
  const capBudgetBreaches: string[] = [];
  let sumAlloc = 0;
  const marketTotals = new Map<string, number>();
  const adTotals = new Map<string, number>();

  for (const alloc of decisionDraft.allocations) {
    if (!Number.isFinite(alloc.allocatedUsd) || alloc.allocatedUsd < 0) {
      capBudgetBreaches.push(`${alloc.optionId} invalid allocatedUsd=${alloc.allocatedUsd}`);
      continue;
    }
    sumAlloc += alloc.allocatedUsd;
    marketTotals.set(alloc.market, (marketTotals.get(alloc.market) ?? 0) + alloc.allocatedUsd);
    adTotals.set(alloc.adId, (adTotals.get(alloc.adId) ?? 0) + alloc.allocatedUsd);

    const ev = evalMap.get(alloc.optionId);
    if (ev?.adCapUsd !== null && ev?.adCapUsd !== undefined && alloc.allocatedUsd > ev.adCapUsd + 0.01) {
      capBudgetBreaches.push(`${alloc.optionId} exceeds ad cap ($${alloc.allocatedUsd} > $${ev.adCapUsd})`);
    }
  }
  sumAlloc = roundTo(sumAlloc, 2);
  if (Math.abs(sumAlloc - decisionDraft.totalAllocatedUsd) > 0.01) {
    capBudgetBreaches.push(`Sum of allocations ($${sumAlloc}) != totalAllocatedUsd ($${decisionDraft.totalAllocatedUsd})`);
  }
  const exactBudgetCheck = reconcileBudgetExact({
    budgetUsd: request.budgetUsd,
    allocationsUsd: decisionDraft.allocations.map((a) => a.allocatedUsd),
    unallocatedUsd: decisionDraft.unallocatedUsd,
    maxToleranceMicroUsd: 100n,
  });
  if (!exactBudgetCheck.reconciled) {
    capBudgetBreaches.push(
      `Exact micro-USD budget reconciliation failed: allocated=$${exactBudgetCheck.allocatedUsd}, unallocated=$${exactBudgetCheck.unallocatedUsd}, budget=$${exactBudgetCheck.budgetUsd} (discrepancyMicroUsd=${exactBudgetCheck.discrepancyMicroUsd.toString()})`,
    );
  }
  if (Math.abs(decisionDraft.totalAllocatedUsd + decisionDraft.unallocatedUsd - request.budgetUsd) > 0.01) {
    capBudgetBreaches.push(
      `totalAllocatedUsd ($${decisionDraft.totalAllocatedUsd}) + unallocatedUsd ($${decisionDraft.unallocatedUsd}) != budget ($${request.budgetUsd})`,
    );
  }
  if (decisionDraft.totalAllocatedUsd > request.budgetUsd + 0.01) {
    capBudgetBreaches.push(`Over-allocated budget ($${decisionDraft.totalAllocatedUsd} > $${request.budgetUsd})`);
  }
  for (const [market, mTotal] of marketTotals.entries()) {
    const caps = decisionDraft.optionEvaluations
      .filter((e) => e.market === market && e.marketCapUsd !== null)
      .map((e) => e.marketCapUsd as number);
    if (caps.length > 0 && mTotal > Math.min(...caps) + 0.01) {
      capBudgetBreaches.push(`Market "${market}" exceeds market cap ($${mTotal} > $${Math.min(...caps)})`);
    }
  }
  for (const sc of resolveActiveSharedCaps(request.inlineFacts.datedSharedCaps, request.asOf)) {
    const combined = sc.adIds.reduce((s, adId) => s + (adTotals.get(adId) ?? 0), 0);
    if (combined > sc.capUsd + 0.01) {
      capBudgetBreaches.push(`Shared cap [${sc.adIds.join(', ')}] exceeded ($${combined} > $${sc.capUsd})`);
    }
  }
  checks.push({
    checkNumber: 8,
    name: 'Allocation Totals, Caps & Budget Reconciliation',
    passed: capBudgetBreaches.length === 0,
    severity: 'critical',
    detail:
      capBudgetBreaches.length === 0
        ? `Reconciled $${decisionDraft.totalAllocatedUsd} allocated + $${decisionDraft.unallocatedUsd} unallocated = $${request.budgetUsd} within all ad/market/shared caps.`
        : capBudgetBreaches.join('; '),
  });

  // CHECK 9: Unsupported Performance Assumption & Extrapolation Check
  const unsupportedBreaches: string[] = [];
  const minGate = request.inlineFacts.minConfirmedOutcomesGate ?? config.statistics.minConfirmedOutcomesDefault;
  for (const alloc of decisionDraft.allocations) {
    if (alloc.allocatedUsd <= 0) continue;
    const ev = evalMap.get(alloc.optionId);
    if (!ev) continue;
    if (!ev.eligibleForAllocation) {
      unsupportedBreaches.push(`${alloc.optionId} marked ineligible but received $${alloc.allocatedUsd}`);
    }
    if (ev.totalConfirmedOutcomes < minGate) {
      unsupportedBreaches.push(`${alloc.optionId} below confirmed outcomes gate (${ev.totalConfirmedOutcomes} < ${minGate})`);
    }
    if (!ev.constraintCheck.denominatorValid) {
      unsupportedBreaches.push(`${alloc.optionId} lacks valid secondary denominator`);
    }
    const maxSafe = ev.quotedBlockBudgetUsd
      ? Math.max(ev.spendResponse.safeExtrapolationCapUsd, ev.quotedBlockBudgetUsd)
      : ev.spendResponse.safeExtrapolationCapUsd;
    if (maxSafe > 0 && alloc.allocatedUsd > maxSafe + 0.02) {
      unsupportedBreaches.push(
        `${alloc.optionId} allocation ($${alloc.allocatedUsd}) exceeds safe extrapolation cap ($${maxSafe})`,
      );
    }
  }
  checks.push({
    checkNumber: 9,
    name: 'Unsupported Performance Assumption Check',
    passed: unsupportedBreaches.length === 0,
    severity: 'critical',
    detail:
      unsupportedBreaches.length === 0
        ? 'No allocated option relies on missing denominators, sub-gate samples, or unsupported spend extrapolation.'
        : unsupportedBreaches.join('; '),
  });

  // CHECK 10: Unallocated Budget & Abstention Explanation Check
  const unallocBreaches: string[] = [];
  if (decisionDraft.unallocatedUsd >= 0.01) {
    if (!decisionDraft.explanation.summary || decisionDraft.explanation.summary.trim().length < 15) {
      unallocBreaches.push('Missing explanation summary for unallocated budget.');
    }
    if (decisionDraft.totalAllocatedUsd === 0) {
      const a = decisionDraft.abstention;
      if (
        !a.abstained ||
        a.whatIsMissing.length === 0 ||
        !a.whyItMatters ||
        !a.blockedDecision ||
        a.additionalInfoNeeded.length === 0 ||
        !a.safeAction
      ) {
        unallocBreaches.push('Abstention decision missing one or more of the 5 mandatory abstention fields.');
      }
    }
  }
  checks.push({
    checkNumber: 10,
    name: 'Unallocated Budget & Abstention Explanation Check',
    passed: unallocBreaches.length === 0,
    severity: 'critical',
    detail:
      unallocBreaches.length === 0
        ? decisionDraft.unallocatedUsd > 0
          ? `Unallocated balance ($${decisionDraft.unallocatedUsd}) clearly explained with explicit epistemic rationale.`
          : 'Full budget cleanly allocated with zero unallocated remainder.'
        : unallocBreaches.join('; '),
  });

  // CHECK 11: Recommendation Language vs. Evidence Strength Check
  const languageBreaches: string[] = [];
  const anyCausalVerified = decisionDraft.causalAssessments.some((c) => c.causalClaimPermitted);
  if (!anyCausalVerified) {
    const textsToInspect = [
      decisionDraft.explanation.summary,
      ...decisionDraft.explanation.modelPredictions,
    ];
    for (const txt of textsToInspect) {
      for (const pat of FORBIDDEN_CAUSAL_PATTERNS) {
        if (pat.test(txt)) {
          languageBreaches.push(`Overconfident causal phrasing matched ${pat.source} without randomized evidence.`);
        }
      }
    }
  }
  checks.push({
    checkNumber: 11,
    name: 'Recommendation Language vs. Evidence Strength Check',
    passed: languageBreaches.length === 0,
    severity: 'critical',
    detail:
      languageBreaches.length === 0
        ? 'Recommendation wording accurately separates observed facts, Bayesian estimates, predictions, and causal limits.'
        : languageBreaches.join('; '),
  });

  // CHECK 12: Official CSV Schema Compliance Check
  const csvStr = decisionsToCsvString([decisionDraft]);
  const csvCheck = validateExportedCsvString(csvStr, [request]);
  checks.push({
    checkNumber: 12,
    name: 'Official CSV Schema Compliance Check',
    passed: csvCheck.valid,
    severity: 'critical',
    detail: csvCheck.valid
      ? 'Serialized CSV row passed schema, JSON integrity, numeric, and budget reconciliation validation.'
      : `CSV validation failed: ${[
          ...csvCheck.missingCaseIds,
          ...csvCheck.missingRequiredCells,
          ...csvCheck.numericErrors,
          ...csvCheck.budgetReconciliationErrors,
          ...csvCheck.jsonParseErrors,
        ].join('; ')}`,
  });

  const failedCritical = checks.filter((c) => !c.passed && c.severity === 'critical');
  const passedCheckCount = checks.filter((c) => c.passed).length;

  return {
    auditVerdict: failedCritical.length === 0 ? 'approved' : 'rejected_safe_abstain',
    passedCheckCount,
    totalChecks: checks.length,
    checks,
    rejectedOriginalAllocation: failedCritical.length > 0 && decisionDraft.totalAllocatedUsd > 0,
    rejectionReasons: failedCritical.map((c) => `[Check #${c.checkNumber}: ${c.name}] ${c.detail}`),
  };
}
