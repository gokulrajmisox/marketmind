import {
  CreativeFatigueReport,
  EngineConfig,
  NormalizedPerformanceRecord,
} from '../domain/types';
import { daysBetweenIso } from '../evidence/normalizer';
import { roundTo } from '../statistics/mathUtils';

function olsSlopeAndT(ys: number[]): { slope: number; tStat: number } | null {
  const n = ys.length;
  if (n < 3) return null;
  const xs = ys.map((_, i) => i);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - meanX) ** 2;
    sxy += (xs[i] - meanX) * (ys[i] - meanY);
  }
  if (sxx <= 0) return null;
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const sse = ys.reduce((s, y, i) => s + (y - (intercept + slope * xs[i])) ** 2, 0);
  const se = Math.sqrt(sse / Math.max(1, n - 2) / sxx);
  const tStat = se > 1e-12 ? slope / se : slope === 0 ? 0 : Math.sign(slope) * 99;
  return { slope: roundTo(slope, 6), tStat: roundTo(tStat, 3) };
}

/**
 * SECTION 9: Multi-Signal Creative Fatigue Intelligence Engine.
 * Evaluates CTR, CVR, CPA, frequency, impression trends, and creative age across chronological
 * reporting periods while checking spend jumps, market shifts, version changes, and tracking anomalies.
 * Never flags fatigue from a single reporting-period fluctuation.
 */
export function detectCreativeFatigue(
  records: NormalizedPerformanceRecord[],
  asOf: string,
  config: EngineConfig,
): CreativeFatigueReport {
  const active = records
    .filter((r) => !r.isDuplicate && !r.isStale && Number.isFinite(r.spendUsd) && r.spendUsd > 0)
    .sort((a, b) => a.reportingStart.localeCompare(b.reportingStart));

  const n = active.length;
  const minPeriods = config.statistics.fatigueMinPeriods;

  if (n === 0) {
    return {
      status: 'insufficient_history',
      periodCount: 0,
      creativeAgeDays: null,
      ctrSlope: null,
      cvrSlope: null,
      cpaSlope: null,
      frequencySlope: null,
      impressionTrendDirection: 'unavailable',
      deterioratingSignals: [],
      confoundersDetected: [],
      recommendedAction: 'Gather multi-period delivery history before assessing creative fatigue.',
      notes: ['Zero valid periods available.'],
    };
  }

  const earliestStart = active[0].reportingStart;
  const maxExplicitAge = Math.max(
    ...active.map((r) => r.creativeAgeDays ?? -1),
  );
  const creativeAgeDays = maxExplicitAge >= 0 ? maxExplicitAge : Math.max(1, daysBetweenIso(earliestStart, asOf));

  if (n < minPeriods) {
    return {
      status: 'insufficient_history',
      periodCount: n,
      creativeAgeDays,
      ctrSlope: null,
      cvrSlope: null,
      cpaSlope: null,
      frequencySlope: null,
      impressionTrendDirection: 'unavailable',
      deterioratingSignals: [],
      confoundersDetected: [],
      recommendedAction: `Maintain monitoring; at least ${minPeriods} chronological periods are required to distinguish fatigue from single-period noise.`,
      notes: [`Only ${n} reporting period(s) available (minimum required: ${minPeriods}).`],
    };
  }

  // Extract time series signals where denominators are present and valid
  const ctrSeries = active
    .filter((r) => r.impressions && r.impressions > 0 && r.clicks !== undefined && r.clicks >= 0)
    .map((r) => (r.clicks as number) / (r.impressions as number));

  const cvrSeries = active
    .filter((r) => {
      const den = r.clicks && r.clicks > 0 ? r.clicks : r.eligibleUnits && r.eligibleUnits > 0 ? r.eligibleUnits : 0;
      return den > 0;
    })
    .map((r) => {
      const den = r.clicks && r.clicks > 0 ? r.clicks : (r.eligibleUnits as number);
      return r.confirmedOutcomes / den;
    });

  const cpaSeries = active
    .filter((r) => r.confirmedOutcomes > 0)
    .map((r) => r.spendUsd / r.confirmedOutcomes);

  const freqSeries = active
    .filter((r) => r.frequency !== undefined && r.frequency !== null && Number.isFinite(r.frequency))
    .map((r) => r.frequency as number);

  const impSeries = active
    .filter((r) => r.impressions !== undefined && r.impressions !== null && r.impressions > 0)
    .map((r) => r.impressions as number);

  const ctrReg = olsSlopeAndT(ctrSeries);
  const cvrReg = olsSlopeAndT(cvrSeries);
  const cpaReg = olsSlopeAndT(cpaSeries);
  const freqReg = olsSlopeAndT(freqSeries);
  const impReg = olsSlopeAndT(impSeries);

  const impressionTrendDirection: CreativeFatigueReport['impressionTrendDirection'] =
    !impReg
      ? 'unavailable'
      : impReg.tStat >= 1.5
        ? 'rising'
        : impReg.tStat <= -1.5
          ? 'falling'
          : 'stable';

  const zCrit = Math.abs(config.statistics.fatigueSlopeZThreshold);
  const deterioratingSignals: string[] = [];

  if (ctrReg && ctrReg.slope < 0 && Math.abs(ctrReg.tStat) >= zCrit) {
    deterioratingSignals.push(`CTR declining significantly (slope=${ctrReg.slope}, t=${ctrReg.tStat})`);
  }
  if (cvrReg && cvrReg.slope < 0 && Math.abs(cvrReg.tStat) >= zCrit) {
    deterioratingSignals.push(`CVR declining significantly (slope=${cvrReg.slope}, t=${cvrReg.tStat})`);
  }
  if (cpaReg && cpaReg.slope > 0 && cpaReg.tStat >= zCrit) {
    deterioratingSignals.push(`Acquisition cost (CPA) rising significantly (slope=+${cpaReg.slope}/period, t=${cpaReg.tStat})`);
  }
  if (freqReg && freqReg.slope > 0 && freqReg.tStat >= 1.5) {
    deterioratingSignals.push(`Audience frequency rising (slope=+${freqReg.slope}/period, t=${freqReg.tStat})`);
  }

  // Confounder checks: distinguish true creative fatigue from budget shifts, market mix shifts, or tracking anomalies
  const confoundersDetected: string[] = [];
  for (let i = 1; i < active.length; i++) {
    const prevSpend = active[i - 1].spendUsd;
    const curSpend = active[i].spendUsd;
    if (prevSpend > 0 && Math.abs(curSpend - prevSpend) / prevSpend > 0.45) {
      confoundersDetected.push(
        `Large budget shift (${roundTo(((curSpend - prevSpend) / prevSpend) * 100, 1)}%) between ${active[i - 1].reportingStart} and ${active[i].reportingStart} may confound cost/rate trends.`,
      );
      break;
    }
  }
  const markets = new Set(active.map((r) => r.market.toLowerCase()));
  if (markets.size > 1) {
    confoundersDetected.push(`Multiple markets (${[...markets].join(', ')}) mixed in time series.`);
  }
  const versions = new Set(active.map((r) => r.creativeVersion ?? 'v1'));
  if (versions.size > 1) {
    confoundersDetected.push(`Creative version changed across periods (${[...versions].join(' -> ')}).`);
  }
  if (active.some((r) => !r.hasValidSecondaryDenominator)) {
    confoundersDetected.push('Tracking/denominator anomaly detected in one or more periods.');
  }

  const hasPerformanceDecay = deterioratingSignals.some(
    (s) => s.startsWith('CTR') || s.startsWith('CVR') || s.startsWith('Acquisition cost'),
  );

  let status: CreativeFatigueReport['status'] = 'stable';
  let recommendedAction = 'Creative performance is temporally stable; no fatigue rotation required.';

  if (hasPerformanceDecay && confoundersDetected.length === 0) {
    status = 'confirmed_fatigue';
    recommendedAction =
      'Confirmed multi-period creative fatigue: cap incremental spend on this creative and prepare a controlled creative refresh A/B test.';
  } else if (hasPerformanceDecay && confoundersDetected.length > 0) {
    status = 'early_warning_confounded';
    recommendedAction =
      'Deteriorating trend detected alongside operational confounders (spend/market/version shift); isolate within constant spend before declaring creative fatigue.';
  }

  return {
    status,
    periodCount: n,
    creativeAgeDays,
    ctrSlope: ctrReg?.slope ?? null,
    cvrSlope: cvrReg?.slope ?? null,
    cpaSlope: cpaReg?.slope ?? null,
    frequencySlope: freqReg?.slope ?? null,
    impressionTrendDirection,
    deterioratingSignals,
    confoundersDetected,
    recommendedAction,
    notes: [
      `Evaluated ${n} chronological periods (creative age=${creativeAgeDays}d). Deteriorating signals=${deterioratingSignals.length}, confounders=${confoundersDetected.length}.`,
    ],
  };
}
