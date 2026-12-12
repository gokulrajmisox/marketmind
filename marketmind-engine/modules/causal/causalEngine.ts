import {
  CausalAssessment,
  ComparabilityAssessment,
  NormalizedPerformanceRecord,
} from '../domain/types';
import { normalCdf, roundTo } from '../statistics/mathUtils';

function twoSampleRateTest(
  outcomesT: number,
  exposureT: number,
  outcomesC: number,
  exposureC: number,
): { diff: number; z: number; pValue: number } | null {
  if (exposureT <= 0 || exposureC <= 0) return null;
  const rT = outcomesT / exposureT;
  const rC = outcomesC / exposureC;
  const diff = rT - rC;
  const pooledRate = (outcomesT + outcomesC) / (exposureT + exposureC);
  const se = Math.sqrt(pooledRate * (1 / exposureT + 1 / exposureC));
  if (se <= 0 || !Number.isFinite(se)) {
    return { diff: roundTo(diff, 6), z: 0, pValue: 1 };
  }
  const z = diff / se;
  const pValue = Math.min(1, Math.max(0, 2 * (1 - normalCdf(Math.abs(z)))));
  return {
    diff: roundTo(diff, 6),
    z: roundTo(z, 4),
    pValue: roundTo(pValue, 6),
  };
}

/**
 * Stratified Mantel-Haenszel style weighted rate difference across shared strata.
 * Protects against Simpson's paradox in misleading aggregate performance comparisons.
 */
function stratifiedRateDifference(
  treatment: NormalizedPerformanceRecord[],
  control: NormalizedPerformanceRecord[],
): { adjustedDiff: number; sharedStrataCount: number } | null {
  const strataT = new Map<string, { outcomes: number; spend: number }>();
  const strataC = new Map<string, { outcomes: number; spend: number }>();

  for (const r of treatment) {
    const key = (r.stratum ?? r.market).toLowerCase();
    const cur = strataT.get(key) ?? { outcomes: 0, spend: 0 };
    cur.outcomes += r.confirmedOutcomes;
    cur.spend += r.spendUsd;
    strataT.set(key, cur);
  }
  for (const r of control) {
    const key = (r.stratum ?? r.market).toLowerCase();
    const cur = strataC.get(key) ?? { outcomes: 0, spend: 0 };
    cur.outcomes += r.confirmedOutcomes;
    cur.spend += r.spendUsd;
    strataC.set(key, cur);
  }

  const shared = [...strataT.keys()].filter((k) => strataC.has(k));
  if (shared.length < 2) return null;

  let weightedNum = 0;
  let totalWeight = 0;
  for (const key of shared) {
    const t = strataT.get(key)!;
    const c = strataC.get(key)!;
    if (t.spend <= 0 || c.spend <= 0) continue;
    const w = (t.spend * c.spend) / (t.spend + c.spend);
    const diffK = t.outcomes / t.spend - c.outcomes / c.spend;
    weightedNum += w * diffK;
    totalWeight += w;
  }
  if (totalWeight <= 0) return null;
  return {
    adjustedDiff: roundTo(weightedNum / totalWeight, 6),
    sharedStrataCount: shared.length,
  };
}

/**
 * Difference-in-Differences estimator when both arms have pre and post periods.
 */
function differenceInDifferences(
  treatment: NormalizedPerformanceRecord[],
  control: NormalizedPerformanceRecord[],
): number | null {
  const tSorted = [...treatment].sort((a, b) => a.reportingStart.localeCompare(b.reportingStart));
  const cSorted = [...control].sort((a, b) => a.reportingStart.localeCompare(b.reportingStart));
  if (tSorted.length < 2 || cSorted.length < 2) return null;

  const tPre = tSorted[0];
  const tPost = tSorted[tSorted.length - 1];
  const cPre = cSorted[0];
  const cPost = cSorted[cSorted.length - 1];
  if (
    tPre.outcomesPerDollar === null ||
    tPost.outcomesPerDollar === null ||
    cPre.outcomesPerDollar === null ||
    cPost.outcomesPerDollar === null
  ) {
    return null;
  }
  const did = (tPost.outcomesPerDollar - tPre.outcomesPerDollar) - (cPost.outcomesPerDollar - cPre.outcomesPerDollar);
  return roundTo(did, 6);
}

/**
 * STAGE 5B / Section 07: Causal & Comparative Reasoning Engine.
 * Strictly separates randomized causal evidence from observational comparisons.
 * Never permits causal claims from confounded, non-randomized, or Grade C/D comparisons.
 */
export function evaluateCausalComparison(
  optionAId: string,
  recordsA: NormalizedPerformanceRecord[],
  optionBId: string,
  recordsB: NormalizedPerformanceRecord[],
  comparability: ComparabilityAssessment,
): CausalAssessment {
  const validA = recordsA.filter((r) => !r.isDuplicate && !r.isStale && r.spendUsd > 0);
  const validB = recordsB.filter((r) => !r.isDuplicate && !r.isStale && r.spendUsd > 0);

  if (validA.length === 0 || validB.length === 0) {
    return {
      evidenceType: 'insufficient',
      epistemicStatus: 'unsupported',
      treatmentOptionId: optionAId,
      controlOptionId: optionBId,
      rawDifference: null,
      adjustedDifference: null,
      zScore: null,
      pValueApprox: null,
      causalClaimPermitted: false,
      assumptions: [],
      limitations: ['Insufficient valid observations to compare options.'],
    };
  }

  // Identify treatment vs control if experimentArm metadata exists
  const isATreatment = validA.some((r) => r.experimentArm === 'treatment');
  const isBTreatment = validB.some((r) => r.experimentArm === 'treatment');
  const treatmentRecs = isBTreatment && !isATreatment ? validB : validA;
  const controlRecs = isBTreatment && !isATreatment ? validA : validB;
  const treatmentOptionId = isBTreatment && !isATreatment ? optionBId : optionAId;
  const controlOptionId = isBTreatment && !isATreatment ? optionAId : optionBId;

  const outT = treatmentRecs.reduce((s, r) => s + r.confirmedOutcomes, 0);
  const spT = treatmentRecs.reduce((s, r) => s + r.spendUsd, 0);
  const outC = controlRecs.reduce((s, r) => s + r.confirmedOutcomes, 0);
  const spC = controlRecs.reduce((s, r) => s + r.spendUsd, 0);

  const rawTest = twoSampleRateTest(outT, spT, outC, spC);
  const assumptions: string[] = [];
  const limitations: string[] = [];

  // Check if a clean randomized experiment connects the two arms
  const sharedExperimentIds = new Set(
    treatmentRecs
      .map((r) => r.experimentId)
      .filter((id): id is string => Boolean(id) && controlRecs.some((c) => c.experimentId === id)),
  );
  const allRandomized =
    sharedExperimentIds.size > 0 &&
    treatmentRecs.every((r) => r.randomized === true) &&
    controlRecs.every((r) => r.randomized === true);
  const assignmentClean =
    treatmentRecs.every((r) => r.assignmentAuditClean !== false) &&
    controlRecs.every((r) => r.assignmentAuditClean !== false);
  const confounders = Array.from(
    new Set([
      ...treatmentRecs.flatMap((r) => r.confounders ?? []),
      ...controlRecs.flatMap((r) => r.confounders ?? []),
    ]),
  );

  if (allRandomized && assignmentClean && confounders.length === 0 && comparability.grade === 'A') {
    assumptions.push(
      `Randomized assignment verified under experiment ${[...sharedExperimentIds].join(', ')} with clean assignment audit and Grade A comparability.`,
    );
    assumptions.push('Stable Unit Treatment Value Assumption (SUTVA) assumed across arms.');
    if (outT < 10 || outC < 10) {
      limitations.push('Small outcome volume limits statistical power; treat point lift cautiously.');
    }
    return {
      evidenceType: 'randomized_experiment',
      epistemicStatus: 'causal',
      treatmentOptionId,
      controlOptionId,
      rawDifference: rawTest?.diff ?? null,
      adjustedDifference: rawTest?.diff ?? null,
      zScore: rawTest?.z ?? null,
      pValueApprox: rawTest?.pValue ?? null,
      causalClaimPermitted: true,
      assumptions,
      limitations,
    };
  }

  // Record why causal attribution is NOT permitted
  if (sharedExperimentIds.size === 0 || !allRandomized) {
    limitations.push('No verified randomized experiment links these options; evidence is observational.');
  }
  if (!assignmentClean) {
    limitations.push('Experiment assignment audit failed or flagged contamination; causal attribution blocked.');
  }
  if (confounders.length > 0) {
    limitations.push(`Active confounders detected (${confounders.join(', ')}); single-edit causal credit is invalid.`);
  }
  if (comparability.grade !== 'A') {
    limitations.push(`Comparability grade is ${comparability.grade} (${comparability.mismatchedDimensions.join(', ')}).`);
  }

  // Try stratified Mantel-Haenszel adjustment to detect Simpson's paradox
  const strat = stratifiedRateDifference(treatmentRecs, controlRecs);
  if (strat) {
    assumptions.push(
      `Stratified Mantel-Haenszel weighting across ${strat.sharedStrataCount} shared strata; assumes no unmeasured within-stratum confounding.`,
    );
    if (rawTest && Math.sign(rawTest.diff) !== Math.sign(strat.adjustedDiff) && strat.adjustedDiff !== 0) {
      limitations.push(
        `Simpson's paradox detected: raw pooled difference (${rawTest.diff}) reverses sign after stratification (${strat.adjustedDiff}).`,
      );
    }
    return {
      evidenceType: 'stratified_observational',
      epistemicStatus: 'estimated',
      treatmentOptionId,
      controlOptionId,
      rawDifference: rawTest?.diff ?? null,
      adjustedDifference: strat.adjustedDiff,
      zScore: rawTest?.z ?? null,
      pValueApprox: rawTest?.pValue ?? null,
      causalClaimPermitted: false,
      assumptions,
      limitations,
    };
  }

  // Try Difference-in-Differences if multi-period pre/post exists
  const did = differenceInDifferences(treatmentRecs, controlRecs);
  if (did !== null && comparability.validForDirectRanking) {
    assumptions.push('Difference-in-Differences assumes parallel pre-treatment trends across both options.');
    return {
      evidenceType: 'did_observational',
      epistemicStatus: 'estimated',
      treatmentOptionId,
      controlOptionId,
      rawDifference: rawTest?.diff ?? null,
      adjustedDifference: did,
      zScore: rawTest?.z ?? null,
      pValueApprox: rawTest?.pValue ?? null,
      causalClaimPermitted: false,
      assumptions,
      limitations,
    };
  }

  return {
    evidenceType: 'raw_observational',
    epistemicStatus: 'observed',
    treatmentOptionId,
    controlOptionId,
    rawDifference: rawTest?.diff ?? null,
    adjustedDifference: null,
    zScore: rawTest?.z ?? null,
    pValueApprox: rawTest?.pValue ?? null,
    causalClaimPermitted: false,
    assumptions: ['Unadjusted historical comparison only; cannot infer causal treatment effect.'],
    limitations,
  };
}
