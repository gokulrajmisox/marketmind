export type PrimaryObjective =
  | 'cost_per_outcome'
  | 'net_value'
  | 'max_confirmed_outcomes';

export type ComparisonOperator = '<=' | '<' | '>=' | '>' | '=';

export type EpistemicStatus =
  | 'observed'
  | 'estimated'
  | 'predicted'
  | 'causal'
  | 'hypothetical'
  | 'unsupported';

export type ComparabilityGrade = 'A' | 'B' | 'C' | 'D';

export type EvidenceState =
  | 'sufficient'
  | 'no_evidence'
  | 'weak_evidence'
  | 'conflicting_evidence'
  | 'evidence_against';

export type DecisionAction =
  | 'allocate'
  | 'partial_allocate'
  | 'abstain'
  | 'recommend_experiment';

export type ConstraintVerdict =
  | 'compliant'
  | 'violated'
  | 'risk_violated'
  | 'unresolved_insufficient_evidence';

export type ConstraintFeasibilityClass =
  | 'clearly_feasible'
  | 'likely_feasible_uncertain'
  | 'at_risk'
  | 'infeasible'
  | 'cannot_be_validated';

export type OptimizationMode =
  | 'expected_value'
  | 'conservative'
  | 'risk_adjusted'
  | 'robust_worst_case';

export interface AdditionalConstraintSpec {
  metric: string;
  operator: ComparisonOperator;
  thresholdValue: number;
  unit: 'percent' | 'usd';
}

export interface EngineConfig {
  engineVersion: string;
  modelVersion: string;
  optimizerVersion: string;
  randomSeed: number;
  statistics: {
    confidenceLevel: number;
    minSampleSize: number;
    minConfirmedOutcomesDefault: number;
    outlierIqrMultiplier: number;
    outlierMadZThreshold: number;
    stalenessMaxDays: number;
    fatigueMinPeriods: number;
    fatigueSlopeZThreshold: number;
  };
  bayesian: {
    betaPriorAlpha: number;
    betaPriorBeta: number;
    gammaPriorAlpha: number;
    gammaPriorBeta: number;
    hierarchicalShrinkageEnabled: boolean;
    minGroupSizeForHierarchy: number;
    priorSensitivityAlphaMultipliers: number[];
  };
  constraints: {
    riskComplianceMinProbability: number;
    likelyFeasibleMinProbability?: number;
    atRiskMinProbability?: number;
    requireResolvedAuditForHardGate: boolean;
    enforceWorstCaseWhenAuditUnresolved: boolean;
  };
  responseModeling?: {
    minPeriodsForCurve: number;
    minSpendCvForCurve: number;
    minR2ImprovementOverLinear: number;
    maxSafeExtrapolationMultiplier: number;
  };
  experimentation?: {
    targetPower: number;
    alpha: number;
    defaultMdeRelative: number;
  };
  optimization: {
    mode?: OptimizationMode;
    marginalStepUsd?: number;
    conservativeSpendCapRatio: number;
    riskAversionLambda: number;
    requirePositiveNetValue: boolean;
    allowUnallocatedBudget: boolean;
    minAllocationUsd: number;
    currencyPrecision: number;
  };
}

export interface RawMarketingRequestRow {
  case_id: string;
  campaign_id: string;
  question: string;
  as_of: string;
  decision_deadline: string;
  budget_usd: string;
  objective: string;
  success_event: string;
  outcome_value_usd: string;
  incentive_cost_usd: string;
  secondary_metric: string;
  secondary_operator: string;
  secondary_limit_pct: string;
}

export interface InlineFixedBookingLeg {
  adId: string;
  market: string;
  spendUsd: number;
  projectedOutcomes: number;
  projectedSecondaryNumerator: number;
  projectedSecondaryDenominator: number;
}

export interface InlineFixedBookingOption {
  optionId: string;
  label: string;
  totalSpendUsd: number;
  legs: InlineFixedBookingLeg[];
  overlapsWith: string[];
}

export interface InlineUnresolvedAuditCohort {
  cohortSize: number;
  adjudicatedCount: number;
  unresolvedCount: number;
  observedBadEvents: number;
  maxAdditionalPerUnresolved: number;
  subjectLabel: string;
}

export interface InlineDatedCap {
  adIds: string[];
  effectiveDate: string;
  capUsd: number;
}

export interface InlineSignedContribution {
  adId: string;
  contributionUsd: number;
  effectiveDate: string;
}

export interface InlineTestBudgetRequirement {
  minMediaPerArmUsd: number;
  arms: number;
  setupFeeUsd: number;
  totalExplicitCostUsd?: number;
  testMarket?: string;
  statedResultDeadline?: string;
}

export interface InlineRequestFacts {
  mentionedAdIds: string[];
  mentionedDeliveryIds: string[];
  minConfirmedOutcomesGate?: number;
  datedSharedCaps: InlineDatedCap[];
  signedContributions: InlineSignedContribution[];
  fixedBookingOptions: InlineFixedBookingOption[];
  perMarketSecondaryLimitPct?: number;
  unresolvedAuditCohort?: InlineUnresolvedAuditCohort;
  testBudgetRequirement?: InlineTestBudgetRequirement;
  statedTestResultDeadline?: string;
  fullBudgetAlternatives: boolean;
  completeBlockOnly: boolean;
  requiresZeroSecondaryMisroutes: boolean;
  requiresSqliteScopeCheck: boolean;
  placementApprovalCue?: string;
  draftCreativeQuestion?: string;
  requestFamily: string;
}

export interface MarketingRequest {
  caseId: string;
  clientId: string;
  campaignId: string;
  question: string;
  asOf: string;
  decisionDeadline: string;
  budgetUsd: number;
  objective: PrimaryObjective;
  successEvent: string;
  outcomeValueUsd: number | null;
  incentiveCostUsd: number | null;
  secondaryMetric: string;
  secondaryOperator: ComparisonOperator;
  secondaryLimitPct: number;
  inlineFacts: InlineRequestFacts;
}

export interface ClientBriefRecord {
  recordId: string;
  clientId: string;
  campaignId: string;
  objective: PrimaryObjective;
  successEvent: string;
  approvedMarkets: string[];
  approvedCreativeCues?: string[];
  publishedAt: string;
  effectiveDate: string;
  notes?: string;
}

export interface CreativeRecord {
  recordId: string;
  creativeId: string;
  campaignId: string;
  clientId: string;
  version: string;
  format: 'video' | 'image' | 'text' | 'carousel';
  cueTags: string[];
  placementApproved: boolean;
  approvedMarkets?: string[];
  effectiveDate: string;
  changedDuringPeriod?: boolean;
}

export interface PerformanceRecord {
  recordId: string;
  sourceDataset: string;
  clientId: string;
  campaignId: string;
  adId: string;
  creativeId: string;
  creativeVersion?: string;
  market: string;
  audience: string;
  objective: PrimaryObjective;
  successEvent: string;
  attributionMethod: string;
  attributionWindowDays: number;
  reportingStart: string;
  reportingEnd: string;
  settledAt: string;
  status: 'settled' | 'pending' | 'operational_export';
  currency: string;
  exchangeRateToUsd?: number;
  spendOriginal: number;
  impressions?: number;
  clicks?: number;
  frequency?: number;
  creativeAgeDays?: number;
  eligibleUnits?: number;
  confirmedOutcomes: number;
  secondaryMetricName: string;
  secondaryNumerator: number | null;
  secondaryDenominator: number | null;
  outcomeValueUsd?: number;
  incentiveCostUsd?: number;
  adBudgetCapUsd?: number;
  marketBudgetCapUsd?: number;
  quotedBlockBudgetUsd?: number;
  experimentId?: string;
  experimentArm?: 'control' | 'treatment';
  randomized?: boolean;
  assignmentAuditClean?: boolean;
  confounders?: string[];
  deliveryConditions?: string;
  stratum?: string;
}

export interface EvidenceStore {
  sourceName: string;
  briefs: ClientBriefRecord[];
  creatives: CreativeRecord[];
  performance: PerformanceRecord[];
}

export interface NormalizedPerformanceRecord extends PerformanceRecord {
  spendUsd: number;
  reportingWindowDays: number;
  isDuplicate: boolean;
  isStale: boolean;
  staleAgeDays: number;
  hasValidSecondaryDenominator: boolean;
  secondaryRatePct: number | null;
  costPerOutcomeUsd: number | null;
  outcomesPerDollar: number | null;
  conversionRate: number | null;
  netValueUsd: number | null;
  normalizationNotes: string[];
}

export interface EvidenceLedgerEntry {
  evidenceId: string;
  sourceDataset: string;
  originalRecordId: string;
  clientId: string;
  campaignId: string;
  creativeId: string | null;
  market: string | null;
  reportingPeriod: string;
  metric: string;
  rawValue: number | string | null;
  normalizedValue: number | string | null;
  transformationApplied: string;
  comparabilityClassification: ComparabilityGrade | 'unassessed';
  timestampRetrieved: string;
}

export interface CalculatedMetric {
  name: string;
  value: number | null;
  unit: string;
  numerator: number | null;
  denominator: number | null;
  reportingWindow: string;
  sourceObservations: string[];
  missingValueHandling: string;
  epistemicStatus: EpistemicStatus;
  ciLow?: number | null;
  ciHigh?: number | null;
}

export interface OutlierAnalysis {
  method: 'IQR_and_MAD';
  outlierRecordIds: string[];
  rawMetricValue: number | null;
  adjustedMetricValue: number | null;
  impactDelta: number | null;
  notes: string;
}

export interface TemporalDiagnostics {
  periodCount: number;
  trendDirection: 'improving' | 'deteriorating' | 'stable' | 'insufficient_history';
  instabilityCv: number | null;
  creativeFatigueDetected: boolean;
  staleRecordsExcluded: number;
  futureRecordsBlocked: number;
  notes: string[];
}

export interface ComparabilityAssessment {
  optionAId: string;
  optionBId: string;
  grade: ComparabilityGrade;
  reasons: string[];
  mismatchedDimensions: string[];
  adjustmentRequired: string[];
  validForDirectRanking: boolean;
}

export interface CausalAssessment {
  evidenceType: 'randomized_experiment' | 'stratified_observational' | 'did_observational' | 'raw_observational' | 'insufficient';
  epistemicStatus: EpistemicStatus;
  treatmentOptionId: string;
  controlOptionId: string;
  rawDifference: number | null;
  adjustedDifference: number | null;
  zScore: number | null;
  pValueApprox: number | null;
  causalClaimPermitted: boolean;
  assumptions: string[];
  limitations: string[];
}

export interface PosteriorSummary {
  distribution: 'beta_binomial' | 'gamma_poisson' | 'empirical_normal' | 'none';
  mean: number | null;
  sd: number | null;
  credibleIntervalLow: number | null;
  credibleIntervalHigh: number | null;
  priorDescription: string;
  priorSensitivitySpread: number | null;
  hierarchicalShrinkageApplied: boolean;
  effectiveSampleSize: number;
  epistemicStatus: EpistemicStatus;
}

export interface SpendResponseModel {
  modelType: 'hill' | 'logarithmic' | 'linear_bounded';
  status: 'curve_fitted' | 'insufficient_spend_variation_for_curve' | 'insufficient_periods' | 'no_valid_data';
  observationsUsed: number;
  spendCv: number | null;
  params: {
    // Hill: Vmax * x^h / (K^h + x^h); Log: a * ln(1 + b * x); Linear: slope * x
    vMax?: number;
    halfSaturationK?: number;
    hillExponent?: number;
    logScaleA?: number;
    logRateB?: number;
    linearSlope?: number;
  };
  r2InSample: number | null;
  r2LinearBaseline: number | null;
  crossValidatedRmse: number | null;
  maxObservedSpendUsd: number;
  safeExtrapolationCapUsd: number;
  saturationRatioAtObservedSpend: number | null;
  marginalOutcomesAtObservedSpend: number | null;
  marginalCostPerOutcomeAtObservedSpend: number | null;
  diminishingReturnsDetected: boolean;
  epistemicStatus: EpistemicStatus;
  notes: string[];
}

export interface CreativeFatigueReport {
  status: 'confirmed_fatigue' | 'early_warning_confounded' | 'stable' | 'insufficient_history';
  periodCount: number;
  creativeAgeDays: number | null;
  ctrSlope: number | null;
  cvrSlope: number | null;
  cpaSlope: number | null;
  frequencySlope: number | null;
  impressionTrendDirection: 'rising' | 'falling' | 'stable' | 'unavailable';
  deterioratingSignals: string[];
  confoundersDetected: string[];
  recommendedAction: string;
  notes: string[];
}

export type ConstraintRiskConfidenceStatus =
  | 'high_confidence'
  | 'moderate_confidence'
  | 'uncertain_risk'
  | 'hard_violated'
  | 'unvalidated';

export interface ConstraintCheckResult {
  optionId: string;
  metricName: string;
  operator: ComparisonOperator;
  thresholdPct: number;
  expectedValuePct: number | null;
  expectedCheckPassed: boolean;
  /** Observed point estimate (raw numerator / denominator * 100), distinct from posterior mean. */
  observedPointEstimatePct: number | null;
  /** True iff observed point estimate satisfies the hard operator threshold (e.g., 4.16% <= 6% is ALWAYS true). */
  observedPointCheckPassed: boolean;
  /** Bayesian Beta-Binomial posterior mean (%) representing estimated underlying rate. */
  posteriorMeanPct: number | null;
  /** Bayesian posterior probability P(true rate satisfies operator limit | observed data). */
  posteriorComplianceProbability: number | null;
  /** True iff denominator is valid and observed point estimate + hard zero-misroute/additional rules pass. */
  hardConstraintFeasible: boolean;
  /** Explicit separation of Bayesian confidence band from hard observed constraint feasibility. */
  riskConfidenceStatus: ConstraintRiskConfidenceStatus;
  riskAwareProbabilityCompliant: number | null;
  riskCheckPassed: boolean;
  worstCaseRatePct?: number | null;
  bestCaseRatePct?: number | null;
  maxAdditionalBadEventsTolerated?: number | null;
  verdict: ConstraintVerdict;
  feasibilityClass: ConstraintFeasibilityClass;
  additionalChecks?: Array<{
    metric: string;
    operator: ComparisonOperator;
    thresholdValue: number;
    observedValue: number | null;
    feasibilityClass: ConstraintFeasibilityClass;
    note: string;
  }>;
  denominatorValid: boolean;
  notes: string[];
}

export interface OptionEvaluation {
  optionId: string;
  adId: string;
  creativeId: string;
  market: string;
  recordIds: string[];
  totalSpendUsd: number;
  totalConfirmedOutcomes: number;
  totalEligibleUnits: number;
  primaryMetric: CalculatedMetric;
  secondaryMetric: CalculatedMetric;
  outcomeRatePosterior: PosteriorSummary;
  secondaryRatePosterior: PosteriorSummary;
  spendResponse: SpendResponseModel;
  creativeFatigue: CreativeFatigueReport;
  outlierAnalysis: OutlierAnalysis;
  temporalDiagnostics: TemporalDiagnostics;
  constraintCheck: ConstraintCheckResult;
  evidenceQualityScore: number;
  eligibleForAllocation: boolean;
  ineligibilityReasons: string[];
  adCapUsd: number | null;
  marketCapUsd: number | null;
  quotedBlockBudgetUsd: number | null;
  effectiveContributionPerOutcomeUsd: number | null;
  epistemicStatus: EpistemicStatus;
}

export interface BudgetAllocationItem {
  optionId: string;
  adId: string;
  creativeId: string | null;
  market: string;
  allocatedUsd: number;
  objectiveContribution: number | null;
  estimatedOutcomes: number | null;
  estimatedNetValueUsd: number | null;
  uncertaintyRange: { low: number | null; high: number | null; unit: string };
  constraintStatus: ConstraintVerdict;
  evidenceReferences: string[];
  epistemicStatus: EpistemicStatus;
  rationale: string;
}

export interface AbstentionDetail {
  abstained: boolean;
  evidenceState: EvidenceState;
  reasons: string[];
  whatIsMissing: string[];
  whyItMatters: string;
  blockedDecision: string;
  additionalInfoNeeded: string[];
  safeAction: string;
}

export interface ExperimentPowerAnalysis {
  targetPower: number;
  alpha: number;
  requiredSamplePerArm: number | null;
  achievableOutcomesPerArm: number | null;
  achievedStatisticalPower: number | null;
  achievableRelativeMdePct: number | null;
  estimatedDurationDays: number | null;
  deadlineDaysAvailable: number;
  expectedValueOfInformationUsd: number | null;
  expectedExperimentCostUsd: number | null;
  netValueOfExperimentUsd: number | null;
  sufficientlyPowered: boolean;
}

export interface ExperimentRecommendation {
  recommended: boolean;
  experimentType: 'controlled_ab_test' | 'market_holdout' | 'creative_test' | 'sequential_test' | 'none';
  whatToTest: string;
  whyItMatters: string;
  alternatives: string[];
  successEvent: string;
  constraintToMonitor: string;
  requiredBudgetUsd: number | null;
  feasibleWithinBudgetAndDeadline: boolean;
  evidenceThatWouldChangeDecision: string;
  constraintsPreserved: boolean;
  powerAnalysis?: ExperimentPowerAnalysis;
}

export interface CounterfactualScenario {
  strategyId:
    | 'recommended'
    | 'existing_proportional'
    | 'conservative'
    | 'alternative_single_best'
    | 'test_first'
    | 'no_change_hold';
  label: string;
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  allocations: Array<{ optionId: string; allocatedUsd: number }>;
  estimatedOutcomes: number;
  estimatedRiskAdjustedUtility: number;
  estimatedNetValueUsd: number | null;
  deltaOutcomesVsRecommended: number;
  allHardConstraintsSatisfied: boolean;
  epistemicStatus: EpistemicStatus;
  causalCounterfactualValid: boolean;
  assumptions: string[];
}

export interface CounterfactualAnalysis {
  scenarios: CounterfactualScenario[];
  whyRecommendedPreferred: string;
  causalClaimWarning: string;
}

export interface AuditCheckItem {
  checkNumber: number;
  name: string;
  passed: boolean;
  severity: 'critical' | 'warning';
  detail: string;
}

export interface IndependentAuditReport {
  auditVerdict: 'approved' | 'rejected_safe_abstain';
  passedCheckCount: number;
  totalChecks: number;
  checks: AuditCheckItem[];
  rejectedOriginalAllocation: boolean;
  rejectionReasons: string[];
}

export interface IndependentValidationReport {
  passed: boolean;
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  budgetReconciled: boolean;
  budgetViolations: string[];
  constraintViolations: string[];
  capViolations: string[];
  unsupportedOptionViolations: string[];
  temporalLeakageViolations: string[];
}

export interface PostDecisionOutcomeRecord {
  recordedAt: string;
  settledAt: string;
  accepted: boolean;
  implementedBudgetUsd: number;
  observedOutcomes: number;
  observedSecondaryRatePct: number | null;
  randomizedHoldoutVerified: boolean;
  notes?: string;
}

export interface DecisionMemoryEntry {
  caseId: string;
  campaignId: string;
  clientId: string;
  recordedAt: string;
  asOf: string;
  decisionHash: string;
  action: DecisionAction;
  budgetUsd: number;
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  selectedAllocations: Array<{ optionId: string; allocatedUsd: number }>;
  alternativeStrategiesCount: number;
  retrievedEvidenceIds: string[];
  constraintSummary: string;
  modelAssumptions: string[];
  explanationSummary: string;
  accepted: boolean | null;
  implementedBudgetUsd: number | null;
  postDecisionOutcome: PostDecisionOutcomeRecord | null;
  evaluationStatus: 'pending_implementation' | 'implemented_awaiting_settlement' | 'evaluated_observational' | 'evaluated_causal';
}

export interface DecisionExplanation {
  summary: string;
  observedFacts: string[];
  statisticalEstimates: string[];
  modelPredictions: string[];
  causalAssessment: string[];
  hypotheticalScenarios: string[];
  unsupportedAssumptions: string[];
  conditionsThatWouldChangeDecision: string[];
}

export interface StructuredDecision {
  caseId: string;
  campaignId: string;
  clientId: string;
  asOf: string;
  decisionDeadline: string;
  budgetUsd: number;
  objective: PrimaryObjective;
  successEvent: string;
  secondaryConstraint: {
    metric: string;
    operator: ComparisonOperator;
    limitPct: number;
  };
  action: DecisionAction;
  allocations: BudgetAllocationItem[];
  totalAllocatedUsd: number;
  unallocatedUsd: number;
  reliabilityScore: number;
  reliabilityBand: 'high' | 'moderate' | 'low' | 'insufficient_evidence';
  abstention: AbstentionDetail;
  experimentRecommendation: ExperimentRecommendation;
  optionEvaluations: OptionEvaluation[];
  comparabilityAssessments: ComparabilityAssessment[];
  causalAssessments: CausalAssessment[];
  inlineAuditAnalysis?: {
    subject: string;
    cohortSize: number;
    adjudicated: number;
    unresolved: number;
    observedBadEvents: number;
    bestCaseRatePct: number;
    worstCaseRatePct: number;
    limitPct: number;
    passesWorstCaseGate: boolean;
    maxAdditionalBadEventsTolerated: number;
  };
  inlineBundleAnalysis?: {
    evaluatedCombinations: Array<{
      combinationIds: string[];
      totalSpendUsd: number;
      totalOutcomes: number;
      combinedSecondaryRatePct: number;
      perMarketRatesPct: Record<string, number>;
      passesAccountLimit: boolean;
      passesPerMarketLimit: boolean;
      feasibleWithinBudget: boolean;
    }>;
    bestFeasibleCombinationIds: string[] | null;
    blockedByMissingExternalScope: boolean;
  };
  counterfactualAnalysis?: CounterfactualAnalysis;
  independentAudit?: IndependentAuditReport;
  independentValidation: IndependentValidationReport;
  explanation: DecisionExplanation;
  provenanceLedger: EvidenceLedgerEntry[];
  reproducibility: {
    engineVersion: string;
    modelVersion: string;
    optimizerVersion: string;
    configHash: string;
    randomSeed: number;
    dataCutoff: string;
    evidenceSource: string;
    decisionHash: string;
  };
}

export interface DataInventoryReport {
  filePath: string;
  totalRows: number;
  uniqueCaseIds: number;
  duplicateCaseIds: string[];
  duplicatePromptTuples: number;
  uniqueCampaignIds: string[];
  objectives: Record<string, number>;
  secondaryOperators: Record<string, number>;
  secondaryMetrics: Record<string, number>;
  missingValueCounts: Record<string, number>;
  dateRangeAsOf: { min: string; max: string };
  dateRangeDeadline: { min: string; max: string };
  invalidDateOrderCases: string[];
  budgetRangeUsd: { min: number; max: number };
  externalEvidenceMounted: boolean;
  externalEvidenceSummary: {
    briefCount: number;
    creativeCount: number;
    performanceCount: number;
  };
}
