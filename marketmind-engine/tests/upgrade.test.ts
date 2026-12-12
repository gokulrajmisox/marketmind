import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadDefaultConfig, runDecisionEngine } from '../modules/decision/engine';
import { validateAndParseRequest } from '../modules/ingestion/requestParser';
import { retrieveEvidenceForRequest } from '../modules/retrieval/retriever';
import { normalizeEvidence } from '../modules/evidence/normalizer';
import { fitSpendResponseModel, predictOutcomesAtSpend } from '../modules/response/spendResponseModel';
import { detectCreativeFatigue } from '../modules/fatigue/creativeFatigueEngine';
import { evaluateSecondaryConstraint } from '../modules/constraints/constraintEngine';
import { assessPairwiseComparability } from '../modules/comparisons/comparability';
import { auditDecisionIndependently } from '../modules/auditor/independentAuditor';
import { DecisionMemoryStore } from '../modules/memory/decisionMemory';
import { runControlledAblationStudy } from '../modules/evaluation/ablationRunner';
import { EvidenceStore, NormalizedPerformanceRecord, PerformanceRecord } from '../modules/domain/types';

const config = loadDefaultConfig();

function makeReq(overrides: Partial<Record<string, string>> = {}) {
  return validateAndParseRequest({
    case_id: overrides.case_id ?? 'upg_case_1',
    campaign_id: overrides.campaign_id ?? 'cmp_upg_1',
    question: overrides.question ?? 'Optimize budget allocation under hard secondary constraint.',
    as_of: overrides.as_of ?? '2026-08-15',
    decision_deadline: overrides.decision_deadline ?? '2026-08-25',
    budget_usd: overrides.budget_usd ?? '160',
    objective: overrides.objective ?? 'max_confirmed_outcomes',
    success_event: overrides.success_event ?? 'confirmed_purchase',
    outcome_value_usd: overrides.outcome_value_usd ?? '',
    incentive_cost_usd: '',
    secondary_metric: overrides.secondary_metric ?? 'refund_rate',
    secondary_operator: overrides.secondary_operator ?? '<=',
    secondary_limit_pct: overrides.secondary_limit_pct ?? '5.0',
  });
}

function makePerf(overrides: Partial<PerformanceRecord> & { recordId: string; adId: string }): PerformanceRecord {
  return {
    sourceDataset: 'unit_test_v2',
    clientId: 'client_cmp_upg_1',
    campaignId: 'cmp_upg_1',
    creativeId: `cr_${overrides.adId}`,
    creativeVersion: 'v1',
    market: 'US',
    audience: 'core_audience',
    objective: 'max_confirmed_outcomes',
    successEvent: 'confirmed_purchase',
    attributionMethod: 'last_click_7d',
    attributionWindowDays: 7,
    reportingStart: '2026-08-01',
    reportingEnd: '2026-08-07',
    settledAt: '2026-08-10',
    status: 'settled',
    currency: 'USD',
    spendOriginal: 50,
    impressions: 10000,
    clicks: 260,
    frequency: 1.7,
    confirmedOutcomes: 25,
    secondaryMetricName: 'refund_rate',
    secondaryNumerator: 1,
    secondaryDenominator: 150,
    ...overrides,
  };
}

function toNormalized(recs: PerformanceRecord[], req = makeReq()): NormalizedPerformanceRecord[] {
  const store: EvidenceStore = { sourceName: 'test', briefs: [], creatives: [], performance: recs };
  const bundle = retrieveEvidenceForRequest(req, store);
  return normalizeEvidence(bundle, config).normalizedPerformance;
}

describe('MarketMind v2.0 Upgrade: Spend-Response Modeling & Marginal Optimization', () => {
  it('fits nonlinear Hill/Log curve via LOOCV on diminishing-returns data and refuses to overfit constant spend', () => {
    const req = makeReq();
    const hillTrue = (x: number) => (60 * x) / (35 + x);
    const spends = [10, 25, 45, 75, 110, 150];
    const curvedRecs = spends.map((sp, i) =>
      makePerf({
        recordId: `crv_${i}`,
        adId: 'ad_curved',
        reportingStart: `2026-07-${String(10 + i * 4).padStart(2, '0')}`,
        reportingEnd: `2026-07-${String(13 + i * 4).padStart(2, '0')}`,
        spendOriginal: sp,
        confirmedOutcomes: Math.round(hillTrue(sp)),
      }),
    );

    const normCurved = toNormalized(curvedRecs, req);
    const model = fitSpendResponseModel(normCurved, req.successEvent, config, null);
    assert.ok(model.modelType === 'hill' || model.modelType === 'logarithmic');
    assert.equal(model.diminishingReturnsDetected, true);
    assert.ok((model.r2InSample ?? 0) > 0.95);
    assert.ok(predictOutcomesAtSpend(model, 50) > predictOutcomesAtSpend(model, 25));

    // Constant spend -> low CV -> must refuse nonlinear fit
    const flatRecs = [0, 1, 2, 3, 4].map((i) =>
      makePerf({
        recordId: `flat_${i}`,
        adId: 'ad_flat',
        reportingStart: `2026-07-${String(10 + i * 4).padStart(2, '0')}`,
        reportingEnd: `2026-07-${String(13 + i * 4).padStart(2, '0')}`,
        spendOriginal: 50,
        confirmedOutcomes: 24,
      }),
    );
    const flatModel = fitSpendResponseModel(toNormalized(flatRecs, req), req.successEvent, config, 0.48);
    assert.equal(flatModel.modelType, 'linear_bounded');
    assert.equal(flatModel.status, 'insufficient_spend_variation_for_curve');
    assert.equal(flatModel.diminishingReturnsDetected, false);
  });

  it('marginal concave optimizer splits budget across two Hill curves and outperforms single-best concentration', () => {
    const req = makeReq({ budget_usd: '160' });
    const hillA = (x: number) => (52 * x) / (30 + x);
    const hillB = (x: number) => (90 * x) / (95 + x);
    const spends = [15, 30, 50, 80, 110];
    const perf: PerformanceRecord[] = [
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `a_${i}`,
          adId: 'ad_a',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          spendOriginal: sp,
          confirmedOutcomes: Math.round(hillA(sp)),
        }),
      ),
      ...spends.map((sp, i) =>
        makePerf({
          recordId: `b_${i}`,
          adId: 'ad_b',
          reportingStart: `2026-07-${String(10 + i * 5).padStart(2, '0')}`,
          reportingEnd: `2026-07-${String(14 + i * 5).padStart(2, '0')}`,
          spendOriginal: sp,
          confirmedOutcomes: Math.round(hillB(sp)),
        }),
      ),
    ];

    const dec = runDecisionEngine(req, { sourceName: 'hill_split', briefs: [], creatives: [], performance: perf });
    assert.equal(dec.allocations.length, 2, 'Expected budget split across both diminishing-returns options');
    assert.equal(dec.independentAudit?.auditVerdict, 'approved');
    assert.equal(dec.independentAudit?.passedCheckCount, 12);

    const cf = dec.counterfactualAnalysis!;
    assert.equal(cf.scenarios.length, 6);
    const recSc = cf.scenarios.find((s) => s.strategyId === 'recommended')!;
    const singleSc = cf.scenarios.find((s) => s.strategyId === 'alternative_single_best')!;
    assert.ok(recSc.estimatedOutcomes > singleSc.estimatedOutcomes);
    assert.match(cf.causalClaimWarning, /NOT proven causal counterfactuals/);
  });
});

describe('MarketMind v2.0 Upgrade: Creative Fatigue, 12-Dim Comparability & 5-State Constraints', () => {
  it('separates confirmed_fatigue from early_warning_confounded (spend jump) and insufficient_history', () => {
    const req = makeReq();
    const baseDates = [
      ['2026-07-18', '2026-07-22'],
      ['2026-07-23', '2026-07-27'],
      ['2026-07-28', '2026-08-01'],
      ['2026-08-02', '2026-08-06'],
      ['2026-08-07', '2026-08-11'],
    ];

    // Confirmed fatigue: constant spend $40, steady CTR/CVR drop & CPA/frequency rise
    const cleanFatigue = [
      { clicks: 400, outcomes: 32, freq: 1.5 },
      { clicks: 310, outcomes: 24, freq: 2.3 },
      { clicks: 225, outcomes: 17, freq: 3.2 },
      { clicks: 150, outcomes: 11, freq: 4.3 },
      { clicks: 90, outcomes: 6, freq: 5.5 },
    ].map((pt, i) =>
      makePerf({
        recordId: `cf_${i}`,
        adId: 'ad_fat',
        reportingStart: baseDates[i][0],
        reportingEnd: baseDates[i][1],
        spendOriginal: 40,
        impressions: 10000,
        clicks: pt.clicks,
        frequency: pt.freq,
        confirmedOutcomes: pt.outcomes,
      }),
    );

    const reportClean = detectCreativeFatigue(toNormalized(cleanFatigue, req), req.asOf, config);
    assert.equal(reportClean.status, 'confirmed_fatigue');
    assert.ok(reportClean.deterioratingSignals.length >= 2);
    assert.equal(reportClean.confoundersDetected.length, 0);

    // Confounded: huge spend jump between periods 1 and 2
    const confoundedFatigue = cleanFatigue.map((r, i) => ({
      ...r,
      recordId: `conf_${i}`,
      spendOriginal: i >= 2 ? 120 : 40,
    }));
    const reportConfounded = detectCreativeFatigue(toNormalized(confoundedFatigue, req), req.asOf, config);
    assert.equal(reportConfounded.status, 'early_warning_confounded');
    assert.ok(reportConfounded.confoundersDetected.length >= 1);

    // Only 2 periods -> insufficient_history (never flag from 1-2 periods)
    const shortHistory = detectCreativeFatigue(toNormalized(cleanFatigue.slice(0, 2), req), req.asOf, config);
    assert.equal(shortHistory.status, 'insufficient_history');
  });

  it('evaluates all 5 secondary constraint feasibility states and simultaneous additional constraints', () => {
    const req = makeReq({ secondary_limit_pct: '5.0', secondary_operator: '<=' });

    const cClear = evaluateSecondaryConstraint({
      optionId: 'opt_clear',
      request: req,
      secondaryNumerator: 2,
      secondaryDenominator: 250,
      config,
    });
    assert.equal(cClear.feasibilityClass, 'clearly_feasible');

    const cLikely = evaluateSecondaryConstraint({
      optionId: 'opt_likely',
      request: req,
      secondaryNumerator: 1,
      secondaryDenominator: 50, // 2% point, P(<=5%) ~ 0.80
      config,
    });
    assert.equal(cLikely.feasibilityClass, 'likely_feasible_uncertain');

    const cAtRisk = evaluateSecondaryConstraint({
      optionId: 'opt_at_risk',
      request: req,
      secondaryNumerator: 2,
      secondaryDenominator: 60, // 3.33% point, Beta(3, 59) P(<=5%) ~ 0.58 -> at_risk
      config,
    });
    assert.equal(cAtRisk.feasibilityClass, 'at_risk');

    const cInfeasible = evaluateSecondaryConstraint({
      optionId: 'opt_inf',
      request: req,
      secondaryNumerator: 12,
      secondaryDenominator: 100, // 12% > 5%
      config,
    });
    assert.equal(cInfeasible.feasibilityClass, 'infeasible');

    const cUnvalidated = evaluateSecondaryConstraint({
      optionId: 'opt_unval',
      request: req,
      secondaryNumerator: 1,
      secondaryDenominator: null,
      config,
    });
    assert.equal(cUnvalidated.feasibilityClass, 'cannot_be_validated');

    // Simultaneous additional max-CPO constraint violation
    const cMulti = evaluateSecondaryConstraint({
      optionId: 'opt_multi',
      request: req,
      secondaryNumerator: 1,
      secondaryDenominator: 300,
      config,
      observedPrimaryCpoUsd: 12.5,
      additionalConstraints: [{ metric: 'cost_per_outcome', operator: '<=', thresholdValue: 8.0, unit: 'usd' }],
    });
    assert.equal(cMulti.feasibilityClass, 'infeasible');
    assert.equal(cMulti.additionalChecks?.[0].feasibilityClass, 'infeasible');
  });

  it('12-dimension comparability detects creative version mid-period change, freshness gap, and tracking quality mismatches', () => {
    const req = makeReq();
    const recA = toNormalized(
      [
        makePerf({ recordId: 'cA1', adId: 'ad_a', creativeVersion: 'v1', reportingEnd: '2026-08-14' }),
        makePerf({ recordId: 'cA2', adId: 'ad_a', creativeVersion: 'v2', reportingStart: '2026-08-08', reportingEnd: '2026-08-14' }),
      ],
      req,
    );
    const recB = toNormalized(
      [
        makePerf({
          recordId: 'cB',
          adId: 'ad_b',
          creativeVersion: 'v1',
          reportingStart: '2026-07-20',
          reportingEnd: '2026-07-25',
          secondaryDenominator: null,
        }),
      ],
      req,
    );
    const comp = assessPairwiseComparability(
      { optionId: 'ad_a__US', records: recA },
      { optionId: 'ad_b__US', records: recB },
    );
    assert.ok(comp.mismatchedDimensions.includes('tracking_quality'));
    assert.ok(comp.mismatchedDimensions.includes('creative_version_mid_period_change'));
    assert.ok(comp.mismatchedDimensions.includes('data_freshness'));
    assert.equal(comp.grade, 'D');
  });
});

describe('MarketMind v2.0 Upgrade: Power/VoI Experiments, 12-Point Auditor & Decision Memory', () => {
  it('computes honest statistical power & EVSI and refuses to claim sufficient power on tiny test budgets', () => {
    const req = makeReq({
      budget_usd: '40',
      question: 'Should we run a two-arm A/B test requiring $15 per arm with $5 setup fee in US?',
    });
    const perf = [
      makePerf({
        recordId: 'pw_1',
        adId: 'ad_small',
        spendOriginal: 10,
        confirmedOutcomes: 3, // sub-gate -> weak_evidence -> recommends test
        secondaryNumerator: 0,
        secondaryDenominator: 25,
      }),
    ];
    const dec = runDecisionEngine(req, { sourceName: 'power_test', briefs: [], creatives: [], performance: perf });
    assert.ok(dec.experimentRecommendation.powerAnalysis);
    assert.equal(dec.experimentRecommendation.powerAnalysis?.sufficientlyPowered, false);
    assert.ok((dec.experimentRecommendation.powerAnalysis?.requiredSamplePerArm ?? 0) > 100);
  });

  it('12-point independent auditor rejects tampered allocations, foreign leakage, and forbidden causal wording', () => {
    const req = makeReq({ budget_usd: '100' });
    const perf = [
      makePerf({
        recordId: 'au_1',
        adId: 'ad_clean',
        spendOriginal: 100,
        confirmedOutcomes: 45,
        secondaryNumerator: 2,
        secondaryDenominator: 200,
      }),
    ];
    const store: EvidenceStore = { sourceName: 'audit_test', briefs: [], creatives: [], performance: perf };
    const clean = runDecisionEngine(req, store);
    assert.equal(clean.independentAudit?.auditVerdict, 'approved');
    assert.equal(clean.independentAudit?.passedCheckCount, 12);

    const norm = toNormalized(perf, req);

    // Tamper 1: forbidden causal language without RCT
    const badWording = {
      ...clean,
      explanation: { ...clean.explanation, summary: 'This change is guaranteed to increase conversions by 25%.' },
    };
    const res1 = auditDecisionIndependently({ request: req, decisionDraft: badWording, normalizedRecords: norm, config });
    assert.equal(res1.auditVerdict, 'rejected_safe_abstain');
    assert.ok(res1.checks.find((c) => c.checkNumber === 11 && !c.passed));

    // Tamper 2: foreign record leaked into normalizedRecords
    const foreignRec: NormalizedPerformanceRecord = { ...norm[0], campaignId: 'cmp_FOREIGN' };
    const res2 = auditDecisionIndependently({
      request: req,
      decisionDraft: clean,
      normalizedRecords: [...norm, foreignRec],
      config,
    });
    assert.equal(res2.auditVerdict, 'rejected_safe_abstain');
    assert.ok(res2.checks.find((c) => c.checkNumber === 2 && !c.passed));
  });

  it('DecisionMemoryStore enforces chronological anti-leakage and separates observational vs causal outcomes', () => {
    const req1 = makeReq({ case_id: 'mem_1', campaign_id: 'cmp_mem', as_of: '2026-08-01', decision_deadline: '2026-08-10' });
    const req2 = makeReq({ case_id: 'mem_2', campaign_id: 'cmp_mem', as_of: '2026-08-20', decision_deadline: '2026-08-28' });
    const mem = new DecisionMemoryStore();

    const d1 = runDecisionEngine(req1);
    const d2 = runDecisionEngine(req2);
    mem.recordDecision(d1);
    mem.recordDecision(d2);

    const updatedObs = mem.recordPostDecisionOutcome('mem_1', {
      recordedAt: '2026-08-12T00:00:00Z',
      settledAt: '2026-08-12',
      accepted: true,
      implementedBudgetUsd: 80,
      observedOutcomes: 36,
      observedSecondaryRatePct: 1.5,
      randomizedHoldoutVerified: false,
    });
    assert.equal(updatedObs.evaluationStatus, 'evaluated_observational');

    // Querying as of 2026-08-05 must NOT leak mem_1 outcome settled on 2026-08-12 or mem_2 dated 2026-08-20
    assert.equal(mem.queryPriorSettledDecisions('cmp_mem', '2026-08-05').length, 0);
    // Querying as of 2026-08-15 includes mem_1 (settled 2026-08-12) but NOT mem_2 (as_of 2026-08-20)
    const prior = mem.queryPriorSettledDecisions('cmp_mem', '2026-08-15');
    assert.equal(prior.length, 1);
    assert.equal(prior[0].caseId, 'mem_1');

    const updatedCausal = mem.recordPostDecisionOutcome('mem_2', {
      recordedAt: '2026-08-30T00:00:00Z',
      settledAt: '2026-08-30',
      accepted: true,
      implementedBudgetUsd: 100,
      observedOutcomes: 55,
      observedSecondaryRatePct: 1.1,
      randomizedHoldoutVerified: true,
    });
    assert.equal(updatedCausal.evaluationStatus, 'evaluated_causal');
  });
});

describe('MarketMind v2.0 Upgrade: Controlled 8-Variant Ablation Experiment', () => {
  it('demonstrates measurable regret, constraint violation, and abstention improvements from V1 to V8', () => {
    const report = runControlledAblationStudy();
    assert.equal(report.variants.length, 8);
    assert.equal(report.tamperedDraftAuditorCatchRate, 1);

    const v1 = report.variants[0];
    const v8 = report.variants[7];

    assert.equal(v1.variantId, 'V1_naive_baseline');
    assert.equal(v8.variantId, 'V8_full_validated');

    // V8 must achieve zero hard constraint violations, zero unsupported allocations, 100% correct abstention, 0% false abstention
    assert.equal(v8.hardConstraintViolationRate, 0);
    assert.equal(v8.unsupportedAllocationRate, 0);
    assert.equal(v8.correctAbstentionRate, 100);
    assert.equal(v8.falseAbstentionRate, 0);
    assert.equal(v8.retrievalIsolationRate, 100);

    // V8 must measurably outperform V1 across regret, violations, and composite reliability
    assert.ok(v8.meanRegretPct < v1.meanRegretPct, `Expected V8 regret (${v8.meanRegretPct}%) < V1 (${v1.meanRegretPct}%)`);
    assert.ok(v8.hardConstraintViolationRate < v1.hardConstraintViolationRate);
    assert.ok(v8.compositeReliabilityScore > v1.compositeReliabilityScore);
  });
});
