import {
  AdditionalConstraintSpec,
  ComparisonOperator,
  ConstraintCheckResult,
  ConstraintFeasibilityClass,
  EngineConfig,
  InlineDatedCap,
  InlineUnresolvedAuditCohort,
  MarketingRequest,
} from '../domain/types';
import { betaPosteriorComplianceProbability } from '../forecasting/bayesianEngine';
import { roundTo } from '../statistics/mathUtils';

export function compareOperator(value: number, operator: ComparisonOperator, limit: number): boolean {
  const eps = 1e-9;
  switch (operator) {
    case '<=':
      return value <= limit + eps;
    case '<':
      return value < limit - eps;
    case '>=':
      return value >= limit - eps;
    case '>':
      return value > limit + eps;
    case '=':
      return Math.abs(value - limit) <= 1e-6;
  }
}

/**
 * STAGE 7A / Section 07: Hard Secondary Metric Constraint Engine with 5-state calibrated
 * feasibility classification and simultaneous multi-constraint validation.
 *
 * Feasibility Classes:
 * - clearly_feasible: point passes AND posterior P(compliant) >= 0.90 AND n >= minSampleSize
 * - likely_feasible_uncertain: point passes AND 0.70 <= P < 0.90 (or small sample)
 * - at_risk: point passes marginally AND 0.50 <= P < 0.70
 * - infeasible: expected value fails operator OR P < 0.50 OR zero-misroute breach
 * - cannot_be_validated: missing/invalid denominator or n == 0
 */
export function evaluateSecondaryConstraint(params: {
  optionId: string;
  request: MarketingRequest;
  secondaryNumerator: number | null;
  secondaryDenominator: number | null;
  config: EngineConfig;
  hierarchicalPriorRate?: { mean: number; strength: number; groupSize: number } | null;
  observedPrimaryCpoUsd?: number | null;
  additionalConstraints?: AdditionalConstraintSpec[];
}): ConstraintCheckResult {
  const {
    optionId,
    request,
    secondaryNumerator,
    secondaryDenominator,
    config,
    hierarchicalPriorRate,
    observedPrimaryCpoUsd,
    additionalConstraints = [],
  } = params;
  const notes: string[] = [];

  const likelyMinP = config.constraints.likelyFeasibleMinProbability ?? 0.7;
  const atRiskMinP = config.constraints.atRiskMinProbability ?? 0.5;
  const clearMinP = config.constraints.riskComplianceMinProbability;

  const denominatorValid =
    secondaryNumerator !== null &&
    secondaryDenominator !== null &&
    Number.isFinite(secondaryNumerator) &&
    Number.isFinite(secondaryDenominator) &&
    secondaryDenominator > 0 &&
    secondaryNumerator >= 0 &&
    secondaryNumerator <= secondaryDenominator;

  if (!denominatorValid) {
    return {
      optionId,
      metricName: request.secondaryMetric,
      operator: request.secondaryOperator,
      thresholdPct: request.secondaryLimitPct,
      expectedValuePct: null,
      expectedCheckPassed: false,
      observedPointEstimatePct: null,
      observedPointCheckPassed: false,
      posteriorMeanPct: null,
      posteriorComplianceProbability: null,
      hardConstraintFeasible: false,
      riskConfidenceStatus: 'unvalidated',
      riskAwareProbabilityCompliant: null,
      riskCheckPassed: false,
      verdict: 'unresolved_insufficient_evidence',
      feasibilityClass: 'cannot_be_validated',
      denominatorValid: false,
      notes: [
        `Cannot validate hard constraint "${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%": denominator is missing or invalid.`,
      ],
    };
  }

  const num = secondaryNumerator as number;
  const den = secondaryDenominator as number;
  const expectedPct = roundTo((num / den) * 100, 4);

  const expectedCheckPassed = compareOperator(expectedPct, request.secondaryOperator, request.secondaryLimitPct);
  const probCompliant = betaPosteriorComplianceProbability(
    num,
    den,
    request.secondaryLimitPct / 100,
    request.secondaryOperator,
    config,
    hierarchicalPriorRate,
  );
  const priorAlpha = hierarchicalPriorRate
    ? Math.max(0.5, hierarchicalPriorRate.mean * hierarchicalPriorRate.strength)
    : config.bayesian.betaPriorAlpha;
  const priorBeta = hierarchicalPriorRate
    ? Math.max(0.5, (1 - hierarchicalPriorRate.mean) * hierarchicalPriorRate.strength)
    : config.bayesian.betaPriorBeta;
  const posteriorMeanPct = roundTo(((num + priorAlpha) / (den + priorAlpha + priorBeta)) * 100, 4);
  const riskCheckPassed = probCompliant >= clearMinP;

  const zeroMisrouteBreach =
    request.inlineFacts.requiresZeroSecondaryMisroutes &&
    request.secondaryMetric.includes('misrout') &&
    num > 0;
  if (zeroMisrouteBreach) {
    notes.push(`Zero-misroute hard requirement violated (${num} observed misroute(s)).`);
  }

  // Evaluate any simultaneous additional constraints (e.g. max CPO, range lower/upper bounds)
  const additionalChecks: NonNullable<ConstraintCheckResult['additionalChecks']> = [];
  let anyAdditionalInfeasible = false;
  let anyAdditionalUnvalidated = false;

  for (const spec of additionalConstraints) {
    let obsVal: number | null = null;
    if (spec.unit === 'usd' && spec.metric.includes('cost')) {
      obsVal = observedPrimaryCpoUsd ?? null;
    } else if (spec.unit === 'percent' && spec.metric === request.secondaryMetric) {
      obsVal = expectedPct;
    }
    if (obsVal === null || !Number.isFinite(obsVal)) {
      anyAdditionalUnvalidated = true;
      additionalChecks.push({
        metric: spec.metric,
        operator: spec.operator,
        thresholdValue: spec.thresholdValue,
        observedValue: null,
        feasibilityClass: 'cannot_be_validated',
        note: `Missing observed value for additional constraint ${spec.metric}.`,
      });
    } else {
      const ok = compareOperator(obsVal, spec.operator, spec.thresholdValue);
      if (!ok) anyAdditionalInfeasible = true;
      additionalChecks.push({
        metric: spec.metric,
        operator: spec.operator,
        thresholdValue: spec.thresholdValue,
        observedValue: roundTo(obsVal, 4),
        feasibilityClass: ok ? 'clearly_feasible' : 'infeasible',
        note: ok
          ? `Satisfies ${spec.metric} (${roundTo(obsVal, 4)} ${spec.operator} ${spec.thresholdValue}).`
          : `Violates ${spec.metric} (${roundTo(obsVal, 4)} fails ${spec.operator} ${spec.thresholdValue}).`,
      });
    }
  }

  const hardConstraintFeasible =
    expectedCheckPassed && !zeroMisrouteBreach && !anyAdditionalInfeasible && !anyAdditionalUnvalidated;

  let verdict: ConstraintCheckResult['verdict'];
  let feasibilityClass: ConstraintFeasibilityClass;
  let riskConfidenceStatus: ConstraintCheckResult['riskConfidenceStatus'];

  if (!expectedCheckPassed || zeroMisrouteBreach || anyAdditionalInfeasible) {
    verdict = 'violated';
    feasibilityClass = 'infeasible';
    riskConfidenceStatus = 'hard_violated';
    notes.push(
      `Hard constraint VIOLATED: observed ${expectedPct}% (${num}/${den}) fails ${request.secondaryOperator} ${request.secondaryLimitPct}% (posterior mean ${posteriorMeanPct}%, P(compliant)=${roundTo(probCompliant * 100, 1)}%).`,
    );
  } else if (anyAdditionalUnvalidated) {
    verdict = 'unresolved_insufficient_evidence';
    feasibilityClass = 'cannot_be_validated';
    riskConfidenceStatus = 'unvalidated';
    notes.push('One or more simultaneous additional constraints could not be validated.');
  } else if (den < config.statistics.minSampleSize && !riskCheckPassed) {
    verdict = 'unresolved_insufficient_evidence';
    feasibilityClass = probCompliant >= likelyMinP ? 'likely_feasible_uncertain' : 'at_risk';
    riskConfidenceStatus = probCompliant >= likelyMinP ? 'moderate_confidence' : 'uncertain_risk';
    notes.push(
      `Observed point estimate ${expectedPct}% (${num}/${den}) PASSES ${request.secondaryOperator} ${request.secondaryLimitPct}%, but sample size n=${den} is below minimum (${config.statistics.minSampleSize}); posterior P(compliant)=${roundTo(probCompliant * 100, 1)}% (${feasibilityClass}).`,
    );
  } else if (!riskCheckPassed) {
    // CRITICAL SEMANTIC BOUNDARY:
    // Observed point estimate PASSES (e.g. 4.16% <= 6%), so hardConstraintFeasible = true
    // and feasibilityClass is NEVER marked 'infeasible' merely because posterior confidence < clearMinP.
    verdict = 'risk_violated';
    feasibilityClass = probCompliant >= likelyMinP ? 'likely_feasible_uncertain' : 'at_risk';
    riskConfidenceStatus =
      probCompliant >= likelyMinP
        ? 'moderate_confidence'
        : probCompliant >= atRiskMinP
          ? 'uncertain_risk'
          : 'uncertain_risk';
    notes.push(
      `Observed point estimate ${expectedPct}% (${num}/${den}) PASSES hard limit ${request.secondaryOperator} ${request.secondaryLimitPct}%, while Bayesian posterior compliance probability ${roundTo(probCompliant * 100, 1)}% (posterior mean ${posteriorMeanPct}%) is below high-confidence gate ${roundTo(clearMinP * 100, 1)}% -> classified as ${feasibilityClass}.`,
    );
  } else {
    verdict = 'compliant';
    feasibilityClass = 'clearly_feasible';
    riskConfidenceStatus = 'high_confidence';
    notes.push(
      `CLEARLY FEASIBLE: observed ${expectedPct}% (${num}/${den}) passes ${request.secondaryOperator} ${request.secondaryLimitPct}% with Bayesian posterior mean ${posteriorMeanPct}% and P(compliant)=${roundTo(probCompliant * 100, 1)}%.`,
    );
  }

  return {
    optionId,
    metricName: request.secondaryMetric,
    operator: request.secondaryOperator,
    thresholdPct: request.secondaryLimitPct,
    expectedValuePct: expectedPct,
    expectedCheckPassed,
    observedPointEstimatePct: expectedPct,
    observedPointCheckPassed: expectedCheckPassed,
    posteriorMeanPct,
    posteriorComplianceProbability: probCompliant,
    hardConstraintFeasible,
    riskConfidenceStatus,
    riskAwareProbabilityCompliant: probCompliant,
    riskCheckPassed: riskCheckPassed && !zeroMisrouteBreach && !anyAdditionalInfeasible,
    verdict,
    feasibilityClass,
    additionalChecks: additionalChecks.length > 0 ? additionalChecks : undefined,
    denominatorValid: true,
    notes,
  };
}

/**
 * Evaluates fixed-cohort unresolved audit bounds (e.g. case_642 & case_643):
 * Exact best-case rate, worst-case rate, and maximum additional bad events tolerated.
 */
export function evaluateUnresolvedAuditCohort(
  cohort: InlineUnresolvedAuditCohort,
  operator: ComparisonOperator,
  limitPct: number,
): {
  subject: string;
  cohortSize: number;
  adjudicated: number;
  unresolved: number;
  observedBadEvents: number;
  bestCaseRatePct: number;
  worstCaseRatePct: number;
  limitPct: number;
  passesWorstCaseGate: boolean;
  maxAdditionalBadEventsTolerated: number;
} {
  const bestCaseRatePct = roundTo((cohort.observedBadEvents / cohort.cohortSize) * 100, 4);
  const worstCaseBad = cohort.observedBadEvents + cohort.unresolvedCount * cohort.maxAdditionalPerUnresolved;
  const worstCaseRatePct = roundTo((worstCaseBad / cohort.cohortSize) * 100, 4);

  const passesWorstCaseGate = compareOperator(worstCaseRatePct, operator, limitPct);

  const maxAllowedTotal =
    operator === '<'
      ? Math.ceil((limitPct / 100) * cohort.cohortSize) - 1
      : Math.floor((limitPct / 100) * cohort.cohortSize + 1e-9);
  const maxAdditionalBadEventsTolerated = Math.max(0, maxAllowedTotal - cohort.observedBadEvents);

  return {
    subject: cohort.subjectLabel,
    cohortSize: cohort.cohortSize,
    adjudicated: cohort.adjudicatedCount,
    unresolved: cohort.unresolvedCount,
    observedBadEvents: cohort.observedBadEvents,
    bestCaseRatePct,
    worstCaseRatePct,
    limitPct,
    passesWorstCaseGate,
    maxAdditionalBadEventsTolerated,
  };
}

/**
 * Resolves the active dated shared cap as of request.asOf (strict temporal anti-leakage).
 */
export function resolveActiveSharedCaps(
  datedCaps: InlineDatedCap[],
  asOf: string,
): InlineDatedCap[] {
  const grouped = new Map<string, InlineDatedCap[]>();
  for (const cap of datedCaps) {
    if (cap.effectiveDate > asOf) continue;
    const key = [...cap.adIds].sort().join('+');
    const list = grouped.get(key) ?? [];
    list.push(cap);
    grouped.set(key, list);
  }

  const active: InlineDatedCap[] = [];
  for (const list of grouped.values()) {
    list.sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
    active.push(list[0]);
  }
  return active;
}

/**
 * Checks whether at least one otherwise-eligible candidate option satisfies the hard
 * constraint with >= 50% Bayesian posterior compliance probability.
 */
export function hasHighConfidenceCandidatePeer(
  evaluations: Array<{
    eligibleForAllocation?: boolean;
    ineligibilityReasons: string[];
    constraintCheck: ConstraintCheckResult;
  }>,
): boolean {
  return evaluations.some(
    (e) =>
      e.ineligibilityReasons.filter((r) => !r.startsWith('Secondary constraint ')).length === 0 &&
      e.constraintCheck.denominatorValid &&
      e.constraintCheck.hardConstraintFeasible &&
      (e.constraintCheck.posteriorComplianceProbability ?? 0) >= 0.5,
  );
}

/**
 * Shared secondary-constraint allocation gate used consistently across the decision engine,
 * post-optimization verifier, and 12-point independent auditor.
 * Permits clearly_feasible, likely_feasible_uncertain (P >= 70%), and upper-half at_risk (P >= 50%)
 * whenever the observed point check and denominator are valid; permits observed-passing at_risk
 * options below 50% only when sample size >= minSampleSize and no P >= 50% eligible peer exists.
 */
export function isConstraintAllocationPermitted(
  check: ConstraintCheckResult,
  secondaryDenominator: number | null,
  hasHalfConfidencePeer: boolean,
  minSampleSize: number,
): boolean {
  if (!check.denominatorValid || !check.hardConstraintFeasible) return false;
  if (
    check.feasibilityClass === 'clearly_feasible' ||
    check.feasibilityClass === 'likely_feasible_uncertain'
  ) {
    return true;
  }
  if (check.feasibilityClass === 'at_risk') {
    if ((check.posteriorComplianceProbability ?? 0) >= 0.5) return true;
    return (
      !hasHalfConfidencePeer &&
      secondaryDenominator !== null &&
      secondaryDenominator >= minSampleSize
    );
  }
  return false;
}
