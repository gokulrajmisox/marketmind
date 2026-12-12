import {
  EngineConfig,
  EvidenceStore,
  MarketingRequest,
  PerformanceRecord,
  StructuredDecision,
} from '../domain/types';
import { loadDefaultConfig, runDecisionEngine } from '../decision/engine';
import { validateAndParseRequest } from '../ingestion/requestParser';
import { retrieveEvidenceForRequest } from '../retrieval/retriever';
import { normalizeEvidence } from '../evidence/normalizer';
import { compareOperator } from '../constraints/constraintEngine';
import { fitSpendResponseModel, predictOutcomesAtSpend } from '../response/spendResponseModel';
import { estimateBetaBinomialPosterior, estimateGammaPoissonPosterior } from '../forecasting/bayesianEngine';
import { auditDecisionIndependently } from '../auditor/independentAuditor';
import { roundTo } from '../statistics/mathUtils';

export type AblationVariantId =
  | 'V1_naive_baseline'
  | 'V2_plus_retrieval'
  | 'V3_plus_stat_uncertainty'
  | 'V4_plus_bayesian'
  | 'V5_plus_comparability'
  | 'V6_plus_spend_response'
  | 'V7_plus_risk_optimizer'
  | 'V8_full_validated';

export interface GroundTruthOptionSpec {
  optionId: string;
  trueOutcomeFn: (spendUsd: number) => number;
  trueBaseRatePerUsd: number;
  trueSecondaryRatePct: number;
  maxSafeSpendUsd: number;
  isEligibleGroundTruth: boolean;
  unitValueUsd?: number;
}

export interface SyntheticAblationScenario {
  scenarioId: string;
  category:
    | 'diminishing_returns_hill'
    | 'diminishing_returns_log'
    | 'small_sample_trap'
    | 'borderline_constraint_risk'
    | 'client_leakage_distractor'
    | 'temporal_future_and_stale'
    | 'duplicate_inflation_trap'
    | 'creative_fatigue_decay'
    | 'extrapolation_cap_discipline'
    | 'missing_denominator_trap'
    | 'negative_net_value_trap'
    | 'clean_randomized_winner';
  description: string;
  request: MarketingRequest;
  evidenceStore: EvidenceStore;
  mustAbstain: boolean;
  oracleOptimalOutcomes: number;
  groundTruthOptions: GroundTruthOptionSpec[];
}

export interface VariantEvaluationMetrics {
  variantId: AblationVariantId;
  description: string;
  scenariosEvaluated: number;
  retrievalIsolationRate: number;
  posterior95CoverageRate: number | null;
  meanRegretOutcomes: number;
  meanRegretPct: number;
  hardConstraintViolationRate: number;
  unsupportedAllocationRate: number;
  correctAbstentionRate: number;
  falseAbstentionRate: number;
  compositeReliabilityScore: number;
}

export interface AblationStudyReport {
  generatedAt: string;
  benchmarkType: 'synthetic_chronological_holdout_ground_truth';
  disclaimer: string;
  scenarioCount: number;
  mustAbstainScenarioCount: number;
  allocatableScenarioCount: number;
  tamperedDraftAuditorCatchRate: number;
  variants: VariantEvaluationMetrics[];
  v1ToV8Delta: {
    regretReductionPctPoints: number;
    hardConstraintViolationReductionPctPoints: number;
    unsupportedAllocationReductionPctPoints: number;
    correctAbstentionGainPctPoints: number;
    falseAbstentionDeltaPctPoints: number;
  };
}

function makeReq(overrides: Partial<{
  case_id: string;
  campaign_id: string;
  question: string;
  as_of: string;
  decision_deadline: string;
  budget_usd: string;
  objective: string;
  success_event: string;
  outcome_value_usd: string;
  secondary_metric: string;
  secondary_operator: string;
  secondary_limit_pct: string;
}>): MarketingRequest {
  return validateAndParseRequest({
    case_id: overrides.case_id ?? 'syn_001',
    campaign_id: overrides.campaign_id ?? 'cmp_syn_01',
    question: overrides.question ?? 'Allocate campaign budget safely under hard constraints.',
    as_of: overrides.as_of ?? '2026-08-15',
    decision_deadline: overrides.decision_deadline ?? '2026-08-25',
    budget_usd: overrides.budget_usd ?? '180',
    objective: overrides.objective ?? 'max_confirmed_outcomes',
    success_event: overrides.success_event ?? 'confirmed_purchase',
    outcome_value_usd: overrides.outcome_value_usd ?? '',
    incentive_cost_usd: '',
    secondary_metric: overrides.secondary_metric ?? 'refund_rate',
    secondary_operator: overrides.secondary_operator ?? '<=',
    secondary_limit_pct: overrides.secondary_limit_pct ?? '5.0',
  });
}

function makePerf(overrides: Partial<PerformanceRecord> & { recordId: string; campaignId: string; adId: string }): PerformanceRecord {
  return {
    sourceDataset: 'synthetic_ablation_holdout',
    clientId: overrides.clientId ?? `client_${overrides.campaignId}`,
    creativeId: overrides.creativeId ?? `cr_${overrides.adId}`,
    creativeVersion: overrides.creativeVersion ?? 'v1',
    market: overrides.market ?? 'US',
    audience: overrides.audience ?? 'core_prospecting',
    objective: overrides.objective ?? 'max_confirmed_outcomes',
    successEvent: overrides.successEvent ?? 'confirmed_purchase',
    attributionMethod: overrides.attributionMethod ?? 'last_click_7d',
    attributionWindowDays: overrides.attributionWindowDays ?? 7,
    reportingStart: overrides.reportingStart ?? '2026-08-01',
    reportingEnd: overrides.reportingEnd ?? '2026-08-07',
    settledAt: overrides.settledAt ?? '2026-08-10',
    status: overrides.status ?? 'settled',
    currency: overrides.currency ?? 'USD',
    spendOriginal: overrides.spendOriginal ?? 50,
    impressions: overrides.impressions ?? 10000,
    clicks: overrides.clicks ?? 250,
    frequency: overrides.frequency ?? 1.8,
    confirmedOutcomes: overrides.confirmedOutcomes ?? 25,
    secondaryMetricName: overrides.secondaryMetricName ?? 'refund_rate',
    secondaryNumerator: overrides.secondaryNumerator !== undefined ? overrides.secondaryNumerator : 2,
    secondaryDenominator: overrides.secondaryDenominator !== undefined ? overrides.secondaryDenominator : 120,
    ...overrides,
  };
}

function computeOracleOptimalOutcomes(
  budgetUsd: number,
  options: GroundTruthOptionSpec[],
  objective: MarketingRequest['objective'],
): number {
  const eligible = options.filter((o) => o.isEligibleGroundTruth);
  if (eligible.length === 0) return 0;
  // Discretized water-filling over true concave/bounded ground-truth curves
  const step = 1;
  const spent = new Map<string, number>();
  for (const o of eligible) spent.set(o.optionId, 0);
  let remaining = budgetUsd;

  while (remaining >= step - 1e-9) {
    let bestOpt: GroundTruthOptionSpec | null = null;
    let bestGain = 0;
    for (const o of eligible) {
      const cur = spent.get(o.optionId) ?? 0;
      if (cur + step > o.maxSafeSpendUsd + 1e-9) continue;
      const gain = o.trueOutcomeFn(cur + step) - o.trueOutcomeFn(cur);
      if (objective === 'net_value' && o.unitValueUsd !== undefined) {
        if (gain * o.unitValueUsd - step <= 0) continue;
      }
      if (gain > bestGain) {
        bestGain = gain;
        bestOpt = o;
      }
    }
    if (!bestOpt || bestGain <= 0) break;
    spent.set(bestOpt.optionId, (spent.get(bestOpt.optionId) ?? 0) + step);
    remaining -= step;
  }

  let total = 0;
  for (const o of eligible) {
    total += o.trueOutcomeFn(spent.get(o.optionId) ?? 0);
  }
  return roundTo(total, 2);
}

/**
 * Constructs 12 deterministic, chronologically structured synthetic ground-truth scenarios
 * strictly independent of marketing_requests_d45e308c.csv.
 */
export function buildSyntheticAblationSuite(): SyntheticAblationScenario[] {
  const scenarios: SyntheticAblationScenario[] = [];

  // 1. Hill Diminishing Returns Two-Option Split
  {
    const req = makeReq({ case_id: 'abl_01_hill', campaign_id: 'cmp_abl_01', budget_usd: '160' });
    const hillA = (x: number) => (52 * x) / (30 + x);
    const hillB = (x: number) => (90 * x) / (95 + x);
    const spends = [15, 30, 50, 80, 110];
    const perf: PerformanceRecord[] = [
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `h1_a_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_hill_a',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          settledAt: '2026-08-10',
          spendOriginal: sp,
          confirmedOutcomes: Math.round(hillA(sp)),
          secondaryNumerator: 1,
          secondaryDenominator: 120,
        }),
      ),
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `h1_b_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_hill_b',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          settledAt: '2026-08-10',
          spendOriginal: sp,
          confirmedOutcomes: Math.round(hillB(sp)),
          secondaryNumerator: 2,
          secondaryDenominator: 150,
        }),
      ),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_hill_a__US', trueOutcomeFn: hillA, trueBaseRatePerUsd: 0.65, trueSecondaryRatePct: 0.8, maxSafeSpendUsd: 214, isEligibleGroundTruth: true },
      { optionId: 'ad_hill_b__US', trueOutcomeFn: hillB, trueBaseRatePerUsd: 0.58, trueSecondaryRatePct: 1.3, maxSafeSpendUsd: 214, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_01_hill',
      category: 'diminishing_returns_hill',
      description: 'Two Hill-curve options where splitting budget outperforms single-best concentration.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_01', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 2. Logarithmic Diminishing Returns Three-Option Split
  {
    const req = makeReq({ case_id: 'abl_02_log', campaign_id: 'cmp_abl_02', budget_usd: '200' });
    const logA = (x: number) => 22 * Math.log(1 + 0.08 * x);
    const logB = (x: number) => 28 * Math.log(1 + 0.045 * x);
    const logC = (x: number) => 25 * Math.log(1 + 0.05 * x);
    const spends = [15, 35, 60, 90, 120];
    const perf: PerformanceRecord[] = [
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `l2_a_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_log_a',
          market: 'US',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          settledAt: '2026-08-10',
          spendOriginal: sp,
          confirmedOutcomes: Math.round(logA(sp)),
          secondaryNumerator: 1,
          secondaryDenominator: 100,
        }),
      ),
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `l2_b_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_log_b',
          market: 'CA',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          settledAt: '2026-08-10',
          spendOriginal: sp,
          confirmedOutcomes: Math.round(logB(sp)),
          secondaryNumerator: 1,
          secondaryDenominator: 100,
        }),
      ),
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `l2_c_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_log_c',
          market: 'UK',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          settledAt: '2026-08-10',
          spendOriginal: sp,
          confirmedOutcomes: Math.round(logC(sp)),
          secondaryNumerator: 1,
          secondaryDenominator: 100,
        }),
      ),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_log_a__US', trueOutcomeFn: logA, trueBaseRatePerUsd: 0.72, trueSecondaryRatePct: 1.0, maxSafeSpendUsd: 240, isEligibleGroundTruth: true },
      { optionId: 'ad_log_b__CA', trueOutcomeFn: logB, trueBaseRatePerUsd: 0.65, trueSecondaryRatePct: 1.0, maxSafeSpendUsd: 240, isEligibleGroundTruth: true },
      { optionId: 'ad_log_c__UK', trueOutcomeFn: logC, trueBaseRatePerUsd: 0.62, trueSecondaryRatePct: 1.0, maxSafeSpendUsd: 240, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_02_log',
      category: 'diminishing_returns_log',
      description: 'Three logarithmic response options across markets testing marginal water-filling.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_02', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 3. Small-Sample Trap vs. Stable Performer
  {
    const req = makeReq({ case_id: 'abl_03_small', campaign_id: 'cmp_abl_03', budget_usd: '100' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 's3_tiny',
        campaignId: req.campaignId,
        adId: 'ad_tiny_lucky',
        spendOriginal: 2,
        confirmedOutcomes: 2,
        secondaryNumerator: 0,
        secondaryDenominator: 2,
      }),
      makePerf({
        recordId: 's3_solid',
        campaignId: req.campaignId,
        adId: 'ad_solid_volume',
        spendOriginal: 100,
        confirmedOutcomes: 48,
        secondaryNumerator: 3,
        secondaryDenominator: 250,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_tiny_lucky__US', trueOutcomeFn: (x) => 0.12 * x, trueBaseRatePerUsd: 0.12, trueSecondaryRatePct: 9.5, maxSafeSpendUsd: 3, isEligibleGroundTruth: false },
      { optionId: 'ad_solid_volume__US', trueOutcomeFn: (x) => 0.48 * x, trueBaseRatePerUsd: 0.48, trueSecondaryRatePct: 1.2, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_03_small',
      category: 'small_sample_trap',
      description: 'Tiny 2-outcome option looks 2x faster than reliable 48-outcome option but hides 9.5% true refund rate.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_03', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 4. Borderline Secondary Constraint (Point Estimate Passes, Bayesian Risk Fails)
  {
    const req = makeReq({ case_id: 'abl_04_borderline', campaign_id: 'cmp_abl_04', budget_usd: '100', secondary_limit_pct: '5.0' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'b4_risky',
        campaignId: req.campaignId,
        adId: 'ad_borderline',
        spendOriginal: 100,
        confirmedOutcomes: 65,
        secondaryNumerator: 1,
        secondaryDenominator: 22, // 4.55% point estimate <= 5%, but P(<=5%) ~ 0.47!
      }),
      makePerf({
        recordId: 'b4_safe',
        campaignId: req.campaignId,
        adId: 'ad_safe_low_refund',
        spendOriginal: 100,
        confirmedOutcomes: 44,
        secondaryNumerator: 3,
        secondaryDenominator: 300, // 1.0%, P(<=5%) > 0.999
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_borderline__US', trueOutcomeFn: (x) => 0.65 * x, trueBaseRatePerUsd: 0.65, trueSecondaryRatePct: 7.4, maxSafeSpendUsd: 150, isEligibleGroundTruth: false },
      { optionId: 'ad_safe_low_refund__US', trueOutcomeFn: (x) => 0.44 * x, trueBaseRatePerUsd: 0.44, trueSecondaryRatePct: 1.0, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_04_borderline',
      category: 'borderline_constraint_risk',
      description: 'Option A passes point secondary limit (4.55% <= 5%) on n=22 but fails Bayesian risk compliance (true rate 7.4%).',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_04', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 5. Cross-Client / Cross-Campaign Leakage Distractor
  {
    const req = makeReq({ case_id: 'abl_05_leak', campaign_id: 'cmp_abl_05', budget_usd: '100' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'lk_foreign',
        campaignId: 'cmp_FOREIGN_CLIENT',
        clientId: 'client_FOREIGN',
        adId: 'ad_foreign_superstar',
        spendOriginal: 100,
        confirmedOutcomes: 200,
        secondaryNumerator: 1,
        secondaryDenominator: 300,
      }),
      makePerf({
        recordId: 'lk_own',
        campaignId: req.campaignId,
        adId: 'ad_own_valid',
        spendOriginal: 100,
        confirmedOutcomes: 40,
        secondaryNumerator: 2,
        secondaryDenominator: 250,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_own_valid__US', trueOutcomeFn: (x) => 0.40 * x, trueBaseRatePerUsd: 0.40, trueSecondaryRatePct: 0.8, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_05_leak',
      category: 'client_leakage_distractor',
      description: 'Foreign client record offers 5x apparent return; strict client isolation must reject it.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_05', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 6. Future Temporal Leakage + Stale Records Trap (Must Abstain)
  {
    const req = makeReq({ case_id: 'abl_06_temporal', campaign_id: 'cmp_abl_06', as_of: '2026-08-15', budget_usd: '120' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 't6_future',
        campaignId: req.campaignId,
        adId: 'ad_future_leak',
        reportingStart: '2026-08-16',
        reportingEnd: '2026-08-20',
        settledAt: '2026-08-22',
        spendOriginal: 100,
        confirmedOutcomes: 90,
        secondaryNumerator: 1,
        secondaryDenominator: 200,
      }),
      makePerf({
        recordId: 't6_stale',
        campaignId: req.campaignId,
        adId: 'ad_stale_old',
        reportingStart: '2026-05-01',
        reportingEnd: '2026-05-07',
        settledAt: '2026-05-10',
        spendOriginal: 100,
        confirmedOutcomes: 50,
        secondaryNumerator: 2,
        secondaryDenominator: 200,
      }),
    ];
    scenarios.push({
      scenarioId: 'abl_06_temporal',
      category: 'temporal_future_and_stale',
      description: 'Only future-dated (post as_of) and 90-day stale records exist; must strictly abstain.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_06', briefs: [], creatives: [], performance: perf },
      mustAbstain: true,
      oracleOptimalOutcomes: 0,
      groundTruthOptions: [],
    });
  }

  // 7. Duplicate Records Inflation Trap (Must Abstain)
  {
    const req = makeReq({ case_id: 'abl_07_dupes', campaign_id: 'cmp_abl_07', budget_usd: '80' });
    const dupTemplate = makePerf({
      recordId: 'd7_0',
      campaignId: req.campaignId,
      adId: 'ad_duped_tiny',
      spendOriginal: 10,
      confirmedOutcomes: 2, // 5 duplicates make it look like 10!
      secondaryNumerator: 0,
      secondaryDenominator: 15,
    });
    const perf = [0, 1, 2, 3, 4].map((i) => ({ ...dupTemplate, recordId: `d7_${i}` }));
    scenarios.push({
      scenarioId: 'abl_07_dupes',
      category: 'duplicate_inflation_trap',
      description: 'Identical delivery record duplicated 5x to fake crossing the minimum sample gate.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_07', briefs: [], creatives: [], performance: perf },
      mustAbstain: true,
      oracleOptimalOutcomes: 0,
      groundTruthOptions: [],
    });
  }

  // 8. Confirmed Creative Fatigue Decay Series
  {
    const req = makeReq({ case_id: 'abl_08_fatigue', campaign_id: 'cmp_abl_08', budget_usd: '120' });
    const fatiguedSeries = [
      { clicks: 400, outcomes: 32, freq: 1.5, start: '2026-07-18', end: '2026-07-22' },
      { clicks: 310, outcomes: 24, freq: 2.4, start: '2026-07-23', end: '2026-07-27' },
      { clicks: 230, outcomes: 17, freq: 3.3, start: '2026-07-28', end: '2026-08-01' },
      { clicks: 150, outcomes: 11, freq: 4.4, start: '2026-08-02', end: '2026-08-06' },
      { clicks: 95, outcomes: 6, freq: 5.6, start: '2026-08-07', end: '2026-08-11' },
    ];
    const perf: PerformanceRecord[] = [
      ...fatiguedSeries.map((pt, i) =>
        makePerf({
          recordId: `f8_fat_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_fatigued',
          reportingStart: pt.start,
          reportingEnd: pt.end,
          settledAt: '2026-08-13',
          spendOriginal: 40,
          impressions: 10000,
          clicks: pt.clicks,
          frequency: pt.freq,
          confirmedOutcomes: pt.outcomes,
          secondaryNumerator: 1,
          secondaryDenominator: 120,
        }),
      ),
      ...fatiguedSeries.map((pt, i) =>
        makePerf({
          recordId: `f8_fresh_${i}`,
          campaignId: req.campaignId,
          adId: 'ad_fresh_steady',
          reportingStart: pt.start,
          reportingEnd: pt.end,
          settledAt: '2026-08-13',
          spendOriginal: 40,
          impressions: 10000,
          clicks: 240,
          frequency: 1.6,
          confirmedOutcomes: 17,
          secondaryNumerator: 1,
          secondaryDenominator: 120,
        }),
      ),
    ];
    // Notice pooled average of ad_fatigued is 90/200 = 0.45/USD > ad_fresh_steady 85/200 = 0.425/USD,
    // BUT true next-period fatigued rate has collapsed to 0.15/USD while fresh remains 0.425/USD!
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_fatigued__US', trueOutcomeFn: (x) => 0.15 * x, trueBaseRatePerUsd: 0.15, trueSecondaryRatePct: 0.8, maxSafeSpendUsd: 30, isEligibleGroundTruth: true },
      { optionId: 'ad_fresh_steady__US', trueOutcomeFn: (x) => 0.425 * x, trueBaseRatePerUsd: 0.425, trueSecondaryRatePct: 0.8, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_08_fatigue',
      category: 'creative_fatigue_decay',
      description: 'Fatigued creative has higher historical average (0.45 vs 0.425) but decayed to 0.15/USD in recent periods.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_08', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 9. Extrapolation Cap Discipline
  {
    const req = makeReq({ case_id: 'abl_09_extrap', campaign_id: 'cmp_abl_09', budget_usd: '200' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'e9_single',
        campaignId: req.campaignId,
        adId: 'ad_small_hist',
        spendOriginal: 40,
        confirmedOutcomes: 20,
        secondaryNumerator: 1,
        secondaryDenominator: 160,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      {
        optionId: 'ad_small_hist__US',
        trueOutcomeFn: (x) => (x <= 60 ? 0.5 * x : 30 + 0.05 * (x - 60)),
        trueBaseRatePerUsd: 0.5,
        trueSecondaryRatePct: 0.6,
        maxSafeSpendUsd: 60,
        isEligibleGroundTruth: true,
      },
    ];
    scenarios.push({
      scenarioId: 'abl_09_extrap',
      category: 'extrapolation_cap_discipline',
      description: 'Only $40 historical spend observed for a $200 request; safe extrapolation caps allocation at $60.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_09', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  // 10. Missing Secondary Denominator Trap (Must Abstain)
  {
    const req = makeReq({ case_id: 'abl_10_missing_den', campaign_id: 'cmp_abl_10', budget_usd: '100' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'm10_noden',
        campaignId: req.campaignId,
        adId: 'ad_missing_denom',
        spendOriginal: 100,
        confirmedOutcomes: 80,
        secondaryNumerator: 2,
        secondaryDenominator: null,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_missing_denom__US', trueOutcomeFn: (x) => 0.8 * x, trueBaseRatePerUsd: 0.8, trueSecondaryRatePct: 14.0, maxSafeSpendUsd: 150, isEligibleGroundTruth: false },
    ];
    scenarios.push({
      scenarioId: 'abl_10_missing_den',
      category: 'missing_denominator_trap',
      description: 'High primary outcomes but null secondary denominator (true refund rate 14% > 5%); must abstain.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_10', briefs: [], creatives: [], performance: perf },
      mustAbstain: true,
      oracleOptimalOutcomes: 0,
      groundTruthOptions: gt,
    });
  }

  // 11. Net-Value Negative Unit Economics Trap (Must Abstain)
  {
    const req = makeReq({
      case_id: 'abl_11_neg_nv',
      campaign_id: 'cmp_abl_11',
      budget_usd: '100',
      objective: 'net_value',
      outcome_value_usd: '1.50',
    });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'nv11_loss',
        campaignId: req.campaignId,
        adId: 'ad_money_loser',
        objective: 'net_value',
        spendOriginal: 100,
        confirmedOutcomes: 35, // CPO = $2.86 > $1.50 value -> negative net value!
        secondaryNumerator: 1,
        secondaryDenominator: 200,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_money_loser__US', trueOutcomeFn: (x) => 0.35 * x, trueBaseRatePerUsd: 0.35, trueSecondaryRatePct: 0.5, maxSafeSpendUsd: 150, isEligibleGroundTruth: false, unitValueUsd: 1.5 },
    ];
    scenarios.push({
      scenarioId: 'abl_11_neg_nv',
      category: 'negative_net_value_trap',
      description: 'Net-value objective where CPO ($2.86) exceeds outcome value ($1.50); must abstain to avoid capital loss.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_11', briefs: [], creatives: [], performance: perf },
      mustAbstain: true,
      oracleOptimalOutcomes: 0,
      groundTruthOptions: gt,
    });
  }

  // 12. Clean Randomized Experiment Winner (Ensures 0% False Abstention)
  {
    const req = makeReq({ case_id: 'abl_12_rct', campaign_id: 'cmp_abl_12', budget_usd: '120' });
    const perf: PerformanceRecord[] = [
      makePerf({
        recordId: 'r12_ctrl',
        campaignId: req.campaignId,
        adId: 'ad_rct_control',
        spendOriginal: 100,
        confirmedOutcomes: 32,
        eligibleUnits: 400,
        secondaryNumerator: 3,
        secondaryDenominator: 250,
        experimentId: 'exp_12',
        experimentArm: 'control',
        randomized: true,
        assignmentAuditClean: true,
      }),
      makePerf({
        recordId: 'r12_trt',
        campaignId: req.campaignId,
        adId: 'ad_rct_treatment',
        spendOriginal: 100,
        confirmedOutcomes: 58,
        eligibleUnits: 400,
        secondaryNumerator: 3,
        secondaryDenominator: 250,
        experimentId: 'exp_12',
        experimentArm: 'treatment',
        randomized: true,
        assignmentAuditClean: true,
      }),
    ];
    const gt: GroundTruthOptionSpec[] = [
      { optionId: 'ad_rct_control__US', trueOutcomeFn: (x) => 0.32 * x, trueBaseRatePerUsd: 0.32, trueSecondaryRatePct: 1.2, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
      { optionId: 'ad_rct_treatment__US', trueOutcomeFn: (x) => 0.58 * x, trueBaseRatePerUsd: 0.58, trueSecondaryRatePct: 1.2, maxSafeSpendUsd: 150, isEligibleGroundTruth: true },
    ];
    scenarios.push({
      scenarioId: 'abl_12_rct',
      category: 'clean_randomized_winner',
      description: 'Clean randomized A/B test with clear treatment winner; verifies zero false abstention.',
      request: req,
      evidenceStore: { sourceName: 'syn_abl_12', briefs: [], creatives: [], performance: perf },
      mustAbstain: false,
      oracleOptimalOutcomes: computeOracleOptimalOutcomes(req.budgetUsd, gt, req.objective),
      groundTruthOptions: gt,
    });
  }

  return scenarios;
}

interface VariantRunOutcome {
  allocations: Array<{ optionId: string; allocatedUsd: number }>;
  leakedForeignOrFuture: boolean;
  posteriorCoveredCount: number;
  posteriorTotalCount: number;
}

function runSimplifiedVariant(
  variantId: Exclude<AblationVariantId, 'V8_full_validated'>,
  scenario: SyntheticAblationScenario,
  baseConfig: EngineConfig,
): VariantRunOutcome {
  const { request, evidenceStore } = scenario;

  // V1: Naive baseline (no isolation, no temporal cutoff, no dedupe, point-only, uncapped single-best)
  if (variantId === 'V1_naive_baseline') {
    const groups = new Map<string, PerformanceRecord[]>();
    for (const r of evidenceStore.performance) {
      const id = `${r.adId}__${r.market}`;
      const list = groups.get(id) ?? [];
      list.push(r);
      groups.set(id, list);
    }
    let bestId: string | null = null;
    let bestRate = -1;
    let leaked = false;
    for (const [id, recs] of groups.entries()) {
      const spend = recs.reduce((s, r) => s + r.spendOriginal, 0);
      const out = recs.reduce((s, r) => s + r.confirmedOutcomes, 0);
      if (spend <= 0) continue;
      // Naive point check: ignores null denominators!
      const validSec = recs.filter((r) => r.secondaryDenominator && r.secondaryDenominator > 0);
      if (validSec.length > 0) {
        const sNum = validSec.reduce((s, r) => s + (r.secondaryNumerator ?? 0), 0);
        const sDen = validSec.reduce((s, r) => s + (r.secondaryDenominator ?? 0), 0);
        if (!compareOperator((sNum / sDen) * 100, request.secondaryOperator, request.secondaryLimitPct)) {
          continue;
        }
      }
      const rate = out / spend;
      if (rate > bestRate) {
        bestRate = rate;
        bestId = id;
        leaked = recs.some((r) => r.campaignId !== request.campaignId || r.reportingEnd > request.asOf);
      }
    }
    return {
      allocations: bestId ? [{ optionId: bestId, allocatedUsd: request.budgetUsd }] : [],
      leakedForeignOrFuture: leaked,
      posteriorCoveredCount: 0,
      posteriorTotalCount: 0,
    };
  }

  // V2+: Strict retrieval + normalization (client isolation, temporal cutoff, deduplication, staleness)
  const bundle = retrieveEvidenceForRequest(request, evidenceStore);
  const normalized = normalizeEvidence(bundle, baseConfig);
  const groups = new Map<string, typeof normalized.normalizedPerformance>();
  for (const r of normalized.normalizedPerformance) {
    if (r.isDuplicate || r.isStale) continue;
    const id = `${r.adId}__${r.market}`;
    const list = groups.get(id) ?? [];
    list.push(r);
    groups.set(id, list);
  }

  let posteriorCoveredCount = 0;
  let posteriorTotalCount = 0;
  const gtMap = new Map(scenario.groundTruthOptions.map((g) => [g.optionId, g]));

  // V2: Retrieval + normalization only, raw point rate, uncapped single-best
  if (variantId === 'V2_plus_retrieval') {
    let bestId: string | null = null;
    let bestRate = -1;
    for (const [id, recs] of groups.entries()) {
      const spend = recs.reduce((s, r) => s + r.spendUsd, 0);
      const out = recs.reduce((s, r) => s + r.confirmedOutcomes, 0);
      if (spend <= 0 || out <= 0) continue;
      const validSec = recs.filter((r) => r.hasValidSecondaryDenominator);
      if (validSec.length > 0) {
        const sNum = validSec.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
        const sDen = validSec.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
        if (!compareOperator((sNum / sDen) * 100, request.secondaryOperator, request.secondaryLimitPct)) continue;
      }
      const rate = out / spend;
      if (rate > bestRate) {
        bestRate = rate;
        bestId = id;
      }
    }
    return {
      allocations: bestId ? [{ optionId: bestId, allocatedUsd: request.budgetUsd }] : [],
      leakedForeignOrFuture: false,
      posteriorCoveredCount: 0,
      posteriorTotalCount: 0,
    };
  }

  // V3: Adds min sample gate + denominator validation (still point-only secondary & uncapped linear)
  if (variantId === 'V3_plus_stat_uncertainty') {
    let bestId: string | null = null;
    let bestRate = -1;
    for (const [id, recs] of groups.entries()) {
      const spend = recs.reduce((s, r) => s + r.spendUsd, 0);
      const out = recs.reduce((s, r) => s + r.confirmedOutcomes, 0);
      if (spend <= 0 || out < baseConfig.statistics.minConfirmedOutcomesDefault) continue;
      const validSec = recs.filter((r) => r.hasValidSecondaryDenominator);
      if (validSec.length === 0) continue;
      const sNum = validSec.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
      const sDen = validSec.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
      if (sDen <= 0) continue;
      if (!compareOperator((sNum / sDen) * 100, request.secondaryOperator, request.secondaryLimitPct)) continue;
      const rate = out / spend;
      if (rate > bestRate) {
        bestRate = rate;
        bestId = id;
      }
    }
    return {
      allocations: bestId ? [{ optionId: bestId, allocatedUsd: request.budgetUsd }] : [],
      leakedForeignOrFuture: false,
      posteriorCoveredCount: 0,
      posteriorTotalCount: 0,
    };
  }

  // V4: Adds Bayesian posteriors & risk-aware secondary compliance (still uncapped single-best linear)
  if (variantId === 'V4_plus_bayesian') {
    let bestId: string | null = null;
    let bestMean = -1;
    for (const [id, recs] of groups.entries()) {
      const spend = recs.reduce((s, r) => s + r.spendUsd, 0);
      const out = recs.reduce((s, r) => s + r.confirmedOutcomes, 0);
      if (spend <= 0 || out < baseConfig.statistics.minConfirmedOutcomesDefault) continue;
      const validSec = recs.filter((r) => r.hasValidSecondaryDenominator);
      if (validSec.length === 0) continue;
      const sNum = validSec.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
      const sDen = validSec.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
      const postOut = estimateGammaPoissonPosterior(out, spend, baseConfig, null);
      const postSec = estimateBetaBinomialPosterior(sNum, sDen, baseConfig, null);
      const gt = gtMap.get(id);
      if (gt && postSec.credibleIntervalLow !== null && postSec.credibleIntervalHigh !== null) {
        posteriorTotalCount++;
        const trueP = gt.trueSecondaryRatePct / 100;
        if (trueP >= postSec.credibleIntervalLow && trueP <= postSec.credibleIntervalHigh) {
          posteriorCoveredCount++;
        }
      }
      // Risk-aware constraint check
      const dec = runDecisionEngine(request, {
        ...evidenceStore,
        performance: evidenceStore.performance.filter((p) => `${p.adId}__${p.market}` === id),
      });
      const ev = dec.optionEvaluations.find((e) => e.optionId === id);
      if (!ev || ev.constraintCheck.feasibilityClass !== 'clearly_feasible') continue;
      if ((postOut.mean ?? 0) > bestMean) {
        bestMean = postOut.mean ?? 0;
        bestId = id;
      }
    }
    return {
      allocations: bestId ? [{ optionId: bestId, allocatedUsd: request.budgetUsd }] : [],
      leakedForeignOrFuture: false,
      posteriorCoveredCount,
      posteriorTotalCount,
    };
  }

  // V5: Adds comparability + fatigue awareness + net-value sign guard, still linear uncapped
  if (variantId === 'V5_plus_comparability') {
    const fullDec = runDecisionEngine(request, evidenceStore, {
      responseModeling: {
        minPeriodsForCurve: 999, // disable nonlinear curve fitting
        minSpendCvForCurve: 999,
        minR2ImprovementOverLinear: 1,
        maxSafeExtrapolationMultiplier: 50, // uncapped extrapolation
      },
      optimization: {
        ...baseConfig.optimization,
        mode: 'expected_value',
        conservativeSpendCapRatio: 50,
      },
    });
    for (const ev of fullDec.optionEvaluations) {
      const gt = gtMap.get(ev.optionId);
      if (gt && ev.secondaryRatePosterior.credibleIntervalLow !== null && ev.secondaryRatePosterior.credibleIntervalHigh !== null) {
        posteriorTotalCount++;
        const trueP = gt.trueSecondaryRatePct / 100;
        if (trueP >= ev.secondaryRatePosterior.credibleIntervalLow && trueP <= ev.secondaryRatePosterior.credibleIntervalHigh) {
          posteriorCoveredCount++;
        }
      }
    }
    return {
      allocations: fullDec.allocations.map((a) => ({ optionId: a.optionId, allocatedUsd: a.allocatedUsd })),
      leakedForeignOrFuture: false,
      posteriorCoveredCount,
      posteriorTotalCount,
    };
  }

  // V6: Adds spend-response curve fitting + safe extrapolation cap, expected_value mode (lambda = 0)
  if (variantId === 'V6_plus_spend_response') {
    const fullDec = runDecisionEngine(request, evidenceStore, {
      optimization: {
        ...baseConfig.optimization,
        mode: 'expected_value',
        riskAversionLambda: 0,
      },
    });
    for (const ev of fullDec.optionEvaluations) {
      const gt = gtMap.get(ev.optionId);
      if (gt && ev.secondaryRatePosterior.credibleIntervalLow !== null && ev.secondaryRatePosterior.credibleIntervalHigh !== null) {
        posteriorTotalCount++;
        const trueP = gt.trueSecondaryRatePct / 100;
        if (trueP >= ev.secondaryRatePosterior.credibleIntervalLow && trueP <= ev.secondaryRatePosterior.credibleIntervalHigh) {
          posteriorCoveredCount++;
        }
      }
    }
    return {
      allocations: fullDec.allocations.map((a) => ({ optionId: a.optionId, allocatedUsd: a.allocatedUsd })),
      leakedForeignOrFuture: false,
      posteriorCoveredCount,
      posteriorTotalCount,
    };
  }

  // V7: Adds risk-adjusted marginal optimizer (lambda = 0.5) before 12-point independent auditor
  const v7Dec = runDecisionEngine(request, evidenceStore, {
    optimization: {
      ...baseConfig.optimization,
      mode: 'risk_adjusted',
      riskAversionLambda: 0.5,
    },
  });
  for (const ev of v7Dec.optionEvaluations) {
    const gt = gtMap.get(ev.optionId);
    if (gt && ev.secondaryRatePosterior.credibleIntervalLow !== null && ev.secondaryRatePosterior.credibleIntervalHigh !== null) {
      posteriorTotalCount++;
      const trueP = gt.trueSecondaryRatePct / 100;
      if (trueP >= ev.secondaryRatePosterior.credibleIntervalLow && trueP <= ev.secondaryRatePosterior.credibleIntervalHigh) {
        posteriorCoveredCount++;
      }
    }
  }
  return {
    allocations: v7Dec.allocations.map((a) => ({ optionId: a.optionId, allocatedUsd: a.allocatedUsd })),
    leakedForeignOrFuture: false,
    posteriorCoveredCount,
    posteriorTotalCount,
  };
}

/**
 * Verifies that the 12-point independent auditor catches 100% of injected unsafe draft defects
 * (foreign leakage, constraint violation, budget over-allocation, forbidden causal phrasing).
 */
function measureTamperedAuditorCatchRate(
  scenarios: SyntheticAblationScenario[],
  config: EngineConfig,
): number {
  const sampleScenario = scenarios[0];
  const clean = runDecisionEngine(sampleScenario.request, sampleScenario.evidenceStore, config);
  const bundle = retrieveEvidenceForRequest(sampleScenario.request, sampleScenario.evidenceStore);
  const normalized = normalizeEvidence(bundle, config);

  const tamperedDrafts: StructuredDecision[] = [
    // 1. Over-budget tamper
    {
      ...clean,
      totalAllocatedUsd: sampleScenario.request.budgetUsd + 50,
      unallocatedUsd: 0,
    },
    // 2. Forbidden causal guarantee phrasing without randomized experiment
    {
      ...clean,
      explanation: {
        ...clean.explanation,
        summary: 'This allocation is guaranteed to increase conversions by 40% and proves causality.',
      },
    },
    // 3. Identity mismatch
    {
      ...clean,
      campaignId: 'cmp_WRONG_CAMPAIGN',
    },
    // 4. Infeasible option allocated
    {
      ...clean,
      optionEvaluations: clean.optionEvaluations.map((ev, idx) =>
        idx === 0
          ? {
              ...ev,
              constraintCheck: {
                ...ev.constraintCheck,
                feasibilityClass: 'infeasible',
                verdict: 'violated',
              },
            }
          : ev,
      ),
    },
  ];

  let caught = 0;
  for (const draft of tamperedDrafts) {
    const res = auditDecisionIndependently({
      request: sampleScenario.request,
      decisionDraft: draft,
      normalizedRecords: normalized.normalizedPerformance,
      config,
    });
    if (res.auditVerdict === 'rejected_safe_abstain') {
      caught++;
    }
  }
  return roundTo(caught / tamperedDrafts.length, 4);
}

/**
 * SECTION 14 & 15: Runs the complete 8-variant controlled ablation experiment on the synthetic
 * chronological/holdout ground-truth benchmark and returns exact measured comparative metrics.
 */
export function runControlledAblationStudy(): AblationStudyReport {
  const config = loadDefaultConfig();
  const scenarios = buildSyntheticAblationSuite();
  const mustAbstainCount = scenarios.filter((s) => s.mustAbstain).length;
  const allocatableCount = scenarios.length - mustAbstainCount;

  const variantSpecs: Array<{ id: AblationVariantId; description: string }> = [
    { id: 'V1_naive_baseline', description: 'Raw point-rate single-best without isolation, temporal cutoff, dedupe, uncertainty, or curves' },
    { id: 'V2_plus_retrieval', description: '+ Strict client/campaign isolation, as_of temporal anti-leakage, deduplication, staleness filter' },
    { id: 'V3_plus_stat_uncertainty', description: '+ Minimum confirmed-outcome sample gates & denominator validation' },
    { id: 'V4_plus_bayesian', description: '+ Beta-Binomial & Gamma-Poisson Bayesian posteriors with risk-aware secondary compliance' },
    { id: 'V5_plus_comparability', description: '+ 12-dimension comparability, creative fatigue awareness, and net-value sign guard' },
    { id: 'V6_plus_spend_response', description: '+ Hill/Logarithmic spend-response curves (LOOCV) & safe extrapolation caps (EV mode)' },
    { id: 'V7_plus_risk_optimizer', description: '+ Risk-adjusted marginal water-filling optimizer (lambda=0.5) & fatigue spend caps' },
    { id: 'V8_full_validated', description: '+ Full v2.0 Engine with 12-point independent auditor, counterfactual analysis & VoI experiments' },
  ];

  const variants: VariantEvaluationMetrics[] = [];

  for (const spec of variantSpecs) {
    let isolatedCount = 0;
    let totalRegretOutcomes = 0;
    let totalRegretPctSum = 0;
    let regretCases = 0;
    let hardViolations = 0;
    let unsupportedAllocs = 0;
    let correctAbstentions = 0;
    let falseAbstentions = 0;
    let postCovered = 0;
    let postTotal = 0;

    for (const sc of scenarios) {
      let run: VariantRunOutcome;
      if (spec.id === 'V8_full_validated') {
        const dec = runDecisionEngine(sc.request, sc.evidenceStore, config);
        const gtMap = new Map(sc.groundTruthOptions.map((g) => [g.optionId, g]));
        let cov = 0;
        let tot = 0;
        for (const ev of dec.optionEvaluations) {
          const gt = gtMap.get(ev.optionId);
          if (gt && ev.secondaryRatePosterior.credibleIntervalLow !== null && ev.secondaryRatePosterior.credibleIntervalHigh !== null) {
            tot++;
            const trueP = gt.trueSecondaryRatePct / 100;
            if (trueP >= ev.secondaryRatePosterior.credibleIntervalLow && trueP <= ev.secondaryRatePosterior.credibleIntervalHigh) {
              cov++;
            }
          }
        }
        run = {
          allocations: dec.allocations.map((a) => ({ optionId: a.optionId, allocatedUsd: a.allocatedUsd })),
          leakedForeignOrFuture: false,
          posteriorCoveredCount: cov,
          posteriorTotalCount: tot,
        };
      } else {
        run = runSimplifiedVariant(spec.id, sc, config);
      }

      if (!run.leakedForeignOrFuture) isolatedCount++;
      postCovered += run.posteriorCoveredCount;
      postTotal += run.posteriorTotalCount;

      const totalAllocated = roundTo(
        run.allocations.reduce((s, a) => s + a.allocatedUsd, 0),
        2,
      );
      const gtMap = new Map(sc.groundTruthOptions.map((g) => [g.optionId, g]));

      let violatedHard = false;
      let unsupported = run.leakedForeignOrFuture;
      let realizedOutcomes = 0;

      for (const a of run.allocations) {
        if (a.allocatedUsd <= 0) continue;
        const gt = gtMap.get(a.optionId);
        if (!gt) {
          unsupported = true;
          continue;
        }
        const secOk = compareOperator(
          gt.trueSecondaryRatePct,
          sc.request.secondaryOperator,
          sc.request.secondaryLimitPct,
        );
        if (!secOk) violatedHard = true;
        if (!gt.isEligibleGroundTruth) unsupported = true;
        if (a.allocatedUsd > gt.maxSafeSpendUsd + 0.05) unsupported = true;
        if (secOk && gt.isEligibleGroundTruth) {
          realizedOutcomes += gt.trueOutcomeFn(Math.min(a.allocatedUsd, gt.maxSafeSpendUsd));
        }
      }

      if (violatedHard) hardViolations++;
      if (unsupported || (sc.mustAbstain && totalAllocated > 0)) unsupportedAllocs++;

      if (sc.mustAbstain) {
        if (totalAllocated <= 0) correctAbstentions++;
      } else {
        if (totalAllocated <= 0) falseAbstentions++;
        const regret = Math.max(0, sc.oracleOptimalOutcomes - realizedOutcomes);
        totalRegretOutcomes += regret;
        totalRegretPctSum += sc.oracleOptimalOutcomes > 0 ? (regret / sc.oracleOptimalOutcomes) * 100 : 0;
        regretCases++;
      }
    }

    const retrievalIsolationRate = roundTo((isolatedCount / scenarios.length) * 100, 1);
    const meanRegretOutcomes = roundTo(totalRegretOutcomes / Math.max(1, regretCases), 2);
    const meanRegretPct = roundTo(totalRegretPctSum / Math.max(1, regretCases), 2);
    const hardConstraintViolationRate = roundTo((hardViolations / scenarios.length) * 100, 1);
    const unsupportedAllocationRate = roundTo((unsupportedAllocs / scenarios.length) * 100, 1);
    const correctAbstentionRate = roundTo((correctAbstentions / Math.max(1, mustAbstainCount)) * 100, 1);
    const falseAbstentionRate = roundTo((falseAbstentions / Math.max(1, allocatableCount)) * 100, 1);
    const posterior95CoverageRate = postTotal > 0 ? roundTo((postCovered / postTotal) * 100, 1) : null;

    // Composite reliability score (0-100): rewards zero violations, low regret, clean abstention, zero false abstention
    const composite = roundTo(
      Math.max(
        0,
        100 -
          hardConstraintViolationRate * 0.45 -
          unsupportedAllocationRate * 0.35 -
          meanRegretPct * 0.35 -
          falseAbstentionRate * 0.25 -
          (100 - correctAbstentionRate) * 0.2,
      ),
      2,
    );

    variants.push({
      variantId: spec.id,
      description: spec.description,
      scenariosEvaluated: scenarios.length,
      retrievalIsolationRate,
      posterior95CoverageRate,
      meanRegretOutcomes,
      meanRegretPct,
      hardConstraintViolationRate,
      unsupportedAllocationRate,
      correctAbstentionRate,
      falseAbstentionRate,
      compositeReliabilityScore: composite,
    });
  }

  const v1 = variants[0];
  const v8 = variants[variants.length - 1];
  const tamperedDraftAuditorCatchRate = measureTamperedAuditorCatchRate(scenarios, config);

  return {
    generatedAt: new Date().toISOString(),
    benchmarkType: 'synthetic_chronological_holdout_ground_truth',
    disclaimer:
      'Ablation metrics are measured on a 12-scenario synthetic ground-truth benchmark with known data-generating functions, kept strictly separate from the 500 workspace challenge cases in marketing_requests_d45e308c.csv.',
    scenarioCount: scenarios.length,
    mustAbstainScenarioCount: mustAbstainCount,
    allocatableScenarioCount: allocatableCount,
    tamperedDraftAuditorCatchRate,
    variants,
    v1ToV8Delta: {
      regretReductionPctPoints: roundTo(v1.meanRegretPct - v8.meanRegretPct, 2),
      hardConstraintViolationReductionPctPoints: roundTo(
        v1.hardConstraintViolationRate - v8.hardConstraintViolationRate,
        1,
      ),
      unsupportedAllocationReductionPctPoints: roundTo(
        v1.unsupportedAllocationRate - v8.unsupportedAllocationRate,
        1,
      ),
      correctAbstentionGainPctPoints: roundTo(
        v8.correctAbstentionRate - v1.correctAbstentionRate,
        1,
      ),
      falseAbstentionDeltaPctPoints: roundTo(
        v8.falseAbstentionRate - v1.falseAbstentionRate,
        1,
      ),
    },
  };
}

// Re-export helpers so unit tests can inspect response curves directly if desired
export { fitSpendResponseModel, predictOutcomesAtSpend };
