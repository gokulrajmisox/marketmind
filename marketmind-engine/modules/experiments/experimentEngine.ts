import {
  AbstentionDetail,
  EngineConfig,
  ExperimentPowerAnalysis,
  ExperimentRecommendation,
  MarketingRequest,
  OptionEvaluation,
} from '../domain/types';
import { normalCdf, normalInvCdf, roundTo } from '../statistics/mathUtils';

/**
 * SECTION 10: Active Experimentation, Statistical Power & Value-of-Information (EVSI/VoI) Engine.
 * Quantifies required sample size, achievable statistical power, minimum detectable effect (MDE),
 * duration vs. deadline, and Expected Value of Sample Information (EVSI) vs. experiment cost.
 * Never claims an experiment is sufficiently powered if budget, sample size, or deadline cannot support it.
 */
export function designActiveExperiment(params: {
  request: MarketingRequest;
  evaluations: OptionEvaluation[];
  unallocatedUsd: number;
  abstention: AbstentionDetail;
  config: EngineConfig;
}): ExperimentRecommendation {
  const { request, evaluations, unallocatedUsd, abstention, config } = params;
  const expCfg = config.experimentation ?? {
    targetPower: 0.8,
    alpha: 0.05,
    defaultMdeRelative: 0.25,
  };

  const daysAvailable = Math.max(
    0,
    Math.round(
      (Date.parse(`${request.decisionDeadline}T00:00:00Z`) -
        Date.parse(`${request.asOf}T00:00:00Z`)) /
        (1000 * 60 * 60 * 24),
    ),
  );

  // Hard constraint protection: never include options already known to violate hard secondary constraints
  const safeOptions = evaluations.filter(
    (e) =>
      e.constraintCheck.feasibilityClass === 'clearly_feasible' ||
      e.constraintCheck.feasibilityClass === 'likely_feasible_uncertain' ||
      e.constraintCheck.feasibilityClass === 'cannot_be_validated',
  );

  const reqTest = request.inlineFacts.testBudgetRequirement;

  // Compute baseline outcome rate & posterior uncertainty spread from safe options
  const ratesWithData = safeOptions.filter(
    (o) => o.outcomeRatePosterior.mean !== null && o.outcomeRatePosterior.mean > 0,
  );
  const baselineOutcomePerUsd =
    ratesWithData.length > 0
      ? ratesWithData.reduce((s, o) => s + (o.outcomeRatePosterior.mean ?? 0), 0) /
        ratesWithData.length
      : null;

  const avgDailySpendObserved =
    safeOptions.length > 0
      ? safeOptions.reduce((s, o) => {
          const days = Math.max(1, o.temporalDiagnostics.periodCount * 7);
          return s + o.totalSpendUsd / days;
        }, 0) / safeOptions.length
      : null;

  // Estimate unit dollar value of an outcome for EVSI/VoI calculation
  const unitOutcomeValueUsd =
    request.outcomeValueUsd ??
    (baselineOutcomePerUsd && baselineOutcomePerUsd > 0 ? 1 / baselineOutcomePerUsd : null);

  const computePowerAnalysis = (
    experimentBudgetUsd: number,
    arms: number,
    setupFeeUsd: number,
  ): ExperimentPowerAnalysis => {
    const zAlpha = normalInvCdf(1 - expCfg.alpha / 2);
    const zBeta = normalInvCdf(expCfg.targetPower);
    const relMde = expCfg.defaultMdeRelative;

    // Two-arm Poisson / count rate comparison:
    // Required expected outcomes per arm n_y = (z_alpha/2 + z_beta)^2 * (1 + (1 + mde)) / mde^2
    const requiredOutcomesPerArm = Math.ceil(
      ((zAlpha + zBeta) ** 2 * (2 + relMde)) / (relMde * relMde),
    );

    const mediaBudgetUsd = Math.max(0, experimentBudgetUsd - setupFeeUsd);
    const mediaPerArmUsd = arms > 0 ? mediaBudgetUsd / arms : 0;

    let achievableOutcomesPerArm: number | null = null;
    let achievedStatisticalPower: number | null = null;
    let achievableRelativeMdePct: number | null = null;
    let estimatedDurationDays: number | null = null;

    if (baselineOutcomePerUsd !== null && baselineOutcomePerUsd > 0 && mediaPerArmUsd > 0) {
      achievableOutcomesPerArm = roundTo(mediaPerArmUsd * baselineOutcomePerUsd, 2);
      // Power for detecting relative lift relMde with Poisson counts:
      // Z_stat = (relMde * lambda) / sqrt(lambda * (2 + relMde)) = relMde * sqrt(lambda / (2 + relMde))
      const ncp = relMde * Math.sqrt(Math.max(0, achievableOutcomesPerArm) / (2 + relMde));
      achievedStatisticalPower = roundTo(normalCdf(ncp - zAlpha), 4);

      // Invert for achievable relative MDE at target power:
      // Solve mde / sqrt(2 + mde) = (zAlpha + zBeta) / sqrt(lambda)
      if (achievableOutcomesPerArm > 0) {
        const c = (zAlpha + zBeta) / Math.sqrt(achievableOutcomesPerArm);
        // mde^2 - c^2 * mde - 2 * c^2 = 0
        const mdeAchievable = 0.5 * (c * c + Math.sqrt(c ** 4 + 8 * c * c));
        achievableRelativeMdePct = roundTo(mdeAchievable * 100, 1);
      }

      if (avgDailySpendObserved && avgDailySpendObserved > 0) {
        estimatedDurationDays = Math.max(1, Math.ceil(mediaBudgetUsd / avgDailySpendObserved));
      } else {
        estimatedDurationDays = Math.max(3, Math.ceil(requiredOutcomesPerArm / 10));
      }
    }

    // Expected Value of Sample Information (EVSI / VoI):
    // Value of resolving uncertainty between top competing options on the remaining rollout budget
    let evsiUsd: number | null = null;
    let netValueUsd: number | null = null;

    if (unitOutcomeValueUsd !== null && ratesWithData.length > 0) {
      const sorted = [...ratesWithData].sort(
        (a, b) => (b.outcomeRatePosterior.mean ?? 0) - (a.outcomeRatePosterior.mean ?? 0),
      );
      const topSd = sorted[0].outcomeRatePosterior.sd ?? 0;
      const secondSd = sorted[1]?.outcomeRatePosterior.sd ?? topSd;
      const combinedSd = Math.sqrt(topSd ** 2 + secondSd ** 2);
      const meanGap =
        sorted.length >= 2
          ? Math.abs((sorted[0].outcomeRatePosterior.mean ?? 0) - (sorted[1].outcomeRatePosterior.mean ?? 0))
          : 0;

      // Normal EVPI approximation: E[max(0, delta)] = sigma * phi(gap/sigma) - gap * (1 - Phi(gap/sigma))
      const evpiPerDollar =
        combinedSd > 1e-9
          ? (() => {
              const u = meanGap / combinedSd;
              const pdf = Math.exp(-0.5 * u * u) / Math.sqrt(2 * Math.PI);
              return Math.max(0, combinedSd * pdf - meanGap * (1 - normalCdf(u)));
            })()
          : 0;

      const rolloutBudgetAfterTest = Math.max(0, request.budgetUsd - experimentBudgetUsd);
      // Scale EVPI by achieved power to approximate EVSI (bounded in [0, 1])
      const infoEfficiency = achievedStatisticalPower ?? 0.25;
      evsiUsd = roundTo(evpiPerDollar * rolloutBudgetAfterTest * unitOutcomeValueUsd * infoEfficiency, 2);
      netValueUsd = roundTo(evsiUsd - experimentBudgetUsd, 2);
    }

    const withinDeadline = estimatedDurationDays === null || estimatedDurationDays <= Math.max(daysAvailable, 1);
    const sufficientlyPowered =
      achievedStatisticalPower !== null &&
      achievedStatisticalPower >= expCfg.targetPower - 1e-6 &&
      withinDeadline;

    return {
      targetPower: expCfg.targetPower,
      alpha: expCfg.alpha,
      requiredSamplePerArm: requiredOutcomesPerArm,
      achievableOutcomesPerArm,
      achievedStatisticalPower,
      achievableRelativeMdePct,
      estimatedDurationDays,
      deadlineDaysAvailable: daysAvailable,
      expectedValueOfInformationUsd: evsiUsd,
      expectedExperimentCostUsd: roundTo(experimentBudgetUsd, 2),
      netValueOfExperimentUsd: netValueUsd,
      sufficientlyPowered,
    };
  };

  // Case 1: Explicit test budget requirement in request prompt
  if (reqTest) {
    const requiredBudget = roundTo(reqTest.minMediaPerArmUsd * reqTest.arms + reqTest.setupFeeUsd, 2);
    const powerAnalysis = computePowerAnalysis(requiredBudget, reqTest.arms, reqTest.setupFeeUsd);
    const budgetAndTimeOk = unallocatedUsd >= requiredBudget - 1e-6 && daysAvailable >= 2;
    const feasible = budgetAndTimeOk && safeOptions.length > 0;

    return {
      recommended: feasible,
      experimentType: feasible ? 'controlled_ab_test' : 'none',
      whatToTest: request.inlineFacts.draftCreativeQuestion
        ? `Single-variable randomized A/B test addressing: "${request.inlineFacts.draftCreativeQuestion}"`
        : `Two-arm randomized A/B test in ${reqTest.testMarket ?? 'approved market'} keeping audience, placement, offer, destination, and CTA fixed.`,
      whyItMatters: powerAnalysis.sufficientlyPowered
        ? 'Isolates causal lift on the primary outcome with adequate statistical power within budget and deadline.'
        : 'Isolates single-variable causal lift, though achievable statistical power is below 80% target under the stated test budget and must be interpreted as directional unless expanded.',
      alternatives:
        safeOptions.length >= 2
          ? safeOptions.slice(0, 2).map((o) => o.optionId)
          : ['rollout_control_creative', 'single_edit_treatment_variant'],
      successEvent: request.successEvent,
      constraintToMonitor: `${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
      requiredBudgetUsd: requiredBudget,
      feasibleWithinBudgetAndDeadline: feasible,
      evidenceThatWouldChangeDecision: `Settled randomized A/B readout with >= ${powerAnalysis.requiredSamplePerArm} outcomes/arm (or >= ${request.inlineFacts.minConfirmedOutcomesGate ?? 10} minimum gate) and verified ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`,
      constraintsPreserved: true,
      powerAnalysis,
    };
  }

  // Case 2: Weak evidence or creative fatigue refresh need on safe options
  const fatiguedOptions = safeOptions.filter((o) => o.creativeFatigue.status === 'confirmed_fatigue');

  if (abstention.evidenceState === 'weak_evidence' && safeOptions.length >= 1) {
    const suggestedBudget = roundTo(Math.min(request.budgetUsd, Math.max(20, request.budgetUsd * 0.4)), 2);
    const arms = safeOptions.length >= 2 ? 2 : 1;
    const powerAnalysis = computePowerAnalysis(suggestedBudget, arms, 0);
    const feasible = request.budgetUsd >= 20 && daysAvailable >= 2;

    return {
      recommended: true,
      experimentType: safeOptions.length >= 2 ? 'controlled_ab_test' : 'sequential_test',
      whatToTest: `Collect additional settled observations on ${safeOptions.map((o) => o.optionId).join(', ')} to resolve small-sample uncertainty and validate ${request.secondaryMetric}.`,
      whyItMatters: powerAnalysis.sufficientlyPowered
        ? `Current sample size is too small to establish reliable performance; a $${suggestedBudget} test achieves ${roundTo((powerAnalysis.achievedStatisticalPower ?? 0) * 100, 1)}% power.`
        : `Current sample size is below evidence gates. Note: a $${suggestedBudget} test achieves ${powerAnalysis.achievedStatisticalPower !== null ? `${roundTo(powerAnalysis.achievedStatisticalPower * 100, 1)}%` : 'unquantifiable'} power (< 80% target); sequential stopping or larger sample is required for definitive lift.`,
      alternatives: safeOptions.map((o) => o.optionId),
      successEvent: request.successEvent,
      constraintToMonitor: `${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
      requiredBudgetUsd: suggestedBudget,
      feasibleWithinBudgetAndDeadline: feasible,
      evidenceThatWouldChangeDecision: `Reaching >= ${request.inlineFacts.minConfirmedOutcomesGate ?? 10} confirmed outcomes with posterior compliance probability >= ${roundTo(config.constraints.riskComplianceMinProbability * 100, 0)}%.`,
      constraintsPreserved: true,
      powerAnalysis,
    };
  }

  // Case 3: Confirmed creative fatigue on an otherwise viable option -> recommend creative refresh test
  if (fatiguedOptions.length > 0 && unallocatedUsd >= 20) {
    const refreshBudget = roundTo(Math.min(unallocatedUsd, request.budgetUsd * 0.25), 2);
    const powerAnalysis = computePowerAnalysis(refreshBudget, 2, 0);
    return {
      recommended: true,
      experimentType: 'creative_test',
      whatToTest: `Controlled creative refresh A/B test comparing fatigued incumbent (${fatiguedOptions[0].optionId}) against a fresh creative variant.`,
      whyItMatters: `Multi-period creative fatigue confirmed (${fatiguedOptions[0].creativeFatigue.deterioratingSignals.join('; ')}).`,
      alternatives: [fatiguedOptions[0].optionId, 'fresh_creative_variant'],
      successEvent: request.successEvent,
      constraintToMonitor: `${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
      requiredBudgetUsd: refreshBudget,
      feasibleWithinBudgetAndDeadline: daysAvailable >= 3 && refreshBudget >= 20,
      evidenceThatWouldChangeDecision: `Fresh creative demonstrating higher marginal ${request.successEvent}/USD than fatigued incumbent while maintaining ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`,
      constraintsPreserved: true,
      powerAnalysis,
    };
  }

  // Case 4: Draft creative question pending approval
  if (request.inlineFacts.draftCreativeQuestion && evaluations.length > 0 && safeOptions.length > 0) {
    const draftBudget = roundTo(Math.min(unallocatedUsd, request.budgetUsd * 0.3), 2);
    const powerAnalysis = computePowerAnalysis(draftBudget, 2, 0);
    return {
      recommended: true,
      experimentType: 'creative_test',
      whatToTest: `Controlled A/B test after approval for question: "${request.inlineFacts.draftCreativeQuestion}"`,
      whyItMatters:
        'Draft creative test is awaiting approval and must not divert today’s rollout spend until randomized evidence settles.',
      alternatives: [safeOptions[0].optionId, 'proposed_single_edit_variant'],
      successEvent: request.successEvent,
      constraintToMonitor: `${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
      requiredBudgetUsd: draftBudget > 0 ? draftBudget : null,
      feasibleWithinBudgetAndDeadline: false,
      evidenceThatWouldChangeDecision:
        'Approved randomized creative test demonstrating statistically superior primary outcome efficiency within the secondary limit.',
      constraintsPreserved: true,
      powerAnalysis,
    };
  }

  return {
    recommended: false,
    experimentType: 'none',
    whatToTest: 'No experiment recommended prior to resolving missing baseline records or hard constraint breaches.',
    whyItMatters:
      'Experiments should only be launched when baseline eligibility, creative clearance, and constraint safety are established.',
    alternatives: [],
    successEvent: request.successEvent,
    constraintToMonitor: `${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%`,
    requiredBudgetUsd: null,
    feasibleWithinBudgetAndDeadline: false,
    evidenceThatWouldChangeDecision:
      'Supply missing settled campaign delivery records, creative approvals, and audited secondary denominators as of cutoff.',
    constraintsPreserved: true,
  };
}
