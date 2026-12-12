import {
  AbstentionDetail,
  BudgetAllocationItem,
  CausalAssessment,
  ComparabilityAssessment,
  CounterfactualAnalysis,
  DecisionAction,
  DecisionExplanation,
  ExperimentRecommendation,
  MarketingRequest,
  OptionEvaluation,
} from '../domain/types';
import { roundTo } from '../statistics/mathUtils';

/**
 * STAGE 9: Deterministic Explanation Generator.
 * Strictly separates observed performance, statistical estimates, model predictions,
 * causal evidence, hypothetical scenarios, and unsupported assumptions.
 */
export function buildStructuredExplanation(params: {
  request: MarketingRequest;
  action: DecisionAction;
  allocations: BudgetAllocationItem[];
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  evaluations: OptionEvaluation[];
  comparability: ComparabilityAssessment[];
  causal: CausalAssessment[];
  abstention: AbstentionDetail;
  experiment: ExperimentRecommendation;
  counterfactualAnalysis?: CounterfactualAnalysis;
  inlineAuditAnalysis?: {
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
  };
  inlineBundleAnalysis?: {
    evaluatedCombinations: Array<{
      combinationIds: string[];
      totalSpendUsd: number;
      totalOutcomes: number;
      combinedSecondaryRatePct: number;
      perMarketRatesPct: Record<string, number>;
      passesAccountLimit: boolean;
      passesPerMarketLimit: boolean;
      feasibleWithinBudget: boolean;
    }>;
    bestFeasibleCombinationIds: string[] | null;
    blockedByMissingExternalScope: boolean;
  };
}): DecisionExplanation {
  const {
    request,
    action,
    allocations,
    totalAllocatedUsd,
    unallocatedUsd,
    evaluations,
    comparability,
    causal,
    abstention,
    experiment,
    counterfactualAnalysis,
    inlineAuditAnalysis,
    inlineBundleAnalysis,
  } = params;

  const observedFacts: string[] = [];
  const statisticalEstimates: string[] = [];
  const modelPredictions: string[] = [];
  const causalAssessment: string[] = [];
  const hypotheticalScenarios: string[] = [];
  const unsupportedAssumptions: string[] = [];
  const conditionsThatWouldChangeDecision: string[] = [];

  // Observed facts, Bayesian estimates, spend-response, and creative fatigue from retrieved records
  for (const ev of evaluations) {
    observedFacts.push(
      `[OBSERVED] ${ev.optionId} (${ev.market}): $${roundTo(ev.totalSpendUsd, 2)} historical spend, ${ev.totalConfirmedOutcomes} confirmed ${request.successEvent}, secondary ${request.secondaryMetric}=${ev.secondaryMetric.value !== null ? `${ev.secondaryMetric.value}% (${ev.secondaryMetric.numerator}/${ev.secondaryMetric.denominator})` : 'unavailable (missing denominator)'}.`,
    );

    if (ev.outcomeRatePosterior.mean !== null) {
      statisticalEstimates.push(
        `[ESTIMATED] ${ev.optionId} Gamma-Poisson posterior outcome rate: ${ev.outcomeRatePosterior.mean}/USD (95% CrI [${ev.outcomeRatePosterior.credibleIntervalLow}, ${ev.outcomeRatePosterior.credibleIntervalHigh}], prior: ${ev.outcomeRatePosterior.priorDescription}).`,
      );
    }
    if (ev.secondaryRatePosterior.mean !== null) {
      statisticalEstimates.push(
        `[ESTIMATED] ${ev.optionId} Beta-Binomial posterior ${request.secondaryMetric}: ${roundTo(ev.secondaryRatePosterior.mean * 100, 2)}% (95% CrI [${roundTo((ev.secondaryRatePosterior.credibleIntervalLow ?? 0) * 100, 2)}%, ${roundTo((ev.secondaryRatePosterior.credibleIntervalHigh ?? 0) * 100, 2)}%]); feasibility=${ev.constraintCheck.feasibilityClass}, compliance P(${request.secondaryOperator} ${request.secondaryLimitPct}%) = ${roundTo((ev.constraintCheck.riskAwareProbabilityCompliant ?? 0) * 100, 1)}%.`,
      );
    }
    if (ev.spendResponse) {
      statisticalEstimates.push(
        `[RESPONSE MODEL] ${ev.optionId}: type=${ev.spendResponse.modelType} (${ev.spendResponse.status}), diminishing_returns=${ev.spendResponse.diminishingReturnsDetected}, safe_extrapolation_cap=$${ev.spendResponse.safeExtrapolationCapUsd}${ev.spendResponse.r2InSample !== null ? `, R2=${ev.spendResponse.r2InSample}` : ''}.`,
      );
    }
    if (ev.creativeFatigue && ev.creativeFatigue.status !== 'insufficient_history') {
      statisticalEstimates.push(
        `[CREATIVE FATIGUE] ${ev.optionId}: status=${ev.creativeFatigue.status} over ${ev.creativeFatigue.periodCount} periods (age=${ev.creativeFatigue.creativeAgeDays ?? 'n/a'}d). ${ev.creativeFatigue.recommendedAction}`,
      );
    }
    if (ev.outlierAnalysis.outlierRecordIds.length > 0) {
      statisticalEstimates.push(
        `[ESTIMATED] ${ev.optionId} outlier sensitivity: raw rate=${ev.outlierAnalysis.rawMetricValue}, outlier-adjusted rate=${ev.outlierAnalysis.adjustedMetricValue} (${ev.outlierAnalysis.notes}).`,
      );
    }
    if (!ev.eligibleForAllocation) {
      unsupportedAssumptions.push(
        `[INELIGIBLE] ${ev.optionId}: ${ev.ineligibilityReasons.join(' | ')}`,
      );
    }
  }

  // Inline audit cohort bounds (e.g. case_642 / case_643)
  if (inlineAuditAnalysis) {
    observedFacts.push(
      `[OBSERVED] ${inlineAuditAnalysis.subject}: ${inlineAuditAnalysis.observedBadEvents} bad event(s) in ${inlineAuditAnalysis.adjudicated} adjudicated of ${inlineAuditAnalysis.cohortSize} fixed-cohort checkouts (${inlineAuditAnalysis.unresolved} unresolved).`,
    );
    statisticalEstimates.push(
      `[ESTIMATED BOUND] Best-case ${request.secondaryMetric} = ${inlineAuditAnalysis.bestCaseRatePct}%, worst-case = ${inlineAuditAnalysis.worstCaseRatePct}% against hard limit ${request.secondaryOperator} ${inlineAuditAnalysis.limitPct}% -> ${inlineAuditAnalysis.passesWorstCaseGate ? 'PASSES worst-case gate' : 'FAILS worst-case gate'}. Max additional bad events tolerated: ${inlineAuditAnalysis.maxAdditionalBadEventsTolerated}.`,
    );
    if (!inlineAuditAnalysis.passesWorstCaseGate) {
      conditionsThatWouldChangeDecision.push(
        `Adjudicating the ${inlineAuditAnalysis.unresolved} unresolved checkouts such that at most ${inlineAuditAnalysis.maxAdditionalBadEventsTolerated} additional misroute(s) occur would bring the rate within ${request.secondaryLimitPct}%.`,
      );
    }
  }

  // Inline fixed-bundle combinatorial math (e.g. case_293 / case_442)
  if (inlineBundleAnalysis) {
    for (const combo of inlineBundleAnalysis.evaluatedCombinations) {
      hypotheticalScenarios.push(
        `[INLINE PLAN PROJECTION] Options [${combo.combinationIds.join(' + ')}]: spend=$${combo.totalSpendUsd}, projected outcomes=${combo.totalOutcomes}, combined ${request.secondaryMetric}=${combo.combinedSecondaryRatePct}% (account limit ${combo.passesAccountLimit ? 'PASS' : 'FAIL'}, per-market limit ${combo.passesPerMarketLimit ? 'PASS' : 'FAIL'}, budget ${combo.feasibleWithinBudget ? 'PASS' : 'FAIL'}).`,
      );
    }
    if (inlineBundleAnalysis.blockedByMissingExternalScope) {
      unsupportedAssumptions.push(
        `[UNSUPPORTED EXTERNAL DEPENDENCY] Request explicitly requires checking SQLite campaign scope and current ad caps before finalizing booking; SQLite evidence table is not mounted in the workspace.`,
      );
    }
  }

  // Comparability & Causal findings
  for (const comp of comparability) {
    if (comp.grade === 'C' || comp.grade === 'D') {
      unsupportedAssumptions.push(
        `[COMPARABILITY GRADE ${comp.grade}] ${comp.optionAId} vs ${comp.optionBId}: ${comp.reasons.join(' ')}`,
      );
    }
  }
  for (const c of causal) {
    causalAssessment.push(
      `[${c.epistemicStatus.toUpperCase()} / ${c.evidenceType}] ${c.treatmentOptionId} vs ${c.controlOptionId}: raw diff=${c.rawDifference ?? 'n/a'}, adjusted diff=${c.adjustedDifference ?? 'n/a'}, causal claim permitted=${c.causalClaimPermitted}. ${c.limitations.join(' ')}`.trim(),
    );
  }

  // Predicted allocations
  for (const alloc of allocations) {
    modelPredictions.push(
      `[PREDICTED] Allocate $${alloc.allocatedUsd} to ${alloc.optionId} (${alloc.market}): model-estimated ${alloc.estimatedOutcomes ?? 'n/a'} ${request.successEvent} (uncertainty interval [${alloc.uncertaintyRange.low ?? 'n/a'}, ${alloc.uncertaintyRange.high ?? 'n/a'}])${alloc.estimatedNetValueUsd !== null ? `, estimated net value $${alloc.estimatedNetValueUsd}` : ''}. Historical rates do not guarantee future delivery.`,
    );
  }

  // Counterfactual scenarios comparison
  if (counterfactualAnalysis) {
    hypotheticalScenarios.push(
      `[COUNTERFACTUAL COMPARISON] ${counterfactualAnalysis.whyRecommendedPreferred} (${counterfactualAnalysis.causalClaimWarning})`,
    );
    for (const sc of counterfactualAnalysis.scenarios) {
      if (sc.strategyId === 'recommended') continue;
      hypotheticalScenarios.push(
        `[ALTERNATIVE: ${sc.strategyId}] spend=$${sc.totalAllocatedUsd}, est_outcomes=${sc.estimatedOutcomes} (delta=${sc.deltaOutcomesVsRecommended}), hard_constraints_ok=${sc.allHardConstraintsSatisfied}, epistemic=${sc.epistemicStatus}.`,
      );
    }
  }

  // Abstention & experiment notes
  if (abstention.abstained) {
    for (const missing of abstention.whatIsMissing) {
      unsupportedAssumptions.push(`[MISSING EVIDENCE] ${missing}`);
    }
    for (const needed of abstention.additionalInfoNeeded) {
      conditionsThatWouldChangeDecision.push(needed);
    }
  }

  if (experiment.recommended) {
    const pwr = experiment.powerAnalysis;
    const powerSummary = pwr
      ? ` Power=${pwr.achievedStatisticalPower !== null ? `${roundTo(pwr.achievedStatisticalPower * 100, 1)}%` : 'n/a'} (sufficient=${pwr.sufficientlyPowered}), MDE=${pwr.achievableRelativeMdePct ?? 'n/a'}%, EVSI=$${pwr.expectedValueOfInformationUsd ?? 'n/a'}, Net VoI=$${pwr.netValueOfExperimentUsd ?? 'n/a'}.`
      : '';
    hypotheticalScenarios.push(
      `[EXPERIMENT DESIGN] ${experiment.experimentType}: ${experiment.whatToTest}. Measure ${experiment.successEvent} while monitoring ${experiment.constraintToMonitor}.${powerSummary}`,
    );
    conditionsThatWouldChangeDecision.push(experiment.evidenceThatWouldChangeDecision);
  }

  if (conditionsThatWouldChangeDecision.length === 0) {
    conditionsThatWouldChangeDecision.push(
      `New settled performance observations as of ${request.decisionDeadline} that alter Bayesian posterior rankings or breach ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`,
    );
  }

  let summary: string;
  if (action === 'abstain') {
    summary = `ABSTAIN ($0 allocated, $${unallocatedUsd} unallocated of $${request.budgetUsd}) for ${request.caseId} (${request.campaignId}, objective=${request.objective}). Evidence state: ${abstention.evidenceState}. ${abstention.whyItMatters} Safe action: ${abstention.safeAction}`;
  } else if (action === 'recommend_experiment') {
    summary = `RECOMMEND EXPERIMENT ($${totalAllocatedUsd} allocated, $${unallocatedUsd} unallocated of $${request.budgetUsd}) for ${request.caseId}. ${experiment.whatToTest}`;
  } else if (action === 'partial_allocate') {
    summary = `PARTIAL ALLOCATION ($${totalAllocatedUsd} allocated across ${allocations.length} option(s), $${unallocatedUsd} unallocated of $${request.budgetUsd}) for ${request.caseId} (${request.campaignId}, objective=${request.objective}). All allocated options passed hard constraint ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`;
  } else {
    summary = `ALLOCATE $${totalAllocatedUsd} across ${allocations.length} eligible option(s) ($${unallocatedUsd} unallocated) for ${request.caseId} (${request.campaignId}, objective=${request.objective}). All allocations independently verified against ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`;
  }

  return {
    summary,
    observedFacts,
    statisticalEstimates,
    modelPredictions,
    causalAssessment,
    hypotheticalScenarios,
    unsupportedAssumptions,
    conditionsThatWouldChangeDecision,
  };
}
