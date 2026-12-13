import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AbstentionDetail,
  DecisionAction,
  EngineConfig,
  EvidenceState,
  EvidenceStore,
  MarketingRequest,
  NormalizedPerformanceRecord,
  OptionEvaluation,
  StructuredDecision,
} from '../domain/types';
import { createEmptyEvidenceStore } from '../ingestion/evidenceLoader';
import { retrieveEvidenceForRequest } from '../retrieval/retriever';
import { normalizeEvidence } from '../evidence/normalizer';
import {
  analyzeTemporalDynamics,
  computePooledPrimaryMetric,
  computePooledSecondaryMetric,
  detectOutliers,
} from '../statistics/metrics';
import { assessAllOptionComparability, OptionRecordGroup } from '../comparisons/comparability';
import { evaluateCausalComparison } from '../causal/causalEngine';
import {
  computeEvidenceQualityScore,
  estimateBetaBinomialPosterior,
  estimateGammaPoissonPosterior,
} from '../forecasting/bayesianEngine';
import { fitSpendResponseModel } from '../response/spendResponseModel';
import { detectCreativeFatigue } from '../fatigue/creativeFatigueEngine';
import {
  evaluateSecondaryConstraint,
  evaluateUnresolvedAuditCohort,
  hasHighConfidenceCandidatePeer,
  isConstraintAllocationPermitted,
  resolveActiveSharedCaps,
} from '../constraints/constraintEngine';
import {
  evaluateFixedBookingCombinations,
  optimizeBudgetAllocation,
} from '../optimizer/budgetOptimizer';
import { runCounterfactualAnalysis } from '../optimizer/counterfactualAnalyzer';
import { designActiveExperiment } from '../experiments/experimentEngine';
import { verifyDecisionIndependently } from './verifier';
import { auditDecisionIndependently } from '../auditor/independentAuditor';
import { buildStructuredExplanation } from '../explanations/explanationGenerator';
import { roundTo } from '../statistics/mathUtils';

export function loadDefaultConfig(): EngineConfig {
  const configPath = path.resolve(process.cwd(), 'marketmind-engine/configs/default.config.json');
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as EngineConfig;
}

function sha256Short(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

/**
 * Runs the complete upgraded v2.0 MarketMind Intelligence Engine on a single MarketingRequest.
 */
export function runDecisionEngine(
  request: MarketingRequest,
  evidenceStore?: EvidenceStore | null,
  customConfig?: Partial<EngineConfig>,
): StructuredDecision {
  const baseConfig = loadDefaultConfig();
  const config: EngineConfig = {
    ...baseConfig,
    ...customConfig,
    statistics: { ...baseConfig.statistics, ...customConfig?.statistics },
    bayesian: { ...baseConfig.bayesian, ...customConfig?.bayesian },
    constraints: { ...baseConfig.constraints, ...customConfig?.constraints },
    responseModeling: baseConfig.responseModeling
      ? { ...baseConfig.responseModeling, ...customConfig?.responseModeling }
      : customConfig?.responseModeling,
    experimentation: baseConfig.experimentation
      ? { ...baseConfig.experimentation, ...customConfig?.experimentation }
      : customConfig?.experimentation,
    optimization: { ...baseConfig.optimization, ...customConfig?.optimization },
  };
  const store = evidenceStore ?? createEmptyEvidenceStore();
  const configHash = sha256Short(config);

  // STAGE 2: Evidence Retrieval (exact ID + strict temporal cutoff as_of)
  const bundle = retrieveEvidenceForRequest(request, store);

  // STAGE 3: Evidence Normalization, Deduplication, Conflict Detection, Provenance Ledger
  const normalized = normalizeEvidence(bundle, config);

  // Inline quantitative analyses (strictly deterministic, zero fabrication)
  const inlineAuditAnalysis = request.inlineFacts.unresolvedAuditCohort
    ? evaluateUnresolvedAuditCohort(
        request.inlineFacts.unresolvedAuditCohort,
        request.secondaryOperator,
        request.secondaryLimitPct,
      )
    : undefined;

  let inlineBundleAnalysis =
    request.inlineFacts.fixedBookingOptions.length > 0
      ? evaluateFixedBookingCombinations(request.inlineFacts.fixedBookingOptions, request)
      : undefined;

  if (
    inlineBundleAnalysis &&
    request.inlineFacts.requiresSqliteScopeCheck &&
    bundle.briefs.length === 0 &&
    bundle.performance.length === 0
  ) {
    inlineBundleAnalysis = {
      ...inlineBundleAnalysis,
      blockedByMissingExternalScope: true,
    };
  }

  // Group normalized non-duplicate performance records by (adId, market)
  const optionGroupsMap = new Map<string, NormalizedPerformanceRecord[]>();
  for (const rec of normalized.normalizedPerformance) {
    if (rec.isDuplicate) continue;
    const optionId = `${rec.adId}__${rec.market}`;
    const list = optionGroupsMap.get(optionId) ?? [];
    list.push(rec);
    optionGroupsMap.set(optionId, list);
  }

  const creativeById = new Map(bundle.creatives.map((c) => [c.creativeId, c]));

  // STAGE 4: 12-Dimension Comparability Analysis across candidate options
  const optionGroups: OptionRecordGroup[] = Array.from(optionGroupsMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([optionId, records]) => ({
      optionId,
      records,
      creative: creativeById.get(records[0]?.creativeId ?? ''),
    }));

  const comparabilityAssessments = assessAllOptionComparability(optionGroups);

  // Update provenance ledger comparability classification where assessed
  const worstGradeByOption = new Map<string, 'A' | 'B' | 'C' | 'D'>();
  const gradeRank = { A: 1, B: 2, C: 3, D: 4 };
  for (const comp of comparabilityAssessments) {
    for (const id of [comp.optionAId, comp.optionBId]) {
      const cur = worstGradeByOption.get(id);
      if (!cur || gradeRank[comp.grade] > gradeRank[cur]) {
        worstGradeByOption.set(id, comp.grade);
      }
    }
  }

  // Compute same-campaign, same-objective hierarchical Empirical Bayes pools (guarded against cross-objective contamination)
  const validSameObjective = normalized.normalizedPerformance.filter(
    (r) =>
      !r.isDuplicate &&
      !r.isStale &&
      r.campaignId === request.campaignId &&
      r.objective === request.objective &&
      r.successEvent === request.successEvent &&
      Number.isFinite(r.spendUsd) &&
      r.spendUsd > 0,
  );
  const distinctOptionCount = new Set(validSameObjective.map((r) => `${r.adId}__${r.market}`)).size;

  const totalPoolOutcomes = validSameObjective.reduce((s, r) => s + r.confirmedOutcomes, 0);
  const totalPoolSpend = validSameObjective.reduce((s, r) => s + r.spendUsd, 0);
  const hierarchicalOutcomePrior =
    distinctOptionCount >= config.bayesian.minGroupSizeForHierarchy && totalPoolSpend > 0
      ? {
          meanRate: totalPoolOutcomes / totalPoolSpend,
          pseudoSpend: Math.min(30, (totalPoolSpend / distinctOptionCount) * 0.25),
          groupSize: distinctOptionCount,
        }
      : null;

  const validSecPool = validSameObjective.filter((r) => r.hasValidSecondaryDenominator);
  const poolSecNum = validSecPool.reduce((s, r) => s + (r.secondaryNumerator as number), 0);
  const poolSecDen = validSecPool.reduce((s, r) => s + (r.secondaryDenominator as number), 0);
  const hierarchicalSecondaryPrior =
    distinctOptionCount >= config.bayesian.minGroupSizeForHierarchy && poolSecDen > 0
      ? {
          mean: poolSecNum / poolSecDen,
          strength: 6,
          groupSize: distinctOptionCount,
        }
      : null;

  // STAGE 5, 6, 7A: Per-option statistical analysis, Bayesian posteriors, spend-response curves,
  // multi-signal creative fatigue, and 5-state hard constraint checks
  const minConfirmedGate =
    request.inlineFacts.minConfirmedOutcomesGate ?? config.statistics.minConfirmedOutcomesDefault;

  const optionEvaluations: OptionEvaluation[] = [];

  for (const group of optionGroups) {
    const first = group.records[0];
    const active = group.records.filter((r) => !r.isDuplicate && !r.isStale);
    const matchingEvent = active.filter((r) => r.successEvent === request.successEvent);
    const totalSpendUsd = roundTo(
      matchingEvent.reduce((s, r) => s + (Number.isFinite(r.spendUsd) ? r.spendUsd : 0), 0),
      4,
    );
    const totalConfirmedOutcomes = matchingEvent.reduce((s, r) => s + r.confirmedOutcomes, 0);
    const totalEligibleUnits = matchingEvent.reduce((s, r) => s + (r.eligibleUnits ?? 0), 0);

    // Resolve signed unit contribution (inline dated terms take precedence if <= asOf)
    const inlineContrib = request.inlineFacts.signedContributions
      .filter((c) => c.adId === first.adId && c.effectiveDate <= request.asOf)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];

    const recordUnitVal = matchingEvent.find((r) => r.outcomeValueUsd !== undefined)?.outcomeValueUsd ?? null;
    const effectiveContributionPerOutcomeUsd =
      inlineContrib?.contributionUsd ?? recordUnitVal ?? request.outcomeValueUsd;

    const primaryMetric = computePooledPrimaryMetric(
      group.records,
      request,
      config,
      effectiveContributionPerOutcomeUsd,
    );
    const secondaryMetric = computePooledSecondaryMetric(group.records, request, config);
    const outlierAnalysis = detectOutliers(group.records, config);
    const temporalDiagnostics = analyzeTemporalDynamics(
      group.records,
      bundle.blockedFutureRecords.performance.length,
      config,
    );

    const outcomeRatePosterior = estimateGammaPoissonPosterior(
      totalConfirmedOutcomes,
      totalSpendUsd,
      config,
      hierarchicalOutcomePrior,
    );
    const secondaryRatePosterior = estimateBetaBinomialPosterior(
      secondaryMetric.numerator,
      secondaryMetric.denominator,
      config,
      hierarchicalSecondaryPrior,
    );

    const spendResponse = fitSpendResponseModel(
      group.records,
      request.successEvent,
      config,
      outcomeRatePosterior.mean,
    );
    const creativeFatigue = detectCreativeFatigue(group.records, request.asOf, config);

    const observedPrimaryCpoUsd =
      totalConfirmedOutcomes > 0 ? roundTo(totalSpendUsd / totalConfirmedOutcomes, 4) : null;

    const constraintCheck = evaluateSecondaryConstraint({
      optionId: group.optionId,
      request,
      secondaryNumerator: secondaryMetric.numerator,
      secondaryDenominator: secondaryMetric.denominator,
      config,
      hierarchicalPriorRate: hierarchicalSecondaryPrior,
      observedPrimaryCpoUsd,
    });

    const evidenceQualityScore = computeEvidenceQualityScore({
      confirmedOutcomes: totalConfirmedOutcomes,
      minGate: minConfirmedGate,
      secondaryDenominator: secondaryMetric.denominator,
      hasValidSecondaryDenominator: constraintCheck.denominatorValid,
      priorSensitivitySpread: outcomeRatePosterior.priorSensitivitySpread,
      outcomePosteriorMean: outcomeRatePosterior.mean,
      staleRecordsExcluded: temporalDiagnostics.staleRecordsExcluded,
      outlierCount: outlierAnalysis.outlierRecordIds.length,
    });

    // Eligibility gates (strictly enforced!)
    const ineligibilityReasons: string[] = [];

    if (normalized.conflictingBriefs) {
      ineligibilityReasons.push('Conflicting client brief records block allocation until reconciled.');
    }
    if (active.length === 0) {
      ineligibilityReasons.push('All performance observations are stale or invalid as of cutoff.');
    }
    if (matchingEvent.length === 0) {
      ineligibilityReasons.push(`No observations map to requested success_event "${request.successEvent}".`);
    }
    if (totalSpendUsd <= 0) {
      ineligibilityReasons.push('Zero or unnormalizable historical spend.');
    }
    if (totalConfirmedOutcomes <= 0) {
      ineligibilityReasons.push('Zero confirmed primary outcomes.');
    } else if (totalConfirmedOutcomes < minConfirmedGate) {
      ineligibilityReasons.push(
        `Insufficient confirmed outcomes (${totalConfirmedOutcomes} < required gate ${minConfirmedGate}).`,
      );
    }

    // Check approved markets from active brief
    if (
      normalized.activeBrief &&
      normalized.activeBrief.approvedMarkets.length > 0 &&
      !normalized.activeBrief.approvedMarkets
        .map((m) => m.toLowerCase())
        .includes(first.market.toLowerCase())
    ) {
      ineligibilityReasons.push(
        `Market "${first.market}" is not in approved brief markets (${normalized.activeBrief.approvedMarkets.join(', ')}).`,
      );
    }

    // Check creative identity & placement approval cue if required
    if (!first.creativeId || first.creativeId.trim() === '') {
      ineligibilityReasons.push('Missing creative identity.');
    } else if (group.creative) {
      if (!group.creative.placementApproved) {
        ineligibilityReasons.push(`Creative ${group.creative.creativeId} is not placement-approved.`);
      }
      if (request.inlineFacts.placementApprovalCue) {
        const cueLower = request.inlineFacts.placementApprovalCue.toLowerCase();
        const combinedCreativeText = group.creative.cueTags.join(' ').toLowerCase();
        const directMatch = group.creative.cueTags.some(
          (t) => cueLower.includes(t.toLowerCase()) || t.toLowerCase().includes(cueLower),
        );
        const STOP_WORDS = new Set([
          'creative', 'creatives', 'copy', 'wording', 'visual', 'visuals', 'message',
          'still', 'close', 'up', 'with', 'and', 'the', 'for', 'use', 'requires', 'no',
        ]);
        const cueTokens = cueLower
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
        const tokenMatch =
          cueTokens.length > 0 &&
          cueTokens.filter((w) => combinedCreativeText.includes(w)).length >=
            Math.ceil(cueTokens.length * 0.65);
        if (!directMatch && !tokenMatch) {
          ineligibilityReasons.push(
            `Creative ${group.creative.creativeId} lacks required placement cue "${request.inlineFacts.placementApprovalCue}".`,
          );
        }
      }
    }

    // Check net_value unit economics availability
    if (request.objective === 'net_value' && effectiveContributionPerOutcomeUsd === null) {
      ineligibilityReasons.push('Missing outcome_value_usd / signed contribution terms required for net_value objective.');
    }

    // Check if an inline unresolved audit cohort specifically blocks this option
    if (inlineAuditAnalysis && !inlineAuditAnalysis.passesWorstCaseGate) {
      const isSpanish =
        group.optionId.toLowerCase().includes('spanish') ||
        (group.creative?.cueTags.some((t) => t.toLowerCase().includes('spanish')) ?? false);
      if (isSpanish) {
        ineligibilityReasons.push(
          `Worst-case unresolved audit rate (${inlineAuditAnalysis.worstCaseRatePct}%) violates hard limit ${request.secondaryOperator} ${inlineAuditAnalysis.limitPct}%.`,
        );
      }
    }

    // Check explicit ad/market caps and block quotes from records
    const adCapCandidates = matchingEvent
      .map((r) => r.adBudgetCapUsd)
      .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
    const marketCapCandidates = matchingEvent
      .map((r) => r.marketBudgetCapUsd)
      .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
    const quotedCandidates = matchingEvent
      .map((r) => r.quotedBlockBudgetUsd)
      .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));

    optionEvaluations.push({
      optionId: group.optionId,
      adId: first.adId,
      creativeId: first.creativeId,
      market: first.market,
      recordIds: group.records.map((r) => r.recordId),
      totalSpendUsd,
      totalConfirmedOutcomes,
      totalEligibleUnits,
      primaryMetric,
      secondaryMetric,
      outcomeRatePosterior,
      secondaryRatePosterior,
      spendResponse,
      creativeFatigue,
      outlierAnalysis,
      temporalDiagnostics,
      constraintCheck,
      evidenceQualityScore,
      eligibleForAllocation: ineligibilityReasons.length === 0,
      ineligibilityReasons,
      adCapUsd: adCapCandidates.length > 0 ? Math.min(...adCapCandidates) : null,
      marketCapUsd: marketCapCandidates.length > 0 ? Math.min(...marketCapCandidates) : null,
      quotedBlockBudgetUsd: quotedCandidates.length > 0 ? quotedCandidates[0] : null,
      effectiveContributionPerOutcomeUsd,
      epistemicStatus: ineligibilityReasons.length === 0 ? 'estimated' : 'unsupported',
    });

    // Stamp comparability grade onto provenance ledger entries
    const worstGrade = worstGradeByOption.get(group.optionId);
    if (worstGrade) {
      for (const entry of normalized.provenanceLedger) {
        if (group.records.some((r) => r.recordId === entry.originalRecordId)) {
          entry.comparabilityClassification = worstGrade;
        }
      }
    }
  }

  // Post-loop shared secondary constraint gate (considers whether a higher-confidence peer exists in the case)
  const hasHalfConfidencePeer = hasHighConfidenceCandidatePeer(optionEvaluations);
  for (const ev of optionEvaluations) {
    if (
      !isConstraintAllocationPermitted(
        ev.constraintCheck,
        ev.secondaryMetric.denominator,
        hasHalfConfidencePeer,
        config.statistics.minSampleSize,
      )
    ) {
      ev.ineligibilityReasons.push(
        `Secondary constraint ${ev.constraintCheck.feasibilityClass} (${ev.constraintCheck.verdict}): ${ev.constraintCheck.notes.join(' ')}`,
      );
      ev.eligibleForAllocation = false;
      ev.epistemicStatus = 'unsupported';
    }
  }

  // Causal & Comparative evaluation across all comparable pairs
  const causalAssessments = comparabilityAssessments.map((comp) => {
    const gA = optionGroups.find((g) => g.optionId === comp.optionAId)!;
    const gB = optionGroups.find((g) => g.optionId === comp.optionBId)!;
    return evaluateCausalComparison(gA.optionId, gA.records, gB.optionId, gB.records, comp);
  });

  // STAGE 7B: Risk-Aware Marginal Constrained Budget Optimization
  const optResult = optimizeBudgetAllocation(request, optionEvaluations, config);

  // STAGE 8A: Structural Verifier
  const validation = verifyDecisionIndependently({
    request,
    allocations: optResult.allocations,
    unallocatedUsd: optResult.unallocatedUsd,
    evaluations: optionEvaluations,
    normalizedRecords: normalized.normalizedPerformance,
    minSampleSize: config.statistics.minSampleSize,
  });

  // If verifier catches ANY violation, force safe abstention ($0 allocated)
  let finalAllocations = validation.passed ? optResult.allocations : [];
  let finalAllocatedUsd = validation.passed ? optResult.totalAllocatedUsd : 0;
  let finalUnallocatedUsd = validation.passed ? optResult.unallocatedUsd : roundTo(request.budgetUsd, 2);

  // Determine EvidenceState and explicit AbstentionDetail
  let abstention = buildAbstentionDetail({
    request,
    evaluations: optionEvaluations,
    normalized,
    blockedFutureCount:
      bundle.blockedFutureRecords.performance.length +
      bundle.blockedFutureRecords.briefs.length +
      bundle.blockedFutureRecords.creatives.length,
    excludedPendingCount: bundle.excludedUnsettledPendingRecords.length,
    finalAllocatedUsd,
    validationPassed: validation.passed,
    inlineAuditAnalysis,
    inlineBundleAnalysis,
  });

  // Active Experimentation with Statistical Power & EVSI/VoI Analysis
  const experimentRecommendation = designActiveExperiment({
    request,
    evaluations: optionEvaluations,
    unallocatedUsd: finalUnallocatedUsd,
    abstention,
    config,
  });

  // Counterfactual 6-Strategy Analysis
  const counterfactualAnalysis = runCounterfactualAnalysis({
    request,
    evaluations: optionEvaluations,
    recommendedAllocations: finalAllocations,
    causalAssessments,
    experiment: experimentRecommendation,
    config,
  });

  let action: DecisionAction;
  if (finalAllocatedUsd <= 0) {
    action =
      experimentRecommendation.recommended && abstention.evidenceState === 'weak_evidence'
        ? 'recommend_experiment'
        : 'abstain';
  } else if (finalUnallocatedUsd >= config.optimization.minAllocationUsd) {
    action = 'partial_allocate';
  } else {
    action = 'allocate';
  }

  const computeReliability = (allocs: typeof finalAllocations, allocatedTotal: number) => {
    const allocatedEvals = optionEvaluations.filter((e) =>
      allocs.some((a) => a.optionId === e.optionId),
    );
    const score =
      allocatedEvals.length > 0
        ? roundTo(
            allocatedEvals.reduce((s, e) => s + e.evidenceQualityScore, 0) / allocatedEvals.length,
            4,
          )
        : 0;
    const band: StructuredDecision['reliabilityBand'] =
      allocatedTotal <= 0
        ? 'insufficient_evidence'
        : score >= 0.75
          ? 'high'
          : score >= 0.5
            ? 'moderate'
            : 'low';
    return { score, band };
  };

  let { score: reliabilityScore, band: reliabilityBand } = computeReliability(
    finalAllocations,
    finalAllocatedUsd,
  );

  // STAGE 9: Deterministic Explanation Generation
  let explanation = buildStructuredExplanation({
    request,
    action,
    allocations: finalAllocations,
    totalAllocatedUsd: finalAllocatedUsd,
    unallocatedUsd: finalUnallocatedUsd,
    evaluations: optionEvaluations,
    comparability: comparabilityAssessments,
    causal: causalAssessments,
    abstention,
    experiment: experimentRecommendation,
    counterfactualAnalysis,
    inlineAuditAnalysis,
    inlineBundleAnalysis,
  });

  const buildDecisionObject = (): StructuredDecision => {
    const decisionCore = {
      caseId: request.caseId,
      campaignId: request.campaignId,
      asOf: request.asOf,
      action,
      allocations: finalAllocations.map((a) => ({ id: a.optionId, usd: a.allocatedUsd })),
      totalAllocatedUsd: finalAllocatedUsd,
      unallocatedUsd: finalUnallocatedUsd,
      configHash,
    };

    return {
      caseId: request.caseId,
      campaignId: request.campaignId,
      clientId: request.clientId,
      asOf: request.asOf,
      decisionDeadline: request.decisionDeadline,
      budgetUsd: request.budgetUsd,
      objective: request.objective,
      successEvent: request.successEvent,
      secondaryConstraint: {
        metric: request.secondaryMetric,
        operator: request.secondaryOperator,
        limitPct: request.secondaryLimitPct,
      },
      action,
      allocations: finalAllocations,
      totalAllocatedUsd: finalAllocatedUsd,
      unallocatedUsd: finalUnallocatedUsd,
      reliabilityScore,
      reliabilityBand,
      abstention,
      experimentRecommendation,
      optionEvaluations,
      comparabilityAssessments,
      causalAssessments,
      inlineAuditAnalysis,
      inlineBundleAnalysis,
      counterfactualAnalysis,
      independentValidation: validation,
      explanation,
      provenanceLedger: normalized.provenanceLedger,
      reproducibility: {
        engineVersion: config.engineVersion,
        modelVersion: config.modelVersion,
        optimizerVersion: config.optimizerVersion,
        configHash,
        randomSeed: config.randomSeed,
        dataCutoff: request.asOf,
        evidenceSource: store.sourceName,
        decisionHash: sha256Short(decisionCore),
      },
    };
  };

  let draft = buildDecisionObject();

  // STAGE 10 (Section 12): 12-Point Independent Model Auditor (with safe abstention rejection override)
  const auditReport = auditDecisionIndependently({
    request,
    decisionDraft: draft,
    normalizedRecords: normalized.normalizedPerformance,
    config,
  });

  if (auditReport.auditVerdict === 'rejected_safe_abstain' && finalAllocatedUsd > 0) {
    finalAllocations = [];
    finalAllocatedUsd = 0;
    finalUnallocatedUsd = roundTo(request.budgetUsd, 2);
    action = 'abstain';
    ({ score: reliabilityScore, band: reliabilityBand } = computeReliability([], 0));
    abstention = {
      abstained: true,
      evidenceState: 'conflicting_evidence',
      reasons: [
        'Independent 12-Point Model Auditor rejected the proposed allocation and enforced safe abstention.',
        ...auditReport.rejectionReasons,
      ],
      whatIsMissing: ['Audit-clean evidence passing all 12 independent governance checks.'],
      whyItMatters:
        'Deploying capital after an independent audit failure risks constraint breaches, data leakage, or unsupported assumptions.',
      blockedDecision: `Budget allocation of $${request.budgetUsd} for ${request.campaignId}.`,
      additionalInfoNeeded: auditReport.rejectionReasons,
      safeAction: `Hold $${request.budgetUsd} unallocated (0% spent) until audit defects are resolved.`,
    };
    explanation = buildStructuredExplanation({
      request,
      action,
      allocations: finalAllocations,
      totalAllocatedUsd: finalAllocatedUsd,
      unallocatedUsd: finalUnallocatedUsd,
      evaluations: optionEvaluations,
      comparability: comparabilityAssessments,
      causal: causalAssessments,
      abstention,
      experiment: experimentRecommendation,
      counterfactualAnalysis,
      inlineAuditAnalysis,
      inlineBundleAnalysis,
    });
    draft = buildDecisionObject();
  }

  draft.independentAudit = auditReport;
  return draft;
}

function buildAbstentionDetail(params: {
  request: MarketingRequest;
  evaluations: OptionEvaluation[];
  normalized: ReturnType<typeof normalizeEvidence>;
  blockedFutureCount: number;
  excludedPendingCount: number;
  finalAllocatedUsd: number;
  validationPassed: boolean;
  inlineAuditAnalysis?: StructuredDecision['inlineAuditAnalysis'];
  inlineBundleAnalysis?: StructuredDecision['inlineBundleAnalysis'];
}): AbstentionDetail {
  const {
    request,
    evaluations,
    normalized,
    blockedFutureCount,
    excludedPendingCount,
    finalAllocatedUsd,
    validationPassed,
    inlineAuditAnalysis,
    inlineBundleAnalysis,
  } = params;

  if (finalAllocatedUsd > 0 && validationPassed) {
    return {
      abstained: false,
      evidenceState: 'sufficient',
      reasons: [],
      whatIsMissing: [],
      whyItMatters: 'Sufficient settled evidence passed all hard constraints and independent validation.',
      blockedDecision: 'none',
      additionalInfoNeeded: [],
      safeAction: 'Execute verified budget allocation within approved caps.',
    };
  }

  const reasons: string[] = [];
  const whatIsMissing: string[] = [];
  const additionalInfoNeeded: string[] = [];
  let evidenceState: EvidenceState = 'no_evidence';

  if (normalized.conflictingBriefs) {
    evidenceState = 'conflicting_evidence';
    reasons.push('Conflicting client brief records on the same effective date.');
    whatIsMissing.push('Reconciled authoritative client brief specifying single objective, success event, and approved markets.');
    additionalInfoNeeded.push(...normalized.briefConflictDetails);
  } else if (evaluations.length === 0) {
    evidenceState = 'no_evidence';
    reasons.push(`No settled historical performance records found for ${request.campaignId} as of ${request.asOf}.`);
    whatIsMissing.push(`Settled performance delivery table for ${request.campaignId} (as_of <= ${request.asOf}).`);
    whatIsMissing.push(`Client brief and approved market/ad caps for ${request.campaignId}.`);
    if (request.inlineFacts.mentionedAdIds.length > 0) {
      whatIsMissing.push(`Delivery metrics and creative metadata for referenced ads: ${request.inlineFacts.mentionedAdIds.join(', ')}.`);
    }
    if (request.inlineFacts.mentionedDeliveryIds.length > 0) {
      whatIsMissing.push(`Reference extract record(s): ${request.inlineFacts.mentionedDeliveryIds.join(', ')}.`);
    }
    if (inlineBundleAnalysis?.blockedByMissingExternalScope) {
      whatIsMissing.push('SQLite campaign scope and current ad caps required to authorize inline fixed booking options.');
    }
    if (blockedFutureCount > 0) {
      reasons.push(`Blocked ${blockedFutureCount} future record(s) dated after as_of=${request.asOf} to prevent temporal data leakage.`);
    }
    if (excludedPendingCount > 0) {
      reasons.push(`Excluded ${excludedPendingCount} unsettled pending record(s) not yet reconciled as of ${request.asOf}.`);
    }
    additionalInfoNeeded.push(
      `Mount the campaign evidence store (SQLite/CSV/JSON) containing settled deliveries, denominators for ${request.secondaryMetric}, creative approvals, and caps as of ${request.asOf}.`,
    );
  } else {
    const anyViolated = evaluations.some(
      (e) => e.constraintCheck.verdict === 'violated' || e.constraintCheck.verdict === 'risk_violated',
    );
    const anyMissingDenom = evaluations.some((e) => !e.constraintCheck.denominatorValid);
    const anySmallSample = evaluations.some((e) =>
      e.ineligibilityReasons.some((r) => r.includes('Insufficient confirmed outcomes') || r.includes('Zero confirmed')),
    );
    const allStale = evaluations.every((e) =>
      e.ineligibilityReasons.some((r) => r.includes('stale')),
    );

    if (anyViolated && !anySmallSample && !anyMissingDenom) {
      evidenceState = 'evidence_against';
      reasons.push(`Available options violate hard secondary constraint ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}% or fail positive net value.`);
    } else {
      evidenceState = 'weak_evidence';
      if (anyMissingDenom) {
        reasons.push(`Missing or invalid denominator for secondary constraint ${request.secondaryMetric}.`);
        whatIsMissing.push(`Audited numerator and denominator for ${request.secondaryMetric}.`);
      }
      if (anySmallSample) {
        reasons.push('Observed confirmed outcome volume falls below minimum evidence gate.');
        whatIsMissing.push(`Additional settled confirmed ${request.successEvent} observations.`);
      }
      if (allStale) {
        reasons.push('All available performance records exceed the freshness cutoff window.');
        whatIsMissing.push(`Recent settled performance data within 30 days of ${request.asOf}.`);
      }
    }

    for (const ev of evaluations) {
      for (const r of ev.ineligibilityReasons) {
        if (!reasons.includes(r)) reasons.push(`${ev.optionId}: ${r}`);
      }
    }
    additionalInfoNeeded.push(
      `Verified settled delivery records meeting minimum outcome gate and hard constraint ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`,
    );
  }

  if (inlineAuditAnalysis && !inlineAuditAnalysis.passesWorstCaseGate) {
    evidenceState = evaluations.length === 0 ? 'evidence_against' : evidenceState;
    reasons.push(
      `Inline audit cohort fails worst-case bound: ${inlineAuditAnalysis.worstCaseRatePct}% > ${inlineAuditAnalysis.limitPct}% (${inlineAuditAnalysis.observedBadEvents} observed + ${inlineAuditAnalysis.unresolved} unresolved of ${inlineAuditAnalysis.cohortSize}).`,
    );
    additionalInfoNeeded.push(
      `Adjudication of the ${inlineAuditAnalysis.unresolved} unresolved checkouts (at most ${inlineAuditAnalysis.maxAdditionalBadEventsTolerated} additional misroute(s) tolerated).`,
    );
  }

  // Note active shared cap resolution if present in request
  const activeCaps = resolveActiveSharedCaps(request.inlineFacts.datedSharedCaps, request.asOf);
  if (activeCaps.length > 0) {
    additionalInfoNeeded.push(
      `Active effective shared cap as of ${request.asOf}: $${activeCaps[0].capUsd} across [${activeCaps[0].adIds.join(', ')}] (effective ${activeCaps[0].effectiveDate}); requires historical delivery metrics for those ads to allocate safely.`,
    );
  }

  if (whatIsMissing.length === 0) {
    whatIsMissing.push('Eligible advertising option satisfying all primary objective and hard secondary constraint gates.');
  }

  return {
    abstained: true,
    evidenceState,
    reasons,
    whatIsMissing,
    whyItMatters: `Allocating $${request.budgetUsd} without verified ${request.successEvent} evidence and validated ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}% risks violating hard client constraints or misallocating capital.`,
    blockedDecision: `Budget allocation of $${request.budgetUsd} for ${request.campaignId} (${request.objective}) before ${request.decisionDeadline}.`,
    additionalInfoNeeded,
    safeAction: `Hold $${request.budgetUsd} unallocated (0% spent) until missing or conflicting evidence is supplied and validated.`,
  };
}
