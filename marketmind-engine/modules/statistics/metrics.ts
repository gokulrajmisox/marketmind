import {
  CalculatedMetric,
  EngineConfig,
  MarketingRequest,
  NormalizedPerformanceRecord,
  OutlierAnalysis,
  TemporalDiagnostics,
} from '../domain/types';
import { gammaQuantile, median, normalInvCdf, quantileSorted, roundTo } from './mathUtils';

/**
 * Wilson score confidence interval for a binomial proportion (in [0, 1]).
 */
export function wilsonScoreInterval(
  successes: number,
  trials: number,
  confidenceLevel = 0.95,
): { low: number; high: number } | null {
  if (trials <= 0 || successes < 0 || successes > trials) return null;
  const z = normalInvCdf(1 - (1 - confidenceLevel) / 2);
  const p = successes / trials;
  const denom = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denom;
  return {
    low: Math.max(0, roundTo(center - half, 6)),
    high: Math.min(1, roundTo(center + half, 6)),
  };
}

/**
 * Exact Poisson-rate confidence interval for outcomes per dollar (k outcomes over S dollars).
 */
export function poissonRateInterval(
  outcomes: number,
  exposureSpend: number,
  confidenceLevel = 0.95,
): { low: number; high: number } | null {
  if (exposureSpend <= 0 || outcomes < 0) return null;
  const alpha = 1 - confidenceLevel;
  const lowCount = outcomes === 0 ? 0 : gammaQuantile(alpha / 2, outcomes, 1);
  const highCount = gammaQuantile(1 - alpha / 2, outcomes + 1, 1);
  return {
    low: roundTo(lowCount / exposureSpend, 6),
    high: roundTo(highCount / exposureSpend, 6),
  };
}

/**
 * Pooled weighted primary metric calculation aligned strictly with request.objective.
 * Never uses unweighted averages across heterogeneous denominators.
 */
export function computePooledPrimaryMetric(
  records: NormalizedPerformanceRecord[],
  request: MarketingRequest,
  config: EngineConfig,
  effectiveUnitContributionUsd: number | null,
): CalculatedMetric {
  const valid = records.filter(
    (r) =>
      !r.isDuplicate &&
      !r.isStale &&
      r.successEvent === request.successEvent &&
      Number.isFinite(r.spendUsd) &&
      r.spendUsd >= 0,
  );

  const sourceIds = valid.map((r) => r.recordId);
  const windowLabel =
    valid.length > 0
      ? `${valid.map((r) => r.reportingStart).sort()[0]}..${valid.map((r) => r.reportingEnd).sort().slice(-1)[0]}`
      : 'none';

  if (valid.length === 0) {
    return {
      name: request.objective,
      value: null,
      unit: request.objective === 'cost_per_outcome' ? 'USD/outcome' : request.objective === 'net_value' ? 'USD' : 'outcomes/USD',
      numerator: null,
      denominator: null,
      reportingWindow: windowLabel,
      sourceObservations: [],
      missingValueHandling: 'no_valid_non_stale_records',
      epistemicStatus: 'unsupported',
      ciLow: null,
      ciHigh: null,
    };
  }

  const totalSpend = valid.reduce((s, r) => s + r.spendUsd, 0);
  const totalOutcomes = valid.reduce((s, r) => s + r.confirmedOutcomes, 0);

  if (request.objective === 'cost_per_outcome') {
    if (totalOutcomes <= 0) {
      return {
        name: 'cost_per_outcome',
        value: null,
        unit: 'USD/outcome',
        numerator: roundTo(totalSpend, 4),
        denominator: 0,
        reportingWindow: windowLabel,
        sourceObservations: sourceIds,
        missingValueHandling: 'zero_confirmed_outcomes_undefined_cpo',
        epistemicStatus: 'observed',
        ciLow: null,
        ciHigh: null,
      };
    }
    const cpo = totalSpend / totalOutcomes;
    const rateCi = poissonRateInterval(totalOutcomes, totalSpend, config.statistics.confidenceLevel);
    return {
      name: 'cost_per_outcome',
      value: roundTo(cpo, 4),
      unit: 'USD/outcome',
      numerator: roundTo(totalSpend, 4),
      denominator: totalOutcomes,
      reportingWindow: windowLabel,
      sourceObservations: sourceIds,
      missingValueHandling: 'pooled_spend_over_pooled_outcomes',
      epistemicStatus: 'observed',
      ciLow: rateCi && rateCi.high > 0 ? roundTo(1 / rateCi.high, 4) : null,
      ciHigh: rateCi && rateCi.low > 0 ? roundTo(1 / rateCi.low, 4) : null,
    };
  }

  if (request.objective === 'max_confirmed_outcomes') {
    if (totalSpend <= 0) {
      return {
        name: 'outcomes_per_dollar',
        value: null,
        unit: 'outcomes/USD',
        numerator: totalOutcomes,
        denominator: 0,
        reportingWindow: windowLabel,
        sourceObservations: sourceIds,
        missingValueHandling: 'zero_spend_undefined_rate',
        epistemicStatus: 'observed',
        ciLow: null,
        ciHigh: null,
      };
    }
    const rate = totalOutcomes / totalSpend;
    const ci = poissonRateInterval(totalOutcomes, totalSpend, config.statistics.confidenceLevel);
    return {
      name: 'outcomes_per_dollar',
      value: roundTo(rate, 6),
      unit: 'outcomes/USD',
      numerator: totalOutcomes,
      denominator: roundTo(totalSpend, 4),
      reportingWindow: windowLabel,
      sourceObservations: sourceIds,
      missingValueHandling: 'pooled_outcomes_over_pooled_spend',
      epistemicStatus: 'observed',
      ciLow: ci?.low ?? null,
      ciHigh: ci?.high ?? null,
    };
  }

  // net_value objective: net contribution per dollar of spend (and total observed net value)
  if (effectiveUnitContributionUsd === null || totalSpend <= 0) {
    return {
      name: 'net_value_per_dollar',
      value: null,
      unit: 'USD_net/USD_spend',
      numerator: null,
      denominator: totalSpend > 0 ? roundTo(totalSpend, 4) : 0,
      reportingWindow: windowLabel,
      sourceObservations: sourceIds,
      missingValueHandling:
        effectiveUnitContributionUsd === null
          ? 'missing_outcome_value_usd_cannot_compute_net_value'
          : 'zero_spend_undefined_ratio',
      epistemicStatus: 'unsupported',
      ciLow: null,
      ciHigh: null,
    };
  }

  const incentive = request.incentiveCostUsd ?? 0;
  const netPerOutcome = effectiveUnitContributionUsd - incentive;
  const observedNetValue = totalOutcomes * netPerOutcome - totalSpend;
  const rateCi = poissonRateInterval(totalOutcomes, totalSpend, config.statistics.confidenceLevel);
  const netPerDollar = observedNetValue / totalSpend;

  return {
    name: 'net_value_per_dollar',
    value: roundTo(netPerDollar, 4),
    unit: 'USD_net/USD_spend',
    numerator: roundTo(observedNetValue, 4),
    denominator: roundTo(totalSpend, 4),
    reportingWindow: windowLabel,
    sourceObservations: sourceIds,
    missingValueHandling: 'pooled_net_contribution_minus_spend_over_spend',
    epistemicStatus: 'observed',
    ciLow: rateCi ? roundTo(rateCi.low * netPerOutcome - 1, 4) : null,
    ciHigh: rateCi ? roundTo(rateCi.high * netPerOutcome - 1, 4) : null,
  };
}

/**
 * Pooled weighted secondary rate metric (never averages rates without denominators).
 */
export function computePooledSecondaryMetric(
  records: NormalizedPerformanceRecord[],
  request: MarketingRequest,
  config: EngineConfig,
): CalculatedMetric {
  const valid = records.filter(
    (r) => !r.isDuplicate && !r.isStale && r.hasValidSecondaryDenominator,
  );
  const sourceIds = valid.map((r) => r.recordId);
  const windowLabel =
    valid.length > 0
      ? `${valid.map((r) => r.reportingStart).sort()[0]}..${valid.map((r) => r.reportingEnd).sort().slice(-1)[0]}`
      : 'none';

  if (valid.length === 0) {
    return {
      name: request.secondaryMetric,
      value: null,
      unit: 'percent',
      numerator: null,
      denominator: null,
      reportingWindow: windowLabel,
      sourceObservations: [],
      missingValueHandling: 'missing_or_invalid_secondary_denominator',
      epistemicStatus: 'unsupported',
      ciLow: null,
      ciHigh: null,
    };
  }

  const num = valid.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
  const den = valid.reduce((s, r) => s + (r.secondaryDenominator as number), 0);

  if (den <= 0) {
    return {
      name: request.secondaryMetric,
      value: null,
      unit: 'percent',
      numerator: num,
      denominator: 0,
      reportingWindow: windowLabel,
      sourceObservations: sourceIds,
      missingValueHandling: 'zero_pooled_denominator',
      epistemicStatus: 'unsupported',
      ciLow: null,
      ciHigh: null,
    };
  }

  const ratePct = (num / den) * 100;
  const ci = wilsonScoreInterval(num, den, config.statistics.confidenceLevel);

  return {
    name: request.secondaryMetric,
    value: roundTo(ratePct, 4),
    unit: 'percent',
    numerator: num,
    denominator: den,
    reportingWindow: windowLabel,
    sourceObservations: sourceIds,
    missingValueHandling: 'pooled_weighted_numerator_over_denominator',
    epistemicStatus: 'observed',
    ciLow: ci ? roundTo(ci.low * 100, 4) : null,
    ciHigh: ci ? roundTo(ci.high * 100, 4) : null,
  };
}

/**
 * Outlier detection using both IQR and modified MAD z-score on outcomes per dollar.
 * Preserves raw and adjusted metrics without silently deleting observations.
 */
export function detectOutliers(
  records: NormalizedPerformanceRecord[],
  config: EngineConfig,
): OutlierAnalysis {
  const valid = records.filter(
    (r) => !r.isDuplicate && !r.isStale && r.outcomesPerDollar !== null && r.spendUsd > 0,
  );
  if (valid.length < 4) {
    const rawRate =
      valid.length > 0
        ? roundTo(
            valid.reduce((s, r) => s + r.confirmedOutcomes, 0) /
              valid.reduce((s, r) => s + r.spendUsd, 0),
            6,
          )
        : null;
    return {
      method: 'IQR_and_MAD',
      outlierRecordIds: [],
      rawMetricValue: rawRate,
      adjustedMetricValue: rawRate,
      impactDelta: 0,
      notes: 'Fewer than 4 reporting periods; outlier flagging skipped to avoid false positives.',
    };
  }

  const values = valid.map((r) => r.outcomesPerDollar as number);
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const lowerFence = q1 - config.statistics.outlierIqrMultiplier * iqr;
  const upperFence = q3 + config.statistics.outlierIqrMultiplier * iqr;

  const med = median(values);
  const absDevs = values.map((v) => Math.abs(v - med));
  const mad = median(absDevs);

  const outlierIds: string[] = [];
  const inliers: NormalizedPerformanceRecord[] = [];

  for (const r of valid) {
    const v = r.outcomesPerDollar as number;
    const iqrFlag = iqr > 0 && (v < lowerFence || v > upperFence);
    const madZ = mad > 0 ? (0.6745 * Math.abs(v - med)) / mad : 0;
    const madFlag = mad > 0 && madZ > config.statistics.outlierMadZThreshold;

    if (iqrFlag || madFlag) {
      outlierIds.push(r.recordId);
    } else {
      inliers.push(r);
    }
  }

  const rawRate =
    valid.reduce((s, r) => s + r.confirmedOutcomes, 0) /
    valid.reduce((s, r) => s + r.spendUsd, 0);
  const adjustedRate =
    inliers.length > 0
      ? inliers.reduce((s, r) => s + r.confirmedOutcomes, 0) /
        inliers.reduce((s, r) => s + r.spendUsd, 0)
      : rawRate;

  return {
    method: 'IQR_and_MAD',
    outlierRecordIds: outlierIds,
    rawMetricValue: roundTo(rawRate, 6),
    adjustedMetricValue: roundTo(adjustedRate, 6),
    impactDelta: roundTo(adjustedRate - rawRate, 6),
    notes:
      outlierIds.length > 0
        ? `Flagged ${outlierIds.length} extreme period(s) (${outlierIds.join(', ')}); raw and adjusted rates preserved.`
        : 'No extreme outliers detected via IQR/MAD.',
  };
}

/**
 * Temporal stability & creative fatigue detection.
 * Requires >= fatigueMinPeriods periods and statistically significant negative slope (z <= threshold)
 * so random fluctuation is never mislabeled as creative fatigue.
 */
export function analyzeTemporalDynamics(
  records: NormalizedPerformanceRecord[],
  futureRecordsBlocked: number,
  config: EngineConfig,
): TemporalDiagnostics {
  const staleExcluded = records.filter((r) => !r.isDuplicate && r.isStale).length;
  const active = records
    .filter((r) => !r.isDuplicate && !r.isStale && r.outcomesPerDollar !== null)
    .sort((a, b) => a.reportingStart.localeCompare(b.reportingStart));

  const n = active.length;
  if (n < 2) {
    return {
      periodCount: n,
      trendDirection: 'insufficient_history',
      instabilityCv: null,
      creativeFatigueDetected: false,
      staleRecordsExcluded: staleExcluded,
      futureRecordsBlocked,
      notes: ['Insufficient multi-period history to estimate temporal trend or fatigue.'],
    };
  }

  const ys = active.map((r) => r.outcomesPerDollar as number);
  const xs = active.map((_, idx) => idx);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  const varianceY = ys.reduce((s, y) => s + (y - meanY) ** 2, 0) / (n - 1);
  const sdY = Math.sqrt(varianceY);
  const cv = meanY > 0 ? roundTo(sdY / meanY, 4) : null;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - meanX) ** 2;
    sxy += (xs[i] - meanX) * (ys[i] - meanY);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  const sse = ys.reduce((s, y, i) => s + (y - (intercept + slope * xs[i])) ** 2, 0);
  const seSlope = n > 2 && sxx > 0 ? Math.sqrt(sse / (n - 2) / sxx) : Number.POSITIVE_INFINITY;
  const slopeZ = Number.isFinite(seSlope) && seSlope > 0 ? slope / seSlope : 0;

  let trendDirection: TemporalDiagnostics['trendDirection'] = 'stable';
  if (n >= config.statistics.fatigueMinPeriods && slopeZ <= config.statistics.fatigueSlopeZThreshold) {
    trendDirection = 'deteriorating';
  } else if (n >= config.statistics.fatigueMinPeriods && slopeZ >= Math.abs(config.statistics.fatigueSlopeZThreshold)) {
    trendDirection = 'improving';
  }

  const creativeFatigueDetected =
    n >= config.statistics.fatigueMinPeriods &&
    slope < 0 &&
    slopeZ <= config.statistics.fatigueSlopeZThreshold;

  const notes: string[] = [];
  if (creativeFatigueDetected) {
    notes.push(
      `Statistically significant downward trend across ${n} periods (slope=${roundTo(slope, 5)}, t=${roundTo(slopeZ, 2)}): creative fatigue flagged.`,
    );
  } else {
    notes.push(
      `No statistically significant creative fatigue across ${n} periods (slope=${roundTo(slope, 5)}, t=${roundTo(slopeZ, 2)}).`,
    );
  }
  if (cv !== null && cv > 0.5) {
    notes.push(`High cross-period instability detected (CV=${cv}).`);
  }
  if (staleExcluded > 0) {
    notes.push(`Excluded ${staleExcluded} stale record(s) exceeding ${config.statistics.stalenessMaxDays}-day freshness window.`);
  }

  return {
    periodCount: n,
    trendDirection,
    instabilityCv: cv,
    creativeFatigueDetected,
    staleRecordsExcluded: staleExcluded,
    futureRecordsBlocked,
    notes,
  };
}
