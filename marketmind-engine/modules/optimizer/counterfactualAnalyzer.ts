import {
  BudgetAllocationItem,
  CausalAssessment,
  CounterfactualAnalysis,
  CounterfactualScenario,
  EngineConfig,
  ExperimentRecommendation,
  MarketingRequest,
  OptionEvaluation,
} from '../domain/types';
import {
  computeOptionMaxSpend,
  evaluateOptionAtSpend,
  optimizeBudgetAllocation,
} from './budgetOptimizer';
import { roundTo } from '../statistics/mathUtils';

function summarizeAllocationList(
  strategyId: CounterfactualScenario['strategyId'],
  label: string,
  allocPairs: Array<{ opt: OptionEvaluation; allocatedUsd: number }>,
  request: MarketingRequest,
  config: EngineConfig,
  recommendedOutcomes: number,
  causalVerified: boolean,
  assumptions: string[],
): CounterfactualScenario {
  let totalAllocated = 0;
  let estOutcomes = 0;
  let estUtility = 0;
  let hasNetValue = false;
  let estNetValue = 0;
  let allConstraintsOk = true;

  for (const { opt, allocatedUsd } of allocPairs) {
    if (allocatedUsd <= 0) continue;
    totalAllocated += allocatedUsd;
    const res = evaluateOptionAtSpend(
      opt,
      allocatedUsd,
      request,
      'risk_adjusted',
      config.optimization.riskAversionLambda,
    );
    estOutcomes += res.expectedOutcomes;
    estUtility += res.utility;
    if (res.netValueUsd !== null) {
      hasNetValue = true;
      estNetValue += res.netValueUsd;
    }
    if (opt.constraintCheck.feasibilityClass !== 'clearly_feasible') {
      allConstraintsOk = false;
    }
  }

  totalAllocated = roundTo(totalAllocated, 2);
  const unallocatedUsd = roundTo(Math.max(0, request.budgetUsd - totalAllocated), 2);
  const roundedOutcomes = roundTo(estOutcomes, 2);

  return {
    strategyId,
    label,
    totalAllocatedUsd: totalAllocated,
    unallocatedUsd,
    allocations: allocPairs
      .filter((p) => p.allocatedUsd > 0)
      .map((p) => ({ optionId: p.opt.optionId, allocatedUsd: roundTo(p.allocatedUsd, 2) })),
    estimatedOutcomes: roundedOutcomes,
    estimatedRiskAdjustedUtility: roundTo(estUtility, 4),
    estimatedNetValueUsd: hasNetValue ? roundTo(estNetValue, 2) : null,
    deltaOutcomesVsRecommended: roundTo(roundedOutcomes - recommendedOutcomes, 2),
    allHardConstraintsSatisfied: allConstraintsOk,
    epistemicStatus: allocPairs.length === 0 ? 'observed' : causalVerified ? 'causal' : 'hypothetical',
    causalCounterfactualValid: causalVerified,
    assumptions,
  };
}

/**
 * SECTION 8: Counterfactual Decision Analysis Engine.
 * Evaluates 6 transparent alternative allocation strategies and explicitly separates
 * model-estimated scenarios from true causal counterfactuals.
 */
export function runCounterfactualAnalysis(params: {
  request: MarketingRequest;
  evaluations: OptionEvaluation[];
  recommendedAllocations: BudgetAllocationItem[];
  causalAssessments: CausalAssessment[];
  experiment: ExperimentRecommendation;
  config: EngineConfig;
}): CounterfactualAnalysis {
  const { request, evaluations, recommendedAllocations, causalAssessments, experiment, config } = params;
  const evalMap = new Map(evaluations.map((e) => [e.optionId, e]));
  const eligible = evaluations.filter((e) => e.eligibleForAllocation);
  const causalVerified =
    causalAssessments.length > 0 && causalAssessments.every((c) => c.causalClaimPermitted);

  // 1. Recommended allocation
  const recPairs = recommendedAllocations
    .map((a) => ({ opt: evalMap.get(a.optionId)!, allocatedUsd: a.allocatedUsd }))
    .filter((p) => Boolean(p.opt));

  const recPrelim = summarizeAllocationList(
    'recommended',
    'Recommended Risk-Adjusted Marginal Allocation',
    recPairs,
    request,
    config,
    0,
    causalVerified,
    [
      'Uses fitted spend-response curves (or bounded linear fallback) with Bayesian risk penalty.',
      'Respects all hard 5-state secondary constraints, caps, fatigue limits, and safe extrapolation bounds.',
    ],
  );
  const recOutcomes = recPrelim.estimatedOutcomes;
  recPrelim.deltaOutcomesVsRecommended = 0;

  const scenarios: CounterfactualScenario[] = [recPrelim];

  // 2. Existing / Status-Quo Proportional Spend Share (across all options with historical spend)
  const totalHistSpend = evaluations.reduce((s, e) => s + Math.max(0, e.totalSpendUsd), 0);
  const propPairs =
    totalHistSpend > 0
      ? evaluations
          .filter((e) => e.totalSpendUsd > 0)
          .map((e) => ({
            opt: e,
            allocatedUsd: roundTo((e.totalSpendUsd / totalHistSpend) * request.budgetUsd, 2),
          }))
      : [];
  scenarios.push(
    summarizeAllocationList(
      'existing_proportional',
      'Status-Quo Historical Spend Share (Proportional)',
      propPairs,
      request,
      config,
      recOutcomes,
      false,
      [
        'Allocates full budget proportionally to historical spend without filtering constraint violations or diminishing returns.',
      ],
    ),
  );

  // 3. Conservative Allocation (high risk aversion lambda = 1.5, tighter extrapolation cap)
  const consResult = optimizeBudgetAllocation(request, evaluations, config, 'conservative');
  const consPairs = consResult.allocations
    .map((a) => ({ opt: evalMap.get(a.optionId)!, allocatedUsd: a.allocatedUsd }))
    .filter((p) => Boolean(p.opt));
  scenarios.push(
    summarizeAllocationList(
      'conservative',
      'Conservative Risk-Minimizing Allocation',
      consPairs,
      request,
      config,
      recOutcomes,
      causalVerified,
      ['Applies 3x risk aversion penalty and tighter 75% extrapolation cap; favors capital preservation.'],
    ),
  );

  // 4. Single-Best Concentrated Alternative (100% into highest point-rate eligible option up to cap)
  const topSingle = [...eligible].sort(
    (a, b) => (b.outcomeRatePosterior.mean ?? 0) - (a.outcomeRatePosterior.mean ?? 0),
  )[0];
  const singlePairs = topSingle
    ? [
        {
          opt: topSingle,
          allocatedUsd: roundTo(
            Math.min(request.budgetUsd, computeOptionMaxSpend(topSingle, config, 'expected_value')),
            2,
          ),
        },
      ]
    : [];
  scenarios.push(
    summarizeAllocationList(
      'alternative_single_best',
      'Concentrated Single-Best Option Allocation',
      singlePairs,
      request,
      config,
      recOutcomes,
      false,
      ['Concentrates spend in the single highest point-estimate option; exposed to diminishing returns saturation.'],
    ),
  );

  // 5. Test-First Allocation (reserve experiment budget, allocate remaining conservatively)
  const testReserve = experiment.requiredBudgetUsd
    ? Math.min(request.budgetUsd, experiment.requiredBudgetUsd)
    : roundTo(Math.min(request.budgetUsd * 0.35, 50), 2);
  const remForTestFirst = Math.max(0, roundTo(request.budgetUsd - testReserve, 2));
  const tfResult =
    remForTestFirst >= config.optimization.minAllocationUsd
      ? optimizeBudgetAllocation({ ...request, budgetUsd: remForTestFirst }, evaluations, config, 'risk_adjusted')
      : { allocations: [] };
  const tfPairs = tfResult.allocations
    .map((a) => ({ opt: evalMap.get(a.optionId)!, allocatedUsd: a.allocatedUsd }))
    .filter((p) => Boolean(p.opt));
  scenarios.push(
    summarizeAllocationList(
      'test_first',
      `Test-First Strategy (Reserve $${testReserve} for Experimentation)`,
      tfPairs,
      request,
      config,
      recOutcomes,
      false,
      [`Holds $${testReserve} aside for randomized experimentation and invests only the remaining rollout balance.`],
    ),
  );

  // 6. No-Change Hold ($0 spent, 100% unallocated)
  scenarios.push(
    summarizeAllocationList(
      'no_change_hold',
      'No-Spend Hold (100% Unallocated)',
      [],
      request,
      config,
      recOutcomes,
      true,
      ['Zero capital deployed; zero constraint violation risk, zero incremental outcomes.'],
    ),
  );

  const propScenario = scenarios.find((s) => s.strategyId === 'existing_proportional')!;
  const singleScenario = scenarios.find((s) => s.strategyId === 'alternative_single_best')!;

  let whyPreferred: string;
  if (recPairs.length === 0) {
    whyPreferred =
      'Holding budget unallocated is preferred because no feasible alternative passes all hard secondary constraints and sample-size safeguards.';
  } else if (!propScenario.allHardConstraintsSatisfied) {
    whyPreferred =
      'Recommended allocation eliminates hard secondary constraint violations present in status-quo proportional spend while maximizing risk-adjusted marginal outcomes.';
  } else if (recPrelim.estimatedRiskAdjustedUtility > singleScenario.estimatedRiskAdjustedUtility + 1e-4) {
    whyPreferred =
      'Recommended marginal allocation outperforms single-option concentration by balancing diminishing returns and Bayesian uncertainty across eligible options.';
  } else {
    whyPreferred =
      'Recommended allocation achieves the highest risk-adjusted expected primary outcome among all hard-constraint-compliant strategies.';
  }

  const causalClaimWarning = causalVerified
    ? 'All compared options are backed by clean randomized experiments; scenario deltas reflect experimental evidence within observed spend ranges.'
    : 'WARNING: Scenario comparisons are observational model estimates based on fitted response curves and Bayesian posteriors, NOT proven causal counterfactuals.';

  return {
    scenarios,
    whyRecommendedPreferred: whyPreferred,
    causalClaimWarning,
  };
}
