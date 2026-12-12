import {
  EngineConfig,
  NormalizedPerformanceRecord,
  SpendResponseModel,
} from '../domain/types';
import { roundTo } from '../statistics/mathUtils';

interface SpendPoint {
  spend: number;
  outcomes: number;
}

function fitLinearThroughOrigin(points: SpendPoint[]): { slope: number; sse: number } {
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += p.spend * p.outcomes;
    den += p.spend * p.spend;
  }
  const slope = den > 0 ? Math.max(0, num / den) : 0;
  const sse = points.reduce((s, p) => s + (p.outcomes - slope * p.spend) ** 2, 0);
  return { slope, sse };
}

function fitLogCurve(points: SpendPoint[]): { a: number; b: number; sse: number } {
  const meanSpend = points.reduce((s, p) => s + p.spend, 0) / Math.max(1, points.length);
  const bMin = 1 / Math.max(10, meanSpend * 20);
  const bMax = 20 / Math.max(1, meanSpend);
  const steps = 40;

  let bestA = 0;
  let bestB = bMin;
  let bestSse = Number.POSITIVE_INFINITY;

  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const b = bMin * (bMax / bMin) ** frac;
    let num = 0;
    let den = 0;
    for (const p of points) {
      const z = Math.log(1 + b * p.spend);
      num += z * p.outcomes;
      den += z * z;
    }
    const a = den > 0 ? Math.max(0, num / den) : 0;
    const sse = points.reduce((s, p) => s + (p.outcomes - a * Math.log(1 + b * p.spend)) ** 2, 0);
    if (sse < bestSse) {
      bestSse = sse;
      bestA = a;
      bestB = b;
    }
  }
  return { a: bestA, b: bestB, sse: bestSse };
}

function fitHillCurve(points: SpendPoint[]): { vMax: number; k: number; h: number; sse: number } {
  const maxSpend = Math.max(...points.map((p) => p.spend), 1);
  const minSpend = Math.min(...points.map((p) => p.spend), maxSpend);
  const kCandidates: number[] = [];
  for (let i = 0; i <= 24; i++) {
    kCandidates.push(minSpend * 0.25 + ((maxSpend * 3.5 - minSpend * 0.25) * i) / 24);
  }
  // Restrict Hill exponent h in [0.6, 1.4] for concave/diminishing-returns stability
  const hCandidates = [0.65, 0.8, 1.0, 1.2];

  let bestVmax = 0;
  let bestK = maxSpend;
  let bestH = 1.0;
  let bestSse = Number.POSITIVE_INFINITY;

  for (const h of hCandidates) {
    for (const k of kCandidates) {
      if (k <= 0) continue;
      let num = 0;
      let den = 0;
      const kh = k ** h;
      for (const p of points) {
        const xh = p.spend ** h;
        const phi = xh / (kh + xh);
        num += phi * p.outcomes;
        den += phi * phi;
      }
      const vMax = den > 0 ? Math.max(0, num / den) : 0;
      const sse = points.reduce((s, p) => {
        const xh = p.spend ** h;
        const pred = vMax * (xh / (kh + xh));
        return s + (p.outcomes - pred) ** 2;
      }, 0);
      if (sse < bestSse) {
        bestSse = sse;
        bestVmax = vMax;
        bestK = k;
        bestH = h;
      }
    }
  }
  return { vMax: bestVmax, k: bestK, h: bestH, sse: bestSse };
}

function computeR2(points: SpendPoint[], sse: number): number {
  const meanY = points.reduce((s, p) => s + p.outcomes, 0) / Math.max(1, points.length);
  const sst = points.reduce((s, p) => s + (p.outcomes - meanY) ** 2, 0);
  if (sst <= 1e-12) return sse <= 1e-12 ? 1 : 0;
  return 1 - sse / sst;
}

function loocvRmse(
  points: SpendPoint[],
  fitAndPredict: (train: SpendPoint[], xTest: number) => number,
): number {
  if (points.length < 3) return Number.POSITIVE_INFINITY;
  let sqErr = 0;
  for (let i = 0; i < points.length; i++) {
    const train = points.filter((_, idx) => idx !== i);
    const pred = fitAndPredict(train, points[i].spend);
    sqErr += (points[i].outcomes - pred) ** 2;
  }
  return Math.sqrt(sqErr / points.length);
}

/**
 * Predicts expected cumulative outcomes at a given spend level using a fitted SpendResponseModel.
 */
export function predictOutcomesAtSpend(model: SpendResponseModel, spendUsd: number): number {
  if (!Number.isFinite(spendUsd) || spendUsd <= 0) return 0;
  if (model.modelType === 'hill' && model.params.vMax && model.params.halfSaturationK && model.params.hillExponent) {
    const h = model.params.hillExponent;
    const xh = spendUsd ** h;
    const kh = model.params.halfSaturationK ** h;
    return model.params.vMax * (xh / (kh + xh));
  }
  if (model.modelType === 'logarithmic' && model.params.logScaleA && model.params.logRateB) {
    return model.params.logScaleA * Math.log(1 + model.params.logRateB * spendUsd);
  }
  return (model.params.linearSlope ?? 0) * spendUsd;
}

/**
 * Computes exact analytic marginal outcomes dy/dx at a given spend level.
 */
export function marginalOutcomesAtSpend(model: SpendResponseModel, spendUsd: number): number {
  const x = Math.max(1e-6, spendUsd);
  if (model.modelType === 'hill' && model.params.vMax && model.params.halfSaturationK && model.params.hillExponent) {
    const { vMax, halfSaturationK: k, hillExponent: h } = model.params;
    const kh = k ** h;
    const xh = x ** h;
    const denom = (kh + xh) ** 2;
    return denom > 0 ? (vMax * h * kh * x ** (h - 1)) / denom : 0;
  }
  if (model.modelType === 'logarithmic' && model.params.logScaleA && model.params.logRateB) {
    return (model.params.logScaleA * model.params.logRateB) / (1 + model.params.logRateB * x);
  }
  return model.params.linearSlope ?? 0;
}

/**
 * SECTION 5: Budget / Spend-Response Modeling Engine.
 * Fits Hill and Logarithmic saturation curves ONLY when multi-period spend variation
 * and leave-one-out cross-validation support diminishing returns; otherwise falls back
 * honestly to linear_bounded with safe extrapolation caps.
 */
export function fitSpendResponseModel(
  records: NormalizedPerformanceRecord[],
  successEvent: string,
  config: EngineConfig,
  posteriorOutcomeRate: number | null,
): SpendResponseModel {
  const cfg = config.responseModeling ?? {
    minPeriodsForCurve: 4,
    minSpendCvForCurve: 0.15,
    minR2ImprovementOverLinear: 0.03,
    maxSafeExtrapolationMultiplier: config.optimization.conservativeSpendCapRatio,
  };

  const valid = records.filter(
    (r) =>
      !r.isDuplicate &&
      !r.isStale &&
      r.successEvent === successEvent &&
      Number.isFinite(r.spendUsd) &&
      r.spendUsd > 0,
  );

  if (valid.length === 0) {
    return {
      modelType: 'linear_bounded',
      status: 'no_valid_data',
      observationsUsed: 0,
      spendCv: null,
      params: { linearSlope: 0 },
      r2InSample: null,
      r2LinearBaseline: null,
      crossValidatedRmse: null,
      maxObservedSpendUsd: 0,
      safeExtrapolationCapUsd: 0,
      saturationRatioAtObservedSpend: null,
      marginalOutcomesAtObservedSpend: null,
      marginalCostPerOutcomeAtObservedSpend: null,
      diminishingReturnsDetected: false,
      epistemicStatus: 'unsupported',
      notes: ['No valid positive-spend records available to fit spend-response model.'],
    };
  }

  const points: SpendPoint[] = valid.map((r) => ({ spend: r.spendUsd, outcomes: r.confirmedOutcomes }));
  const totalSpend = points.reduce((s, p) => s + p.spend, 0);
  const totalOutcomes = points.reduce((s, p) => s + p.outcomes, 0);
  const maxPeriodSpend = Math.max(...points.map((p) => p.spend));
  const safeCapFromTotal = roundTo(totalSpend * cfg.maxSafeExtrapolationMultiplier, 2);
  const baseRate = posteriorOutcomeRate ?? (totalSpend > 0 ? totalOutcomes / totalSpend : 0);

  const meanSpend = totalSpend / points.length;
  const spendVar =
    points.length > 1
      ? points.reduce((s, p) => s + (p.spend - meanSpend) ** 2, 0) / (points.length - 1)
      : 0;
  const spendCv = meanSpend > 0 ? roundTo(Math.sqrt(spendVar) / meanSpend, 4) : 0;

  if (points.length < cfg.minPeriodsForCurve) {
    return {
      modelType: 'linear_bounded',
      status: 'insufficient_periods',
      observationsUsed: points.length,
      spendCv,
      params: { linearSlope: roundTo(baseRate, 6) },
      r2InSample: null,
      r2LinearBaseline: null,
      crossValidatedRmse: null,
      maxObservedSpendUsd: roundTo(maxPeriodSpend, 2),
      safeExtrapolationCapUsd: safeCapFromTotal,
      saturationRatioAtObservedSpend: null,
      marginalOutcomesAtObservedSpend: roundTo(baseRate, 6),
      marginalCostPerOutcomeAtObservedSpend: baseRate > 0 ? roundTo(1 / baseRate, 4) : null,
      diminishingReturnsDetected: false,
      epistemicStatus: 'estimated',
      notes: [
        `Only ${points.length} reporting period(s) (< ${cfg.minPeriodsForCurve} minimum); refusing to overfit nonlinear curve. Bounded linear rate applied up to $${safeCapFromTotal}.`,
      ],
    };
  }

  if (spendCv < cfg.minSpendCvForCurve) {
    return {
      modelType: 'linear_bounded',
      status: 'insufficient_spend_variation_for_curve',
      observationsUsed: points.length,
      spendCv,
      params: { linearSlope: roundTo(baseRate, 6) },
      r2InSample: null,
      r2LinearBaseline: null,
      crossValidatedRmse: null,
      maxObservedSpendUsd: roundTo(maxPeriodSpend, 2),
      safeExtrapolationCapUsd: safeCapFromTotal,
      saturationRatioAtObservedSpend: null,
      marginalOutcomesAtObservedSpend: roundTo(baseRate, 6),
      marginalCostPerOutcomeAtObservedSpend: baseRate > 0 ? roundTo(1 / baseRate, 4) : null,
      diminishingReturnsDetected: false,
      epistemicStatus: 'estimated',
      notes: [
        `Spend variation CV=${spendCv} is below ${cfg.minSpendCvForCurve}; saturation curvature is not identifiable. Bounded linear rate applied up to $${safeCapFromTotal}.`,
      ],
    };
  }

  // Fit linear baseline, logarithmic, and Hill curves and evaluate via LOOCV
  const linFit = fitLinearThroughOrigin(points);
  const logFit = fitLogCurve(points);
  const hillFit = fitHillCurve(points);

  const r2Lin = computeR2(points, linFit.sse);
  const r2Log = computeR2(points, logFit.sse);
  const r2Hill = computeR2(points, hillFit.sse);

  const cvLin = loocvRmse(points, (tr, x) => fitLinearThroughOrigin(tr).slope * x);
  const cvLog = loocvRmse(points, (tr, x) => {
    const f = fitLogCurve(tr);
    return f.a * Math.log(1 + f.b * x);
  });
  const cvHill = loocvRmse(points, (tr, x) => {
    const f = fitHillCurve(tr);
    const xh = x ** f.h;
    return f.vMax * (xh / (f.k ** f.h + xh));
  });

  // Check if nonlinear model meaningfully beats linear both in-sample and out-of-sample (LOOCV)
  const bestNonlin = cvHill <= cvLog
    ? { type: 'hill' as const, r2: r2Hill, cv: cvHill }
    : { type: 'logarithmic' as const, r2: r2Log, cv: cvLog };

  const improvesR2 = bestNonlin.r2 >= r2Lin + cfg.minR2ImprovementOverLinear;
  const improvesCv = bestNonlin.cv < cvLin * 0.98;

  if (!improvesR2 || !improvesCv) {
    return {
      modelType: 'linear_bounded',
      status: 'curve_fitted',
      observationsUsed: points.length,
      spendCv,
      params: { linearSlope: roundTo(baseRate, 6) },
      r2InSample: roundTo(r2Lin, 4),
      r2LinearBaseline: roundTo(r2Lin, 4),
      crossValidatedRmse: roundTo(cvLin, 4),
      maxObservedSpendUsd: roundTo(maxPeriodSpend, 2),
      safeExtrapolationCapUsd: safeCapFromTotal,
      saturationRatioAtObservedSpend: null,
      marginalOutcomesAtObservedSpend: roundTo(baseRate, 6),
      marginalCostPerOutcomeAtObservedSpend: baseRate > 0 ? roundTo(1 / baseRate, 4) : null,
      diminishingReturnsDetected: false,
      epistemicStatus: 'estimated',
      notes: [
        `Nonlinear saturation curves did not outperform linear baseline in LOOCV (linear RMSE=${roundTo(cvLin, 3)} vs best nonlinear=${roundTo(bestNonlin.cv, 3)}); retaining bounded linear response.`,
      ],
    };
  }

  // Safe extrapolation cap for curved per-period response: cap at maxSafeExtrapolationMultiplier * maxObservedPeriodSpend (or totalSpend)
  const safeCapCurved = roundTo(
    Math.max(maxPeriodSpend * cfg.maxSafeExtrapolationMultiplier, totalSpend * 0.75),
    2,
  );

  if (bestNonlin.type === 'hill') {
    const model: SpendResponseModel = {
      modelType: 'hill',
      status: 'curve_fitted',
      observationsUsed: points.length,
      spendCv,
      params: {
        vMax: roundTo(hillFit.vMax, 4),
        halfSaturationK: roundTo(hillFit.k, 4),
        hillExponent: roundTo(hillFit.h, 4),
      },
      r2InSample: roundTo(r2Hill, 4),
      r2LinearBaseline: roundTo(r2Lin, 4),
      crossValidatedRmse: roundTo(cvHill, 4),
      maxObservedSpendUsd: roundTo(maxPeriodSpend, 2),
      safeExtrapolationCapUsd: safeCapCurved,
      saturationRatioAtObservedSpend: roundTo(maxPeriodSpend / (hillFit.k + maxPeriodSpend), 4),
      marginalOutcomesAtObservedSpend: null,
      marginalCostPerOutcomeAtObservedSpend: null,
      diminishingReturnsDetected: true,
      epistemicStatus: 'estimated',
      notes: [
        `Hill saturation curve fitted across ${points.length} spend levels (R²=${roundTo(r2Hill, 3)} vs linear ${roundTo(r2Lin, 3)}, LOOCV RMSE=${roundTo(cvHill, 3)} < ${roundTo(cvLin, 3)}). Half-saturation K=$${roundTo(hillFit.k, 2)}.`,
      ],
    };
    const marg = marginalOutcomesAtSpend(model, maxPeriodSpend);
    model.marginalOutcomesAtObservedSpend = roundTo(marg, 6);
    model.marginalCostPerOutcomeAtObservedSpend = marg > 0 ? roundTo(1 / marg, 4) : null;
    return model;
  }

  const logModel: SpendResponseModel = {
    modelType: 'logarithmic',
    status: 'curve_fitted',
    observationsUsed: points.length,
    spendCv,
    params: {
      logScaleA: roundTo(logFit.a, 4),
      logRateB: roundTo(logFit.b, 6),
    },
    r2InSample: roundTo(r2Log, 4),
    r2LinearBaseline: roundTo(r2Lin, 4),
    crossValidatedRmse: roundTo(cvLog, 4),
    maxObservedSpendUsd: roundTo(maxPeriodSpend, 2),
    safeExtrapolationCapUsd: safeCapCurved,
    saturationRatioAtObservedSpend: roundTo((logFit.b * maxPeriodSpend) / (1 + logFit.b * maxPeriodSpend), 4),
    marginalOutcomesAtObservedSpend: null,
    marginalCostPerOutcomeAtObservedSpend: null,
    diminishingReturnsDetected: true,
    epistemicStatus: 'estimated',
    notes: [
      `Logarithmic diminishing-returns curve fitted across ${points.length} spend levels (R²=${roundTo(r2Log, 3)} vs linear ${roundTo(r2Lin, 3)}, LOOCV RMSE=${roundTo(cvLog, 3)} < ${roundTo(cvLin, 3)}).`,
    ],
  };
  const margLog = marginalOutcomesAtSpend(logModel, maxPeriodSpend);
  logModel.marginalOutcomesAtObservedSpend = roundTo(margLog, 6);
  logModel.marginalCostPerOutcomeAtObservedSpend = margLog > 0 ? roundTo(1 / margLog, 4) : null;
  return logModel;
}
