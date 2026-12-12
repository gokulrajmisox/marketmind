import {
  ComparabilityAssessment,
  ComparabilityGrade,
  CreativeRecord,
  NormalizedPerformanceRecord,
} from '../domain/types';

function dateRangesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA <= endB && startB <= endA;
}

export interface OptionRecordGroup {
  optionId: string;
  records: NormalizedPerformanceRecord[];
  creative?: CreativeRecord;
}

/**
 * STAGE 4 / Section 04: 12-Dimension Campaign Comparability Engine.
 * Evaluates:
 * 1. Objective compatibility
 * 2. Metric definition compatibility (secondary metric name)
 * 3. Attribution window & method
 * 4. Reporting period overlap
 * 5. Spend level comparability
 * 6. Audience differences
 * 7. Market differences
 * 8. Conversion event (successEvent)
 * 9. Sample size sufficiency
 * 10. Tracking quality (valid secondary denominators & clean status)
 * 11. Creative version identity & mid-period changes
 * 12. Data freshness (recency alignment)
 */
export function assessPairwiseComparability(
  groupA: OptionRecordGroup,
  groupB: OptionRecordGroup,
): ComparabilityAssessment {
  const recsA = groupA.records.filter((r) => !r.isDuplicate && !r.isStale);
  const recsB = groupB.records.filter((r) => !r.isDuplicate && !r.isStale);

  const reasons: string[] = [];
  const mismatchedDimensions: string[] = [];
  const adjustmentRequired: string[] = [];

  if (recsA.length === 0 || recsB.length === 0) {
    return {
      optionAId: groupA.optionId,
      optionBId: groupB.optionId,
      grade: 'D',
      reasons: ['One or both options have zero valid non-stale observations (freshness/completeness failure).'],
      mismatchedDimensions: ['data_freshness', 'data_completeness'],
      adjustmentRequired: [],
      validForDirectRanking: false,
    };
  }

  let severeMismatch = false;
  let moderateMismatchCount = 0;

  // 1 & 8. Campaign objective and conversion event compatibility
  const objA = new Set(recsA.map((r) => r.objective));
  const objB = new Set(recsB.map((r) => r.objective));
  if (![...objA].some((x) => objB.has(x))) {
    severeMismatch = true;
    mismatchedDimensions.push('objective');
    reasons.push('Options optimize incompatible campaign objectives.');
  }

  const evA = new Set(recsA.map((r) => r.successEvent));
  const evB = new Set(recsB.map((r) => r.successEvent));
  if (![...evA].some((x) => evB.has(x))) {
    severeMismatch = true;
    mismatchedDimensions.push('conversion_event');
    reasons.push(`Incompatible success events (${[...evA].join(', ')} vs ${[...evB].join(', ')}).`);
  }

  // 2. Metric definition compatibility (secondary metric)
  const secA = new Set(recsA.map((r) => r.secondaryMetricName));
  const secB = new Set(recsB.map((r) => r.secondaryMetricName));
  if (![...secA].some((x) => secB.has(x))) {
    moderateMismatchCount += 2;
    mismatchedDimensions.push('metric_definition');
    reasons.push(`Different secondary metric definitions (${[...secA].join(', ')} vs ${[...secB].join(', ')}).`);
    adjustmentRequired.push('align_secondary_metric_definitions');
  }

  // 3. Attribution method & attribution window
  const attrA = new Set(recsA.map((r) => `${r.attributionMethod}:${r.attributionWindowDays}d`));
  const attrB = new Set(recsB.map((r) => `${r.attributionMethod}:${r.attributionWindowDays}d`));
  if (![...attrA].some((x) => attrB.has(x))) {
    severeMismatch = true;
    mismatchedDimensions.push('attribution_method_or_window');
    reasons.push(
      `Incompatible attribution definitions (${[...attrA].join(', ')} vs ${[...attrB].join(', ')}).`,
    );
  }

  // 4. Reporting period overlap
  const startA = recsA.map((r) => r.reportingStart).sort()[0];
  const endA = recsA.map((r) => r.reportingEnd).sort().slice(-1)[0];
  const startB = recsB.map((r) => r.reportingStart).sort()[0];
  const endB = recsB.map((r) => r.reportingEnd).sort().slice(-1)[0];
  if (!dateRangesOverlap(startA, endA, startB, endB)) {
    moderateMismatchCount += 2;
    mismatchedDimensions.push('reporting_period');
    reasons.push(`Non-overlapping reporting windows (${startA}..${endA} vs ${startB}..${endB}).`);
    adjustmentRequired.push('time_period_or_seasonality_adjustment');
  } else if (startA !== startB || endA !== endB) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('reporting_period_partial');
    adjustmentRequired.push('align_common_reporting_dates');
  }

  // 5. Spend level comparability (> 10x imbalance)
  const spendA = recsA.reduce((s, r) => s + (Number.isFinite(r.spendUsd) ? r.spendUsd : 0), 0);
  const spendB = recsB.reduce((s, r) => s + (Number.isFinite(r.spendUsd) ? r.spendUsd : 0), 0);
  if (spendA > 0 && spendB > 0) {
    const ratio = Math.max(spendA, spendB) / Math.min(spendA, spendB);
    if (ratio > 10) {
      moderateMismatchCount += 1;
      mismatchedDimensions.push('spend_volume_imbalance');
      reasons.push(`Severe spend scale imbalance (${ratio.toFixed(1)}x difference) creates diminishing-returns confounding.`);
      adjustmentRequired.push('spend_response_curve_adjustment');
    }
  }

  // 6. Audience differences
  const audA = new Set(recsA.map((r) => r.audience.toLowerCase()));
  const audB = new Set(recsB.map((r) => r.audience.toLowerCase()));
  if (![...audA].some((a) => audB.has(a))) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('audience');
    reasons.push(`Different target audiences (${[...audA].join(', ')} vs ${[...audB].join(', ')}).`);
    adjustmentRequired.push('audience_covariate_adjustment');
  }

  // 7. Market differences
  const marketsA = new Set(recsA.map((r) => r.market.toLowerCase()));
  const marketsB = new Set(recsB.map((r) => r.market.toLowerCase()));
  if (![...marketsA].some((m) => marketsB.has(m))) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('market');
    reasons.push(`Different markets (${[...marketsA].join(', ')} vs ${[...marketsB].join(', ')}).`);
    adjustmentRequired.push('market_stratification');
  }

  // 9. Sample size sufficiency
  const outA = recsA.reduce((s, r) => s + r.confirmedOutcomes, 0);
  const outB = recsB.reduce((s, r) => s + r.confirmedOutcomes, 0);
  if (outA < 5 || outB < 5) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('sample_size');
    reasons.push(`Small outcome volume (${outA} vs ${outB}) limits reliable head-to-head comparison.`);
    adjustmentRequired.push('bayesian_small_sample_shrinkage');
  }

  // 10. Tracking quality (valid denominators & delivery conditions)
  const validDenA = recsA.every((r) => r.hasValidSecondaryDenominator);
  const validDenB = recsB.every((r) => r.hasValidSecondaryDenominator);
  if (!validDenA || !validDenB) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('tracking_quality');
    reasons.push('One or both options contain missing or invalid secondary denominators.');
    adjustmentRequired.push('audit_denominator_tracking');
  }

  // 11. Creative version identity & mid-period changes
  const versionsA = new Set(recsA.map((r) => r.creativeVersion ?? 'v1'));
  const versionsB = new Set(recsB.map((r) => r.creativeVersion ?? 'v1'));
  if (
    versionsA.size > 1 ||
    versionsB.size > 1 ||
    groupA.creative?.changedDuringPeriod ||
    groupB.creative?.changedDuringPeriod
  ) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('creative_version_mid_period_change');
    reasons.push('Creative version changed during the reporting period, contaminating single-version attribution.');
    adjustmentRequired.push('split_by_creative_version_window');
  }

  // 12. Data freshness differential (> 14 days gap in recency)
  const maxAgeA = Math.min(...recsA.map((r) => r.staleAgeDays));
  const maxAgeB = Math.min(...recsB.map((r) => r.staleAgeDays));
  if (Math.abs(maxAgeA - maxAgeB) > 14) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('data_freshness');
    reasons.push(`Freshness gap of ${Math.abs(maxAgeA - maxAgeB)} days between option reporting endpoints.`);
    adjustmentRequired.push('temporal_recency_alignment');
  }

  // Delivery conditions check
  const condA = new Set(recsA.map((r) => (r.deliveryConditions ?? 'standard').toLowerCase()));
  const condB = new Set(recsB.map((r) => (r.deliveryConditions ?? 'standard').toLowerCase()));
  if (![...condA].some((c) => condB.has(c))) {
    moderateMismatchCount += 1;
    mismatchedDimensions.push('delivery_conditions');
    adjustmentRequired.push('delivery_condition_control');
  }

  let grade: ComparabilityGrade;
  if (severeMismatch) {
    grade = 'D';
  } else if (moderateMismatchCount === 0) {
    grade = 'A';
    reasons.push('Directly comparable across all 12 operational, statistical, tracking, and freshness dimensions.');
  } else if (moderateMismatchCount === 1) {
    grade = 'B';
  } else if (moderateMismatchCount === 2) {
    grade = 'C';
  } else {
    grade = 'D';
  }

  return {
    optionAId: groupA.optionId,
    optionBId: groupB.optionId,
    grade,
    reasons,
    mismatchedDimensions,
    adjustmentRequired,
    validForDirectRanking: grade === 'A' || grade === 'B',
  };
}

export function assessAllOptionComparability(groups: OptionRecordGroup[]): ComparabilityAssessment[] {
  const results: ComparabilityAssessment[] = [];
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      results.push(assessPairwiseComparability(groups[i], groups[j]));
    }
  }
  return results;
}
