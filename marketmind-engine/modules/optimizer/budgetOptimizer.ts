import {
  BudgetAllocationItem,
  EngineConfig,
  InlineFixedBookingOption,
  MarketingRequest,
  OptimizationMode,
  OptionEvaluation,
} from '../domain/types';
import { compareOperator, resolveActiveSharedCaps } from '../constraints/constraintEngine';
import {
  predictOutcomesAtSpend,
} from '../response/spendResponseModel';
import { roundTo } from '../statistics/mathUtils';

export interface OptimizationOutcome {
  allocations: BudgetAllocationItem[];
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  optimizerNotes: string[];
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
}

/**
 * Exact combinatorial solver for fixed non-proratable options and overlapping bundles
 * (e.g. case_293 account-wide 10% limit vs case_442 account-wide 10% + per-market 12% limit).
 */
export function evaluateFixedBookingCombinations(
  options: InlineFixedBookingOption[],
  request: MarketingRequest,
): NonNullable<OptimizationOutcome['inlineBundleAnalysis']> {
  const evaluatedCombinations: NonNullable<OptimizationOutcome['inlineBundleAnalysis']>['evaluatedCombinations'] = [];
  const n = options.length;
  const maxMask = 1 << n;

  for (let mask = 1; mask < maxMask; mask++) {
    const selected: InlineFixedBookingOption[] = [];
    let overlapConflict = false;

    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0) {
        selected.push(options[i]);
      }
    }

    for (let i = 0; i < selected.length; i++) {
      for (let j = i + 1; j < selected.length; j++) {
        if (selected[i].overlapsWith.includes(selected[j].optionId)) {
          overlapConflict = true;
        }
      }
    }
    if (overlapConflict) continue;

    const totalSpendUsd = roundTo(
      selected.reduce((s, o) => s + o.totalSpendUsd, 0),
      2,
    );
    const legs = selected.flatMap((o) => o.legs);
    const totalOutcomes = legs.reduce((s, l) => s + l.projectedOutcomes, 0);
    const totalSecNum = legs.reduce((s, l) => s + l.projectedSecondaryNumerator, 0);
    const totalSecDen = legs.reduce((s, l) => s + l.projectedSecondaryDenominator, 0);
    const combinedSecondaryRatePct =
      totalSecDen > 0 ? roundTo((totalSecNum / totalSecDen) * 100, 4) : Number.POSITIVE_INFINITY;

    const marketTotals = new Map<string, { num: number; den: number }>();
    for (const leg of legs) {
      const cur = marketTotals.get(leg.market) ?? { num: 0, den: 0 };
      cur.num += leg.projectedSecondaryNumerator;
      cur.den += leg.projectedSecondaryDenominator;
      marketTotals.set(leg.market, cur);
    }

    const perMarketRatesPct: Record<string, number> = {};
    let passesPerMarketLimit = true;
    for (const [market, stats] of marketTotals.entries()) {
      const rate = stats.den > 0 ? roundTo((stats.num / stats.den) * 100, 4) : Number.POSITIVE_INFINITY;
      perMarketRatesPct[market] = rate;
      if (
        request.inlineFacts.perMarketSecondaryLimitPct !== undefined &&
        !compareOperator(rate, request.secondaryOperator, request.inlineFacts.perMarketSecondaryLimitPct)
      ) {
        passesPerMarketLimit = false;
      }
    }

    const passesAccountLimit = compareOperator(
      combinedSecondaryRatePct,
      request.secondaryOperator,
      request.secondaryLimitPct,
    );
    const feasibleWithinBudget = totalSpendUsd <= request.budgetUsd + 1e-9;

    evaluatedCombinations.push({
      combinationIds: selected.map((o) => o.optionId),
      totalSpendUsd,
      totalOutcomes,
      combinedSecondaryRatePct,
      perMarketRatesPct,
      passesAccountLimit,
      passesPerMarketLimit,
      feasibleWithinBudget,
    });
  }

  const feasible = evaluatedCombinations.filter(
    (c) => c.feasibleWithinBudget && c.passesAccountLimit && c.passesPerMarketLimit,
  );
  feasible.sort((a, b) => {
    if (b.totalOutcomes !== a.totalOutcomes) return b.totalOutcomes - a.totalOutcomes;
    return a.totalSpendUsd - b.totalSpendUsd;
  });

  return {
    evaluatedCombinations,
    bestFeasibleCombinationIds: feasible.length > 0 ? feasible[0].combinationIds : null,
    blockedByMissingExternalScope: false,
  };
}

/**
 * Evaluates risk-adjusted cumulative expected outcomes and utility at a given spend level,
 * integrating fitted Hill/Log spend-response curves, Bayesian posterior uncertainty,
 * and confirmed creative fatigue discounts.
 */
export function evaluateOptionAtSpend(
  opt: OptionEvaluation,
  spendUsd: number,
  request: MarketingRequest,
  mode: OptimizationMode,
  lambda: number,
): { expectedOutcomes: number; riskAdjustedOutcomes: number; utility: number; netValueUsd: number | null } {
  if (spendUsd <= 0) {
    return { expectedOutcomes: 0, riskAdjustedOutcomes: 0, utility: 0, netValueUsd: 0 };
  }

  const rawExpected = predictOutcomesAtSpend(opt.spendResponse, spendUsd);
  const fatigueMultiplier = opt.creativeFatigue.status === 'confirmed_fatigue' ? 0.85 : 1.0;
  const expectedOutcomes = rawExpected * fatigueMultiplier;

  const postMean = opt.outcomeRatePosterior.mean ?? 0;
  const postSd = opt.outcomeRatePosterior.sd ?? 0;
  const relSd = postMean > 0 ? Math.min(0.95, postSd / postMean) : 0.5;

  let riskAdjustedOutcomes: number;
  if (mode === 'expected_value') {
    riskAdjustedOutcomes = expectedOutcomes;
  } else if (mode === 'robust_worst_case') {
    const lowRatio =
      postMean > 0 && opt.outcomeRatePosterior.credibleIntervalLow !== null
        ? Math.max(0.1, opt.outcomeRatePosterior.credibleIntervalLow / postMean)
        : Math.max(0.1, 1 - 1.96 * relSd);
    riskAdjustedOutcomes = expectedOutcomes * lowRatio;
  } else {
    const effLambda = mode === 'conservative' ? Math.max(1.5, lambda * 3) : lambda;
    riskAdjustedOutcomes = Math.max(0, expectedOutcomes * (1 - effLambda * relSd));
  }

  const unitValue = opt.effectiveContributionPerOutcomeUsd;
  const incentive = request.incentiveCostUsd ?? 0;
  const netValueUsd =
    unitValue !== null ? riskAdjustedOutcomes * (unitValue - incentive) - spendUsd : null;

  let utility: number;
  if (request.objective === 'net_value') {
    utility = netValueUsd ?? Number.NEGATIVE_INFINITY;
  } else {
    // Both max_confirmed_outcomes and cost_per_outcome maximize risk-adjusted outcomes per unit budget
    utility = riskAdjustedOutcomes;
  }

  return { expectedOutcomes, riskAdjustedOutcomes, utility, netValueUsd };
}

/**
 * Computes the effective upper spend bound for an option considering explicit caps,
 * safe extrapolation bounds, and confirmed creative fatigue caps.
 */
export function computeOptionMaxSpend(
  opt: OptionEvaluation,
  config: EngineConfig,
  mode: OptimizationMode,
): number {
  const bounds: number[] = [];
  if (opt.adCapUsd !== null && opt.adCapUsd >= 0) {
    bounds.push(opt.adCapUsd);
  }
  const extrapCap =
    mode === 'conservative'
      ? roundTo(opt.spendResponse.safeExtrapolationCapUsd * 0.75, 2)
      : opt.spendResponse.safeExtrapolationCapUsd;
  if (extrapCap > 0) {
    bounds.push(extrapCap);
  } else if (opt.totalSpendUsd > 0) {
    bounds.push(roundTo(opt.totalSpendUsd * config.optimization.conservativeSpendCapRatio, 2));
  }

  // Confirmed creative fatigue limits scale-up to 75% of max observed period spend
  if (opt.creativeFatigue.status === 'confirmed_fatigue' && opt.spendResponse.maxObservedSpendUsd > 0) {
    bounds.push(roundTo(opt.spendResponse.maxObservedSpendUsd * 0.75, 2));
  }

  return bounds.length > 0 ? Math.max(0, Math.min(...bounds)) : 0;
}

/**
 * STAGE 7B / Section 06: Risk-Aware Nonlinear Marginal Constrained Budget Optimizer.
 * Uses incremental water-filling over fitted spend-response curves so diminishing returns
 * automatically diversify spend across eligible options while strictly respecting
 * ad caps, market caps, effective-date shared caps, safe extrapolation bounds, and
 * legitimate unallocated budget.
 */
export function optimizeBudgetAllocation(
  request: MarketingRequest,
  evaluations: OptionEvaluation[],
  config: EngineConfig,
  overrideMode?: OptimizationMode,
): OptimizationOutcome {
  const notes: string[] = [];
  const eligible = evaluations.filter((e) => e.eligibleForAllocation);

  if (eligible.length === 0) {
    notes.push(
      'No options passed eligibility, sample sufficiency, and hard secondary constraints; 100% of budget remains unallocated.',
    );
    return {
      allocations: [],
      totalAllocatedUsd: 0,
      unallocatedUsd: roundTo(request.budgetUsd, config.optimization.currencyPrecision),
      optimizerNotes: notes,
    };
  }

  // Mode A: Single complete block or full-budget reservation alternatives
  if (request.inlineFacts.completeBlockOnly || request.inlineFacts.fullBudgetAlternatives) {
    return solveSingleCompleteBlock(request, eligible, config);
  }

  // Mode B: Risk-aware incremental marginal optimization over spend-response curves
  const mode: OptimizationMode = overrideMode ?? config.optimization.mode ?? 'risk_adjusted';
  const lambda = config.optimization.riskAversionLambda;
  const stepUsd = Math.max(0.5, config.optimization.marginalStepUsd ?? 1);

  const activeSharedCaps = resolveActiveSharedCaps(request.inlineFacts.datedSharedCaps, request.asOf);
  const sharedCapRemaining = new Map<string, number>();
  for (const sc of activeSharedCaps) {
    sharedCapRemaining.set([...sc.adIds].sort().join('+'), sc.capUsd);
  }

  const maxSpendByOption = new Map<string, number>();
  const allocByOption = new Map<string, number>();
  const marketUsed = new Map<string, number>();

  for (const opt of eligible) {
    maxSpendByOption.set(opt.optionId, computeOptionMaxSpend(opt, config, mode));
    allocByOption.set(opt.optionId, 0);
  }

  let remainingBudget = roundTo(request.budgetUsd, config.optimization.currencyPrecision);

  const maxIterations = Math.ceil(request.budgetUsd / stepUsd) + eligible.length + 10;
  for (let iter = 0; iter < maxIterations && remainingBudget >= 0.01; iter++) {
    let bestOpt: OptionEvaluation | null = null;
    let bestMarginalGainPerDollar = 0;
    let bestDeltaUsd = 0;

    for (const opt of eligible) {
      const currentSpend = allocByOption.get(opt.optionId) ?? 0;
      const optCap = maxSpendByOption.get(opt.optionId) ?? 0;
      let headroom = Math.min(remainingBudget, optCap - currentSpend);

      if (opt.marketCapUsd !== null) {
        const usedM = marketUsed.get(opt.market) ?? 0;
        headroom = Math.min(headroom, opt.marketCapUsd - usedM);
      }
      for (const sc of activeSharedCaps) {
        if (sc.adIds.includes(opt.adId)) {
          const key = [...sc.adIds].sort().join('+');
          headroom = Math.min(headroom, sharedCapRemaining.get(key) ?? 0);
        }
      }

      if (headroom < 0.01) continue;
      const delta = Math.min(stepUsd, headroom);

      const before = evaluateOptionAtSpend(opt, currentSpend, request, mode, lambda);
      const after = evaluateOptionAtSpend(opt, currentSpend + delta, request, mode, lambda);
      const marginalUtility = after.utility - before.utility;
      const gainPerDollar = marginalUtility / delta;

      if (request.objective === 'net_value' && config.optimization.requirePositiveNetValue && gainPerDollar <= 0) {
        continue;
      }

      if (
        gainPerDollar > bestMarginalGainPerDollar + 1e-12 ||
        (Math.abs(gainPerDollar - bestMarginalGainPerDollar) <= 1e-12 &&
          bestOpt !== null &&
          opt.evidenceQualityScore > bestOpt.evidenceQualityScore)
      ) {
        bestOpt = opt;
        bestMarginalGainPerDollar = gainPerDollar;
        bestDeltaUsd = delta;
      }
    }

    if (!bestOpt || bestDeltaUsd < 0.01 || bestMarginalGainPerDollar <= 0) {
      break;
    }

    const nextSpend = roundTo((allocByOption.get(bestOpt.optionId) ?? 0) + bestDeltaUsd, 4);
    allocByOption.set(bestOpt.optionId, nextSpend);
    marketUsed.set(bestOpt.market, roundTo((marketUsed.get(bestOpt.market) ?? 0) + bestDeltaUsd, 4));
    remainingBudget = roundTo(Math.max(0, remainingBudget - bestDeltaUsd), 4);

    for (const sc of activeSharedCaps) {
      if (sc.adIds.includes(bestOpt.adId)) {
        const key = [...sc.adIds].sort().join('+');
        sharedCapRemaining.set(key, Math.max(0, roundTo((sharedCapRemaining.get(key) ?? 0) - bestDeltaUsd, 4)));
      }
    }
  }

  const allocations: BudgetAllocationItem[] = [];
  for (const opt of eligible) {
    const allocatedUsd = roundTo(allocByOption.get(opt.optionId) ?? 0, config.optimization.currencyPrecision);
    if (allocatedUsd < config.optimization.minAllocationUsd) continue;

    const evalRes = evaluateOptionAtSpend(opt, allocatedUsd, request, mode, lambda);
    const postMean = opt.outcomeRatePosterior.mean ?? 0;
    const scaleFactor =
      postMean > 0 && allocatedUsd > 0 ? evalRes.expectedOutcomes / (allocatedUsd * postMean) : 1;

    const ciLowOut =
      opt.outcomeRatePosterior.credibleIntervalLow !== null
        ? roundTo(allocatedUsd * opt.outcomeRatePosterior.credibleIntervalLow * scaleFactor, 2)
        : null;
    const ciHighOut =
      opt.outcomeRatePosterior.credibleIntervalHigh !== null
        ? roundTo(allocatedUsd * opt.outcomeRatePosterior.credibleIntervalHigh * scaleFactor, 2)
        : null;

    allocations.push({
      optionId: opt.optionId,
      adId: opt.adId,
      creativeId: opt.creativeId,
      market: opt.market,
      allocatedUsd,
      objectiveContribution: roundTo(evalRes.utility, 4),
      estimatedOutcomes: roundTo(evalRes.expectedOutcomes, 2),
      estimatedNetValueUsd: evalRes.netValueUsd !== null ? roundTo(evalRes.netValueUsd, 2) : null,
      uncertaintyRange: {
        low: ciLowOut,
        high: ciHighOut,
        unit: request.successEvent,
      },
      constraintStatus: opt.constraintCheck.verdict,
      evidenceReferences: opt.recordIds.map((id) => `ev_perf_${id}`),
      epistemicStatus: 'predicted',
      rationale: `Allocated $${allocatedUsd} to ${opt.optionId} (${opt.market}) via ${mode} marginal optimization (response=${opt.spendResponse.modelType}, secondary=${opt.constraintCheck.feasibilityClass}, P=${roundTo((opt.constraintCheck.riskAwareProbabilityCompliant ?? 0) * 100, 1)}%).`,
    });
  }

  allocations.sort((a, b) => b.allocatedUsd - a.allocatedUsd);

  const totalAllocatedUsd = roundTo(
    allocations.reduce((s, a) => s + a.allocatedUsd, 0),
    config.optimization.currencyPrecision,
  );
  const unallocatedUsd = roundTo(
    Math.max(0, request.budgetUsd - totalAllocatedUsd),
    config.optimization.currencyPrecision,
  );

  if (unallocatedUsd > 0) {
    notes.push(
      `Retained $${unallocatedUsd} unallocated due to diminishing marginal returns, active ad/market/shared caps, creative fatigue limits, or safe extrapolation bounds.`,
    );
  }

  return {
    allocations,
    totalAllocatedUsd,
    unallocatedUsd,
    optimizerNotes: notes,
  };
}

function solveSingleCompleteBlock(
  request: MarketingRequest,
  eligible: OptionEvaluation[],
  config: EngineConfig,
): OptimizationOutcome {
  const notes: string[] = [];
  const candidates: Array<{
    opt: OptionEvaluation;
    quoteUsd: number;
    projectedWholeOutcomes: number;
    projectedNetValueUsd: number | null;
    score: number;
  }> = [];

  for (const opt of eligible) {
    const quoteUsd = opt.quotedBlockBudgetUsd ?? request.budgetUsd;
    if (quoteUsd > request.budgetUsd + 1e-9) {
      notes.push(`Skipped complete block ${opt.optionId}: quoted amount $${quoteUsd} exceeds budget $${request.budgetUsd}.`);
      continue;
    }
    if (opt.totalSpendUsd <= 0) continue;

    // Exact benchmark projection rule: floor(quote * historical_outcomes / historical_spend)
    const projectedWholeOutcomes = Math.floor((quoteUsd * opt.totalConfirmedOutcomes) / opt.totalSpendUsd);

    let projectedNetValueUsd: number | null = null;
    if (request.objective === 'net_value') {
      const unitValue = opt.effectiveContributionPerOutcomeUsd;
      const incentive = request.incentiveCostUsd ?? 0;
      if (unitValue === null) {
        notes.push(`Skipped ${opt.optionId}: missing signed per-outcome contribution value.`);
        continue;
      }
      projectedNetValueUsd = roundTo(projectedWholeOutcomes * (unitValue - incentive) - quoteUsd, 2);
      if (projectedNetValueUsd <= 0) {
        notes.push(
          `Excluded ${opt.optionId}: projected net value $${projectedNetValueUsd} is non-positive (${projectedWholeOutcomes} outcomes * ($${unitValue} - $${incentive}) - $${quoteUsd}).`,
        );
        continue;
      }
    }

    const score =
      request.objective === 'net_value'
        ? (projectedNetValueUsd as number)
        : request.objective === 'max_confirmed_outcomes'
          ? projectedWholeOutcomes
          : projectedWholeOutcomes > 0
            ? -(quoteUsd / projectedWholeOutcomes)
            : Number.NEGATIVE_INFINITY;

    candidates.push({ opt, quoteUsd, projectedWholeOutcomes, projectedNetValueUsd, score });
  }

  if (candidates.length === 0) {
    notes.push('No complete-block alternative satisfied budget, hard secondary constraint, and positive value requirements; full budget left unallocated.');
    return {
      allocations: [],
      totalAllocatedUsd: 0,
      unallocatedUsd: roundTo(request.budgetUsd, config.optimization.currencyPrecision),
      optimizerNotes: notes,
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const winner = candidates[0];
  const ciLow =
    winner.opt.outcomeRatePosterior.credibleIntervalLow !== null
      ? Math.floor(winner.quoteUsd * winner.opt.outcomeRatePosterior.credibleIntervalLow)
      : null;
  const ciHigh =
    winner.opt.outcomeRatePosterior.credibleIntervalHigh !== null
      ? Math.floor(winner.quoteUsd * winner.opt.outcomeRatePosterior.credibleIntervalHigh)
      : null;

  const allocation: BudgetAllocationItem = {
    optionId: winner.opt.optionId,
    adId: winner.opt.adId,
    creativeId: winner.opt.creativeId,
    market: winner.opt.market,
    allocatedUsd: roundTo(winner.quoteUsd, 2),
    objectiveContribution: roundTo(winner.score, 4),
    estimatedOutcomes: winner.projectedWholeOutcomes,
    estimatedNetValueUsd: winner.projectedNetValueUsd,
    uncertaintyRange: {
      low: ciLow,
      high: ciHigh,
      unit: request.successEvent,
    },
    constraintStatus: winner.opt.constraintCheck.verdict,
    evidenceReferences: winner.opt.recordIds.map((id) => `ev_perf_${id}`),
    epistemicStatus: 'predicted',
    rationale: `Selected complete block ${winner.opt.optionId} ($${winner.quoteUsd}): projected ${winner.projectedWholeOutcomes} whole outcomes${winner.projectedNetValueUsd !== null ? `, projected net value $${winner.projectedNetValueUsd}` : ''}.`,
  };

  return {
    allocations: [allocation],
    totalAllocatedUsd: allocation.allocatedUsd,
    unallocatedUsd: roundTo(request.budgetUsd - allocation.allocatedUsd, 2),
    optimizerNotes: notes,
  };
}
