import { EngineConfig, PosteriorSummary } from '../domain/types';
import { betaCdf, betaQuantile, gammaQuantile, roundTo } from '../statistics/mathUtils';

export interface HierarchicalRatePool {
  campaignId: string;
  objective: string;
  successEvent: string;
  groupSize: number;
  pooledRate: number;
  pooledWeight: number;
}

/**
 * Beta-Binomial posterior for bounded proportions in [0, 1] (secondary rates, conversion rates).
 * Uses explicit prior parameters and computes prior-sensitivity spread so small samples never hide prior assumptions.
 */
export function estimateBetaBinomialPosterior(
  events: number | null,
  trials: number | null,
  config: EngineConfig,
  hierarchicalPriorRate?: { mean: number; strength: number; groupSize: number } | null,
): PosteriorSummary {
  if (
    events === null ||
    trials === null ||
    !Number.isFinite(events) ||
    !Number.isFinite(trials) ||
    trials <= 0 ||
    events < 0 ||
    events > trials
  ) {
    return {
      distribution: 'none',
      mean: null,
      sd: null,
      credibleIntervalLow: null,
      credibleIntervalHigh: null,
      priorDescription: 'unavailable_missing_denominator',
      priorSensitivitySpread: null,
      hierarchicalShrinkageApplied: false,
      effectiveSampleSize: 0,
      epistemicStatus: 'unsupported',
    };
  }

  let priorA = config.bayesian.betaPriorAlpha;
  let priorB = config.bayesian.betaPriorBeta;
  let hierarchicalApplied = false;
  let priorDesc = `Beta(${priorA}, ${priorB}) uninformative baseline`;

  if (
    config.bayesian.hierarchicalShrinkageEnabled &&
    hierarchicalPriorRate &&
    hierarchicalPriorRate.groupSize >= config.bayesian.minGroupSizeForHierarchy &&
    hierarchicalPriorRate.mean > 0 &&
    hierarchicalPriorRate.mean < 1
  ) {
    const k = Math.max(2, Math.min(10, hierarchicalPriorRate.strength));
    priorA = roundTo(hierarchicalPriorRate.mean * k, 4);
    priorB = roundTo((1 - hierarchicalPriorRate.mean) * k, 4);
    hierarchicalApplied = true;
    priorDesc = `Empirical-Bayes Beta(${priorA}, ${priorB}) pooled across ${hierarchicalPriorRate.groupSize} same-campaign/same-objective options`;
  }

  const postA = priorA + events;
  const postB = priorB + (trials - events);
  const mean = postA / (postA + postB);
  const variance = (postA * postB) / ((postA + postB) ** 2 * (postA + postB + 1));
  const sd = Math.sqrt(variance);

  const tail = (1 - config.statistics.confidenceLevel) / 2;
  const ciLow = betaQuantile(tail, postA, postB);
  const ciHigh = betaQuantile(1 - tail, postA, postB);

  // Prior sensitivity check across configured prior strength multipliers
  const sensitivityMeans = config.bayesian.priorSensitivityAlphaMultipliers.map((mult) => {
    const aM = priorA * mult + events;
    const bM = priorB * mult + (trials - events);
    return aM / (aM + bM);
  });
  const spread = Math.max(...sensitivityMeans) - Math.min(...sensitivityMeans);

  return {
    distribution: 'beta_binomial',
    mean: roundTo(mean, 6),
    sd: roundTo(sd, 6),
    credibleIntervalLow: roundTo(ciLow, 6),
    credibleIntervalHigh: roundTo(ciHigh, 6),
    priorDescription: priorDesc,
    priorSensitivitySpread: roundTo(spread, 6),
    hierarchicalShrinkageApplied: hierarchicalApplied,
    effectiveSampleSize: roundTo(postA + postB, 2),
    epistemicStatus: 'estimated',
  };
}

/**
 * Exact posterior probability P(rate <= threshold) or P(rate >= threshold) under Beta(postA, postB).
 */
export function betaPosteriorComplianceProbability(
  events: number,
  trials: number,
  thresholdFraction: number,
  operator: '<=' | '<' | '>=' | '>' | '=',
  config: EngineConfig,
  hierarchicalPriorRate?: { mean: number; strength: number; groupSize: number } | null,
): number {
  let priorA = config.bayesian.betaPriorAlpha;
  let priorB = config.bayesian.betaPriorBeta;
  if (
    config.bayesian.hierarchicalShrinkageEnabled &&
    hierarchicalPriorRate &&
    hierarchicalPriorRate.groupSize >= config.bayesian.minGroupSizeForHierarchy &&
    hierarchicalPriorRate.mean > 0 &&
    hierarchicalPriorRate.mean < 1
  ) {
    const k = Math.max(2, Math.min(10, hierarchicalPriorRate.strength));
    priorA = hierarchicalPriorRate.mean * k;
    priorB = (1 - hierarchicalPriorRate.mean) * k;
  }

  const postA = priorA + events;
  const postB = priorB + (trials - events);
  const cdfAtThreshold = betaCdf(thresholdFraction, postA, postB);

  if (operator === '<=' || operator === '<') {
    return roundTo(cdfAtThreshold, 6);
  }
  if (operator === '>=' || operator === '>') {
    return roundTo(1 - cdfAtThreshold, 6);
  }
  // For '=' check probability mass within +/- 0.5 percentage points
  const eps = 0.005;
  const upper = betaCdf(Math.min(1, thresholdFraction + eps), postA, postB);
  const lower = betaCdf(Math.max(0, thresholdFraction - eps), postA, postB);
  return roundTo(Math.max(0, upper - lower), 6);
}

/**
 * Gamma-Poisson posterior for count rate (confirmed outcomes per USD spent).
 * Appropriate for non-binomial count outcomes per dollar exposure.
 */
export function estimateGammaPoissonPosterior(
  confirmedOutcomes: number,
  spendUsd: number,
  config: EngineConfig,
  hierarchicalRate?: { meanRate: number; pseudoSpend: number; groupSize: number } | null,
): PosteriorSummary {
  if (!Number.isFinite(spendUsd) || spendUsd <= 0 || confirmedOutcomes < 0) {
    return {
      distribution: 'none',
      mean: null,
      sd: null,
      credibleIntervalLow: null,
      credibleIntervalHigh: null,
      priorDescription: 'unavailable_zero_or_invalid_spend',
      priorSensitivitySpread: null,
      hierarchicalShrinkageApplied: false,
      effectiveSampleSize: 0,
      epistemicStatus: 'unsupported',
    };
  }

  let priorShape = config.bayesian.gammaPriorAlpha;
  let priorRate = config.bayesian.gammaPriorBeta;
  let hierarchicalApplied = false;
  let priorDesc = `Gamma(shape=${priorShape}, rate=${priorRate}) weakly informative prior`;

  if (
    config.bayesian.hierarchicalShrinkageEnabled &&
    hierarchicalRate &&
    hierarchicalRate.groupSize >= config.bayesian.minGroupSizeForHierarchy &&
    hierarchicalRate.meanRate > 0
  ) {
    const pseudoSpend = Math.max(10, Math.min(50, hierarchicalRate.pseudoSpend));
    priorShape = roundTo(Math.max(0.5, hierarchicalRate.meanRate * pseudoSpend), 4);
    priorRate = roundTo(pseudoSpend, 4);
    hierarchicalApplied = true;
    priorDesc = `Empirical-Bayes Gamma(shape=${priorShape}, rate=${priorRate}) pooled across ${hierarchicalRate.groupSize} same-campaign/same-objective options`;
  }

  const postShape = priorShape + confirmedOutcomes;
  const postRate = priorRate + spendUsd;
  const mean = postShape / postRate;
  const sd = Math.sqrt(postShape) / postRate;

  const tail = (1 - config.statistics.confidenceLevel) / 2;
  const ciLow = gammaQuantile(tail, postShape, postRate);
  const ciHigh = gammaQuantile(1 - tail, postShape, postRate);

  const sensitivityMeans = config.bayesian.priorSensitivityAlphaMultipliers.map((mult) => {
    const s = priorShape * mult + confirmedOutcomes;
    const r = priorRate * mult + spendUsd;
    return s / r;
  });
  const spread = Math.max(...sensitivityMeans) - Math.min(...sensitivityMeans);

  return {
    distribution: 'gamma_poisson',
    mean: roundTo(mean, 6),
    sd: roundTo(sd, 6),
    credibleIntervalLow: roundTo(ciLow, 6),
    credibleIntervalHigh: roundTo(ciHigh, 6),
    priorDescription: priorDesc,
    priorSensitivitySpread: roundTo(spread, 6),
    hierarchicalShrinkageApplied: hierarchicalApplied,
    effectiveSampleSize: roundTo(confirmedOutcomes, 2),
    epistemicStatus: 'estimated',
  };
}

/**
 * Computes a bounded evidence quality score in [0, 1] reflecting volume,
 * freshness, denominator completeness, and low prior sensitivity.
 */
export function computeEvidenceQualityScore(params: {
  confirmedOutcomes: number;
  minGate: number;
  secondaryDenominator: number | null;
  hasValidSecondaryDenominator: boolean;
  priorSensitivitySpread: number | null;
  outcomePosteriorMean: number | null;
  staleRecordsExcluded: number;
  outlierCount: number;
}): number {
  let score = 0;

  // Outcome sample strength (up to 0.45)
  const gate = Math.max(1, params.minGate);
  score += 0.45 * Math.min(1, params.confirmedOutcomes / (gate * 1.5));

  // Secondary denominator validity & volume (up to 0.30)
  if (params.hasValidSecondaryDenominator && params.secondaryDenominator && params.secondaryDenominator > 0) {
    score += 0.30 * Math.min(1, params.secondaryDenominator / 50);
  }

  // Prior insensitivity (up to 0.15)
  if (
    params.priorSensitivitySpread !== null &&
    params.outcomePosteriorMean !== null &&
    params.outcomePosteriorMean > 0
  ) {
    const relSpread = params.priorSensitivitySpread / params.outcomePosteriorMean;
    score += 0.15 * Math.max(0, 1 - Math.min(1, relSpread * 2));
  }

  // Data cleanliness bonus (up to 0.10)
  const penalty = Math.min(0.10, params.staleRecordsExcluded * 0.03 + params.outlierCount * 0.03);
  score += Math.max(0, 0.10 - penalty);

  return roundTo(Math.max(0, Math.min(1, score)), 4);
}
