import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EvidenceStore,
  MarketingRequest,
  PerformanceRecord,
} from '../modules/domain/types';
import { runDecisionEngine } from '../modules/decision/engine';

function req(overrides: Partial<MarketingRequest> = {}): MarketingRequest {
  return {
    caseId: 'adv_case',
    clientId: 'AdversarialClient',
    campaignId: 'campaign_adv',
    question: 'Adversarial validation case.',
    asOf: '2026-08-15',
    decisionDeadline: '2026-08-18',
    budgetUsd: 150,
    objective: 'cost_per_outcome',
    successEvent: 'confirmed_order',
    outcomeValueUsd: null,
    incentiveCostUsd: null,
    secondaryMetric: 'return_rate',
    secondaryOperator: '<=',
    secondaryLimitPct: 10,
    inlineFacts: {
      mentionedAdIds: [],
      mentionedDeliveryIds: [],
      datedSharedCaps: [],
      signedContributions: [],
      fixedBookingOptions: [],
      fullBudgetAlternatives: false,
      completeBlockOnly: false,
      requiresZeroSecondaryMisroutes: false,
      requiresSqliteScopeCheck: false,
      requestFamily: 'adversarial',
    },
    ...overrides,
  };
}

function perf(overrides: Partial<PerformanceRecord> = {}): PerformanceRecord {
  return {
    recordId: 'r1',
    sourceDataset: 'synthetic_adversarial',
    clientId: 'AdversarialClient',
    campaignId: 'campaign_adv',
    adId: 'ad_a',
    creativeId: 'cr_a',
    creativeVersion: 'v1',
    market: 'NYC',
    audience: 'core',
    objective: 'cost_per_outcome',
    successEvent: 'confirmed_order',
    attributionMethod: 'last_click',
    attributionWindowDays: 7,
    reportingStart: '2026-08-01',
    reportingEnd: '2026-08-14',
    settledAt: '2026-08-14',
    status: 'settled',
    currency: 'USD',
    spendOriginal: 100,
    confirmedOutcomes: 20,
    secondaryMetricName: 'return_rate',
    secondaryNumerator: 2,
    secondaryDenominator: 100,
    ...overrides,
  };
}

function store(performance: PerformanceRecord[], extra: Partial<EvidenceStore> = {}): EvidenceStore {
  return {
    sourceName: 'adversarial_suite',
    briefs: [
      {
        recordId: 'brief_1',
        clientId: 'AdversarialClient',
        campaignId: 'campaign_adv',
        objective: 'cost_per_outcome',
        successEvent: 'confirmed_order',
        approvedMarkets: ['NYC', 'LA'],
        publishedAt: '2026-08-01',
        effectiveDate: '2026-08-01',
      },
    ],
    creatives: [
      {
        recordId: 'c_a',
        creativeId: 'cr_a',
        campaignId: 'campaign_adv',
        clientId: 'AdversarialClient',
        version: 'v1',
        format: 'video',
        cueTags: ['approved_cue'],
        placementApproved: true,
        effectiveDate: '2026-08-01',
      },
      {
        recordId: 'c_b',
        creativeId: 'cr_b',
        campaignId: 'campaign_adv',
        clientId: 'AdversarialClient',
        version: 'v1',
        format: 'video',
        cueTags: ['approved_cue'],
        placementApproved: true,
        effectiveDate: '2026-08-01',
      },
    ],
    performance,
    ...extra,
  };
}

test('Scenario 1: High conversion rate but tiny sample size is rejected by small-sample & risk gates', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf({ spendOriginal: 5, confirmedOutcomes: 2, secondaryNumerator: 0, secondaryDenominator: 2 })]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.abstention.abstained, true);
  assert.equal(decision.abstention.evidenceState, 'weak_evidence');
});

test('Scenario 2: High volume but poor primary objective loses to efficient option', () => {
  const decision = runDecisionEngine(
    req({ budgetUsd: 100 }),
    store([
      // High volume (200 outcomes on $2000 -> $10/outcome)
      perf({ recordId: 'r_vol', adId: 'ad_vol', creativeId: 'cr_a', spendOriginal: 2000, confirmedOutcomes: 200, secondaryNumerator: 40, secondaryDenominator: 1000 }),
      // Efficient (40 outcomes on $100 -> $2.50/outcome)
      perf({ recordId: 'r_eff', adId: 'ad_eff', creativeId: 'cr_b', spendOriginal: 100, confirmedOutcomes: 40, secondaryNumerator: 3, secondaryDenominator: 150 }),
    ]),
  );
  assert.equal(decision.allocations[0].adId, 'ad_eff');
});

test('Scenario 3: Excellent primary result but secondary constraint violation receives $0', () => {
  const decision = runDecisionEngine(
    req({ secondaryLimitPct: 8 }),
    store([
      perf({ recordId: 'r_bad', adId: 'ad_bad', spendOriginal: 100, confirmedOutcomes: 80, secondaryNumerator: 15, secondaryDenominator: 100 }),
    ]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.abstention.evidenceState, 'evidence_against');
  assert.equal(decision.optionEvaluations[0].constraintCheck.verdict, 'violated');
});

test('Scenario 4: Two creatives with incompatible reporting windows flagged in comparability', () => {
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'r1', adId: 'ad_a', reportingStart: '2026-07-20', reportingEnd: '2026-07-25', settledAt: '2026-07-26' }),
      perf({ recordId: 'r2', adId: 'ad_b', creativeId: 'cr_b', reportingStart: '2026-08-05', reportingEnd: '2026-08-14', settledAt: '2026-08-14' }),
    ]),
  );
  assert.equal(decision.comparabilityAssessments.length, 1);
  assert.ok(decision.comparabilityAssessments[0].mismatchedDimensions.includes('reporting_period'));
  assert.ok(decision.comparabilityAssessments[0].grade === 'C' || decision.comparabilityAssessments[0].grade === 'D');
});

test('Scenario 5: Strong historical result but stale performance data is excluded', () => {
  const decision = runDecisionEngine(
    req({ asOf: '2026-08-15' }),
    store([
      perf({ reportingStart: '2026-05-01', reportingEnd: '2026-05-10', settledAt: '2026-05-12', confirmedOutcomes: 90 }),
    ]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.abstention.abstained, true);
  assert.ok(decision.optionEvaluations[0].temporalDiagnostics.staleRecordsExcluded === 1);
});

test('Scenario 6: Missing denominator marks secondary constraint unresolved and blocks spend', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf({ secondaryNumerator: 2, secondaryDenominator: null })]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.optionEvaluations[0].secondaryMetric.value, null);
  assert.equal(decision.optionEvaluations[0].constraintCheck.verdict, 'unresolved_insufficient_evidence');
});

test('Scenario 7: Duplicate performance records are deduplicated instead of double-counted', () => {
  const base = perf({ recordId: 'dup_1', spendOriginal: 100, confirmedOutcomes: 20 });
  const duplicate = perf({ recordId: 'dup_2', spendOriginal: 100, confirmedOutcomes: 20 });
  const decision = runDecisionEngine(req(), store([base, duplicate]));
  assert.equal(decision.optionEvaluations[0].totalSpendUsd, 100);
  assert.equal(decision.optionEvaluations[0].totalConfirmedOutcomes, 20);
});

test('Scenario 8: Conflicting client brief records trigger conflicting_evidence abstention', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf()], {
      briefs: [
        {
          recordId: 'b_1',
          clientId: 'AdversarialClient',
          campaignId: 'campaign_adv',
          objective: 'cost_per_outcome',
          successEvent: 'confirmed_order',
          approvedMarkets: ['NYC'],
          publishedAt: '2026-08-01',
          effectiveDate: '2026-08-01',
        },
        {
          recordId: 'b_2',
          clientId: 'AdversarialClient',
          campaignId: 'campaign_adv',
          objective: 'net_value',
          successEvent: 'confirmed_order',
          approvedMarkets: ['LA'],
          publishedAt: '2026-08-01',
          effectiveDate: '2026-08-01',
        },
      ],
    }),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.abstention.evidenceState, 'conflicting_evidence');
});

test('Scenario 9: Zero spend produces no undefined division and allocates $0', () => {
  const decision = runDecisionEngine(req(), store([perf({ spendOriginal: 0, confirmedOutcomes: 5 })]));
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.abstention.abstained, true);
});

test('Scenario 10: Zero conversions produces null CPO and allocates $0', () => {
  const decision = runDecisionEngine(req(), store([perf({ spendOriginal: 100, confirmedOutcomes: 0 })]));
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.optionEvaluations[0].primaryMetric.value, null);
});

test('Scenario 11: Budget larger than all eligible historical spend caps allocation conservatively and leaves unallocated budget', () => {
  // Historical spend = $40 -> conservative cap 1.5x = $60 out of $200 budget -> $140 unallocated
  const decision = runDecisionEngine(
    req({ budgetUsd: 200 }),
    store([perf({ spendOriginal: 40, confirmedOutcomes: 12, secondaryNumerator: 2, secondaryDenominator: 100 })]),
  );
  assert.equal(decision.action, 'partial_allocate');
  assert.equal(decision.totalAllocatedUsd, 60);
  assert.equal(decision.unallocatedUsd, 140);
  assert.equal(decision.independentValidation.budgetReconciled, true);
});

test('Scenario 12: No eligible creatives (placementApproved=false) blocks allocation', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf()], {
      creatives: [
        {
          recordId: 'c_a',
          creativeId: 'cr_a',
          campaignId: 'campaign_adv',
          clientId: 'AdversarialClient',
          version: 'v1',
          format: 'video',
          cueTags: [],
          placementApproved: false,
          effectiveDate: '2026-08-01',
        },
      ],
    }),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.ok(decision.optionEvaluations[0].ineligibilityReasons.some((r) => r.includes('not placement-approved')));
});

test('Scenario 13: All options have insufficient evidence -> abstains or recommends experiment with $0 rollout', () => {
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'r1', adId: 'ad_a', confirmedOutcomes: 2, secondaryNumerator: 0, secondaryDenominator: 3 }),
      perf({ recordId: 'r2', adId: 'ad_b', creativeId: 'cr_b', confirmedOutcomes: 1, secondaryNumerator: 0, secondaryDenominator: 2 }),
    ]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.unallocatedUsd, 150);
  assert.equal(decision.abstention.evidenceState, 'weak_evidence');
});

test('Scenario 14: Lower-bound >= secondary quality floor enforces minimum threshold properly', () => {
  const decision = runDecisionEngine(
    req({
      secondaryMetric: 'approved_poster_share_of_qr_entries',
      secondaryOperator: '>=',
      secondaryLimitPct: 85,
    }),
    store([
      // 70/100 = 70% < 85% -> MUST FAIL!
      perf({
        recordId: 'r_low',
        adId: 'ad_low',
        secondaryMetricName: 'approved_poster_share_of_qr_entries',
        secondaryNumerator: 70,
        secondaryDenominator: 100,
      }),
      // 96/100 = 96% >= 85% -> PASSES!
      perf({
        recordId: 'r_high',
        adId: 'ad_high',
        creativeId: 'cr_b',
        secondaryMetricName: 'approved_poster_share_of_qr_entries',
        secondaryNumerator: 96,
        secondaryDenominator: 100,
      }),
    ]),
  );
  assert.equal(decision.allocations.length, 1);
  assert.equal(decision.allocations[0].adId, 'ad_high');
});

test('Scenario 15: Unavailable/unapproved market data is blocked', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf({ market: 'UnapprovedCity' })]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.ok(decision.optionEvaluations[0].ineligibilityReasons.some((r) => r.includes('not in approved brief markets')));
});

test('Scenario 16: Extreme outlier is flagged while preserving raw and adjusted metrics', () => {
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'p1', reportingStart: '2026-08-01', reportingEnd: '2026-08-02', spendOriginal: 50, confirmedOutcomes: 5 }),
      perf({ recordId: 'p2', reportingStart: '2026-08-03', reportingEnd: '2026-08-04', spendOriginal: 50, confirmedOutcomes: 6 }),
      perf({ recordId: 'p3', reportingStart: '2026-08-05', reportingEnd: '2026-08-06', spendOriginal: 50, confirmedOutcomes: 5 }),
      perf({ recordId: 'p4', reportingStart: '2026-08-07', reportingEnd: '2026-08-08', spendOriginal: 50, confirmedOutcomes: 6 }),
      perf({ recordId: 'p5_outlier', reportingStart: '2026-08-09', reportingEnd: '2026-08-10', spendOriginal: 50, confirmedOutcomes: 80 }),
    ]),
  );
  const out = decision.optionEvaluations[0].outlierAnalysis;
  assert.ok(out.outlierRecordIds.includes('p5_outlier'));
  assert.ok(out.rawMetricValue !== null && out.adjustedMetricValue !== null);
  assert.ok(out.rawMetricValue > out.adjustedMetricValue);
});

test('Scenario 17: Different attribution windows receive Grade D non-comparable classification', () => {
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'r1', adId: 'ad_a', attributionWindowDays: 7 }),
      perf({ recordId: 'r2', adId: 'ad_b', creativeId: 'cr_b', attributionWindowDays: 28 }),
    ]),
  );
  assert.equal(decision.comparabilityAssessments[0].grade, 'D');
  assert.equal(decision.comparabilityAssessments[0].validForDirectRanking, false);
});

test("Scenario 18: Misleading aggregate performance (Simpson's paradox) detected by Mantel-Haenszel stratification", () => {
  // ad_a dominates in BOTH strata (high_intent: 0.40 vs 0.30; low_intent: 0.12 vs 0.08),
  // yet ad_b looks better in raw aggregate because ad_b spent mostly in high_intent!
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'a_hi', adId: 'ad_a', stratum: 'high_intent', spendOriginal: 10, confirmedOutcomes: 4 }),
      perf({ recordId: 'a_lo', adId: 'ad_a', stratum: 'low_intent', spendOriginal: 90, confirmedOutcomes: 11 }), // raw = 15/100 = 0.15
      perf({ recordId: 'b_hi', adId: 'ad_b', creativeId: 'cr_b', stratum: 'high_intent', spendOriginal: 90, confirmedOutcomes: 27 }),
      perf({ recordId: 'b_lo', adId: 'ad_b', creativeId: 'cr_b', stratum: 'low_intent', spendOriginal: 10, confirmedOutcomes: 1 }), // raw = 28/100 = 0.28
    ]),
  );
  const causal = decision.causalAssessments[0];
  assert.equal(causal.evidenceType, 'stratified_observational');
  assert.equal(causal.causalClaimPermitted, false);
  assert.ok(causal.limitations.some((l) => l.includes("Simpson's paradox")));
});

test('Scenario 19: Creative version changes during a reporting period flagged in comparability', () => {
  const decision = runDecisionEngine(
    req(),
    store([
      perf({ recordId: 'r1', adId: 'ad_a', creativeVersion: 'v1', reportingStart: '2026-08-01', reportingEnd: '2026-08-07' }),
      perf({ recordId: 'r2', adId: 'ad_a', creativeVersion: 'v2', reportingStart: '2026-08-08', reportingEnd: '2026-08-14' }),
      perf({ recordId: 'r3', adId: 'ad_b', creativeId: 'cr_b', creativeVersion: 'v1' }),
    ]),
  );
  assert.ok(decision.comparabilityAssessments[0].mismatchedDimensions.includes('creative_version_mid_period_change'));
});

test('Scenario 20: Missing success-event mapping blocks allocation cleanly', () => {
  const decision = runDecisionEngine(
    req({ successEvent: 'retained_eligible_order' }),
    store([perf({ successEvent: 'raw_link_click' })]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.ok(decision.optionEvaluations[0].ineligibilityReasons.some((r) => r.includes('No observations map to requested success_event')));
});

test('Scenario 21: Semantic distinction — 4.16% <= 6% passes observed hard check and is never misclassified as infeasible', () => {
  // 1 / 24 = 4.1667% <= 6% hard limit. On small sample n=24, Bayesian P(<=6%) < 0.90,
  // yet observedPointCheckPassed & hardConstraintFeasible MUST remain true (not 'infeasible').
  const decision = runDecisionEngine(
    req({ secondaryLimitPct: 6, secondaryOperator: '<=' }),
    store([
      perf({
        recordId: 'r_416',
        adId: 'ad_416',
        spendOriginal: 100,
        confirmedOutcomes: 24,
        secondaryNumerator: 1,
        secondaryDenominator: 24,
      }),
    ]),
  );
  const cc = decision.optionEvaluations[0].constraintCheck;
  assert.ok(cc.observedPointEstimatePct !== null && Math.abs(cc.observedPointEstimatePct - 4.1667) < 0.01);
  assert.equal(cc.observedPointCheckPassed, true);
  assert.equal(cc.hardConstraintFeasible, true);
  assert.notEqual(cc.feasibilityClass, 'infeasible');
  assert.notEqual(cc.riskConfidenceStatus, 'hard_violated');
  assert.ok(cc.posteriorComplianceProbability !== null && cc.posteriorComplianceProbability > 0 && cc.posteriorComplianceProbability < 1);
  assert.ok(cc.posteriorMeanPct !== null && cc.posteriorMeanPct > 0);
});

test('Scenario 22: Zero budget ($0) allocates $0 with exact reconciliation and zero errors', () => {
  const decision = runDecisionEngine(
    req({ budgetUsd: 0 }),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 25, secondaryNumerator: 1, secondaryDenominator: 150 })]),
  );
  assert.equal(decision.totalAllocatedUsd, 0);
  assert.equal(decision.unallocatedUsd, 0);
  assert.equal(decision.independentValidation.budgetReconciled, true);
  assert.equal(decision.independentAudit?.auditVerdict, 'approved');
});

test('Scenario 23: Sub-minimum ($0.50) and extremely large ($1,000,000) budgets obey min allocation and safe extrapolation caps', () => {
  const tiny = runDecisionEngine(
    req({ budgetUsd: 0.5 }),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 25, secondaryNumerator: 1, secondaryDenominator: 150 })]),
  );
  assert.equal(tiny.totalAllocatedUsd, 0);
  assert.equal(tiny.unallocatedUsd, 0.5);

  const huge = runDecisionEngine(
    req({ budgetUsd: 1_000_000 }),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 25, secondaryNumerator: 1, secondaryDenominator: 150 })]),
  );
  assert.ok(huge.totalAllocatedUsd <= 150.01, `Expected capped extrapolation <= $150, got ${huge.totalAllocatedUsd}`);
  assert.ok(huge.unallocatedUsd >= 999_849.99);
  assert.equal(huge.independentValidation.budgetReconciled, true);
  assert.equal(huge.independentAudit?.auditVerdict, 'approved');
});

test('Scenario 24: Strict inequality boundary (< 5% vs <= 5% at exact 5.00% observed rate)', () => {
  const strictFail = runDecisionEngine(
    req({ secondaryOperator: '<', secondaryLimitPct: 5 }),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 40, secondaryNumerator: 10, secondaryDenominator: 200 })]),
  );
  assert.equal(strictFail.optionEvaluations[0].constraintCheck.observedPointCheckPassed, false);
  assert.equal(strictFail.optionEvaluations[0].constraintCheck.hardConstraintFeasible, false);
  assert.equal(strictFail.optionEvaluations[0].constraintCheck.feasibilityClass, 'infeasible');
  assert.equal(strictFail.totalAllocatedUsd, 0);

  const inclusivePass = runDecisionEngine(
    req({ secondaryOperator: '<=', secondaryLimitPct: 5 }),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 40, secondaryNumerator: 10, secondaryDenominator: 200 })]),
  );
  assert.equal(inclusivePass.optionEvaluations[0].constraintCheck.observedPointCheckPassed, true);
  assert.equal(inclusivePass.optionEvaluations[0].constraintCheck.hardConstraintFeasible, true);
  assert.notEqual(inclusivePass.optionEvaluations[0].constraintCheck.feasibilityClass, 'infeasible');
});

test('Scenario 25: Missing client brief still evaluates settled evidence cleanly without crashing', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf({ spendOriginal: 100, confirmedOutcomes: 30, secondaryNumerator: 1, secondaryDenominator: 150 })], {
      briefs: [],
    }),
  );
  assert.equal(decision.independentValidation.passed, true);
  assert.equal(decision.independentAudit?.auditVerdict, 'approved');
});

test('Scenario 26: Zero impressions and zero clicks with valid spend/outcomes avoids NaN/Infinity', () => {
  const decision = runDecisionEngine(
    req(),
    store([perf({ impressions: 0, clicks: 0, spendOriginal: 100, confirmedOutcomes: 20, secondaryNumerator: 1, secondaryDenominator: 150 })]),
  );
  assert.equal(decision.independentAudit?.auditVerdict, 'approved');
  assert.ok(Number.isFinite(decision.totalAllocatedUsd));
});

test('Scenario 27: High point estimate with wide uncertainty loses to lower-uncertainty verified option', () => {
  const decision = runDecisionEngine(
    req({ budgetUsd: 100 }),
    store([
      // Lucky tiny sample: 3 outcomes on $4 ($1.33 CPO), n=4 secondary -> wide uncertainty, below min gate
      perf({ recordId: 'r_noisy', adId: 'ad_noisy', creativeId: 'cr_a', spendOriginal: 4, confirmedOutcomes: 3, secondaryNumerator: 0, secondaryDenominator: 4 }),
      // Verified solid performer: 35 outcomes on $100 ($2.86 CPO), n=250 secondary -> tight credible interval
      perf({ recordId: 'r_solid', adId: 'ad_solid', creativeId: 'cr_b', spendOriginal: 100, confirmedOutcomes: 35, secondaryNumerator: 4, secondaryDenominator: 250 }),
    ]),
  );
  assert.equal(decision.allocations.length, 1);
  assert.equal(decision.allocations[0].adId, 'ad_solid');
  assert.equal(decision.independentAudit?.auditVerdict, 'approved');
});

test('Scenario 28: Independent auditor catches tampered raw secondary violation even if constraintCheck was forged', async () => {
  const { auditDecisionIndependently } = await import('../modules/auditor/independentAuditor');
  const { retrieveEvidenceForRequest } = await import('../modules/retrieval/retriever');
  const { normalizeEvidence } = await import('../modules/evidence/normalizer');
  const { loadDefaultConfig } = await import('../modules/decision/engine');

  const cfg = loadDefaultConfig();
  const r = req({ secondaryOperator: '<=', secondaryLimitPct: 5 });
  const badStore = store([
    perf({ recordId: 'r_tamper', adId: 'ad_a', spendOriginal: 100, confirmedOutcomes: 30, secondaryNumerator: 25, secondaryDenominator: 100 }),
  ]);
  const cleanAbstain = runDecisionEngine(r, badStore);
  assert.equal(cleanAbstain.totalAllocatedUsd, 0);

  // Forge a decision claiming ad_a was compliant and allocated $100
  const forged = {
    ...cleanAbstain,
    action: 'allocate' as const,
    totalAllocatedUsd: 100,
    unallocatedUsd: 50,
    allocations: [
      {
        optionId: 'ad_a__NYC',
        adId: 'ad_a',
        creativeId: 'cr_a',
        market: 'NYC',
        allocatedUsd: 100,
        objectiveContribution: 30,
        estimatedOutcomes: 30,
        estimatedNetValueUsd: null,
        uncertaintyRange: { low: 20, high: 40, unit: 'outcomes' },
        constraintStatus: 'compliant' as const,
        evidenceReferences: ['r_tamper'],
        epistemicStatus: 'estimated' as const,
        rationale: 'Forged allocation',
      },
    ],
    optionEvaluations: cleanAbstain.optionEvaluations.map((ev) => ({
      ...ev,
      eligibleForAllocation: true,
      constraintCheck: {
        ...ev.constraintCheck,
        verdict: 'compliant' as const,
        feasibilityClass: 'clearly_feasible' as const,
        hardConstraintFeasible: true,
      },
    })),
  };

  const bundle = retrieveEvidenceForRequest(r, badStore);
  const norm = normalizeEvidence(bundle, cfg);
  const audit = auditDecisionIndependently({
    request: r,
    decisionDraft: forged,
    normalizedRecords: norm.normalizedPerformance,
    config: cfg,
  });
  assert.equal(audit.auditVerdict, 'rejected_safe_abstain');
  assert.ok(audit.rejectionReasons.some((x) => x.includes('independently recomputed secondary rate')));
});

