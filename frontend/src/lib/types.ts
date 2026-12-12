export type LifecycleStatus =
  | "generated"
  | "pending_review"
  | "approved"
  | "rejected"
  | "modified"
  | "implemented"
  | "outcome_recorded"
  | "evaluated";

export type DecisionCategory =
  | "increase_budget"
  | "reduce_budget"
  | "reallocate_budget"
  | "test_new_creative"
  | "monitor_performance"
  | "insufficient_evidence"
  | "keep_budget_unallocated";

export type PerformanceStatus =
  | "Scale"
  | "Watch"
  | "Reduce"
  | "Insufficient Data";

export interface HealthResponse {
  status: "ok" | "degraded";
  service: string;
  engineVersion: string;
  modelVersion: string;
  datasetMounted: boolean;
  totalCampaigns: number;
  totalRequests: number;
  persistedDecisionsCount: number;
  sqliteReady: boolean;
  supabase?: {
    configured: boolean;
    connected: boolean;
    projectRef: string | null;
    decisionRows: number | null;
    campaignRows: number | null;
  };
  serverTime: string;
}

export interface OverviewResponse {
  reportingPeriod?: {
    earliestAsOf: string;
    latestDeadline: string;
    distinctCutoffDates: number;
  };
  clients?: Array<{
    campaignId: string;
    brand: string;
    title: string;
  }>;
  metrics: {
    totalCampaigns: number;
    totalCampaignBudgetUsd: number;
    activeReviewBudgetUsd: number;
    recommendedAllocatedUsd: number;
    unallocatedBudgetUsd: number;
    campaignsNeedingAttention?: number;
    pendingDecisions: number;
    approvedDecisions: number;
    rejectedDecisions: number;
    totalRequests: number;
    warningCount: number;
  };
  pendingDecisions: Array<{
    caseId: string;
    campaignId: string;
    brand: string;
    category: DecisionCategory;
    status: LifecycleStatus;
    summary: string;
    budgetUsd: number;
    allocatedUsd: number;
    unallocatedBudgetUsd: number;
    asOfDate: string;
    decisionDeadline: string;
    hasWarnings: boolean;
  }>;
  warnings: Array<{
    caseId: string;
    campaignId: string;
    brand: string;
    kind: string;
    message: string;
    unallocatedBudgetUsd: number;
  }>;
  campaignHealth: Array<{
    campaignId: string;
    brand: string;
    title: string;
    totalBudgetUsd: number;
    requestCount: number;
    creativeCount: number;
    primaryObjective: string;
    secondaryRule: string;
    healthStatus: "needs_review" | "healthy";
    actualSpendUsd?: number;
    performanceStatus?: PerformanceStatus;
  }>;
  recentActivity: Array<{
    auditId: string;
    caseId: string;
    campaignId: string;
    brand: string;
    fromStatus: string | null;
    toStatus: LifecycleStatus;
    eventType: string;
    notes: string | null;
    createdAt: string;
  }>;
  featuredShowcase: {
    caseId: string;
    allocations: Array<{ adVariantId: string; scopeId: string; allocationUsd: number }>;
    unallocatedBudgetUsd: number;
    decisionMetrics: Array<Record<string, unknown>>;
    creativeRecommendations: Array<Record<string, unknown>>;
    comparisons: Array<Record<string, unknown>>;
    evidenceRefs: Array<{ source_id: string; detail: string }>;
    rationale: string;
  } | null;
}

export interface CampaignListItem {
  campaignId: string;
  clientId: string;
  brand: string;
  title: string;
  briefSummary: string;
  objectiveSummary: string;
  qualifyingOutcomeDefinition: string;
  totalBudgetUsd: number | null;
  testingAllowanceUsd: number | null;
  decisionDeadlineRule: string | null;
  campaignAdsCount: number;
  peerAdsCount: number;
  requestCount: number;
  primaryObjective: string;
  primarySuccessEvent: string;
  secondaryConstraint: string;
  reportingPeriod: string;
  previewImage: string | null;
  status: string;
  markets?: string[];
  needsReviewCount?: number;
  actualSpendUsd?: number;
  impressions?: number;
  clicks?: number;
  confirmedOutcomes?: number;
  costPerOutcomeUsd?: number | null;
  conversionRatePct?: number | null;
  roas?: number | null;
  netValueUsd?: number | null;
  requestedBudgetUsd?: number;
  recommendedAllocatedUsd?: number;
  unallocatedBudgetUsd?: number;
  performanceStatus?: PerformanceStatus;
}

export interface CreativeAsset {
  adId: string;
  campaignId: string;
  adSource: "campaign" | "peer";
  brand: string;
  adCopy: string | null;
  cta: string | null;
  mediaType: "image" | "video" | "carousel" | "text_only";
  mediaPaths: string[];
  mediaUrls: string[];
}

export interface MarketPerformanceRow {
  deliveryId: string;
  scopeId: string;
  adId: string;
  deliveryDate: string;
  impressions: number;
  clicks: number;
  interactions: number | null;
  videoStarts: number | null;
  spendUsd: number;
  country: string;
  region: string | null;
  platform: string;
  channel: string;
  audience: string;
  eligible: boolean | null;
  maxSpendUsd: number | null;
  outcomeEvent: string | null;
  outcomeCount: number | null;
  costPerOutcomeUsd: number | null;
  secondaryMetric: string | null;
  secondaryRatePct: number | null;
  secondaryStatus: "confirmed" | "pending" | "unavailable";
}

export interface CampaignDetailResponse {
  campaign: {
    campaignId: string;
    clientId: string;
    brand: string;
    title: string;
    briefSummary: string;
    briefMarkdown: string;
    objectiveSummary: string;
    qualifyingOutcomeDefinition: string;
    totalBudgetUsd: number | null;
    testingAllowanceUsd: number | null;
    decisionDeadlineRule: string | null;
  };
  creatives: CreativeAsset[];
  marketPerformance: MarketPerformanceRow[];
  abTests: Array<{
    comparisonId: string;
    armId: string;
    deliveryId: string;
    assignmentMethod: string;
    changedElement: string;
    heldFixed: string;
    reportedOn: string;
  }>;
  videoSegments: Array<{
    segmentReportId: string;
    deliveryId: string;
    segmentStartMs: number;
    segmentEndMs: number;
    playbacksAtStart: number;
    playbacksAtEnd: number;
    ctaClicks: number | null;
    reportedOn: string;
  }>;
  adLimits: Array<{
    limitId: string;
    scopeId: string;
    adId: string;
    maxSpendUsd: number | null;
    remainingCapacity: number | null;
    effectiveOn: string;
    reportedOn: string;
    reason: string;
  }>;
  requests: Array<{
    caseId: string;
    campaignId: string;
    split: "sample" | "scored";
    question: string;
    asOf: string;
    decisionDeadline: string;
    budgetUsd: number;
    objective: string;
    successEvent: string;
    secondaryMetric: string;
    secondaryOperator: string;
    secondaryLimitPct: number;
    decisionStatus: LifecycleStatus;
    category: DecisionCategory | null;
    summary: string | null;
    unallocatedBudgetUsd: number | null;
  }>;
}

export interface DecisionListItem {
  caseId: string;
  campaignId: string;
  brand: string;
  campaignTitle: string;
  datasetSplit: "sample" | "scored";
  question: string;
  asOfDate: string;
  decisionDeadline: string;
  budgetUsd: number;
  objective: string;
  successEvent: string;
  secondaryMetric: string;
  secondaryOperator: string;
  secondaryLimitPct: number;
  decisionId: string | null;
  versionNumber: number;
  status: LifecycleStatus;
  category: DecisionCategory;
  summary: string;
  unallocatedBudgetUsd: number;
  evidenceCount: number;
  constraintStatus: "compliant" | "pending" | "violation";
}

export interface ConstraintCheckView {
  constraintName: string;
  constraintType: string;
  operator: string | null;
  thresholdValue: number | null;
  observedValue: number | null;
  passed: boolean | null;
  status: "passed" | "failed" | "pending" | "unavailable";
  detail: string;
}

export interface DecisionDetailResponse {
  request: {
    caseId: string;
    campaignId: string;
    brand: string;
    campaignTitle: string;
    qualifyingOutcomeDefinition: string;
    question: string;
    asOf: string;
    decisionDeadline: string;
    budgetUsd: number;
    objective: string;
    successEvent: string;
    outcomeValueUsd: number | null;
    incentiveCostUsd: number | null;
    secondaryMetric: string;
    secondaryOperator: string;
    secondaryLimitPct: number;
  };
  decision: {
    decisionId: string;
    caseId: string;
    campaignId: string;
    versionNumber: number;
    parentDecisionId: string | null;
    status: LifecycleStatus;
    category: DecisionCategory;
    summary: string;
    rationale: string;
    allocations: Array<{ adId: string; scopeId: string; allocationUsd: number }>;
    unallocatedBudgetUsd: number;
    decisionMetrics: Array<Record<string, unknown>>;
    creativeRecommendations: Array<Record<string, unknown>>;
    comparisons: Array<Record<string, unknown>>;
    evidenceRefs: Array<{
      sourceId: string;
      sourceTable: string;
      detail: string;
      reportingPeriod: string | null;
    }>;
    snapshotHash: string;
    checks: ConstraintCheckView[];
    createdAt: string;
  };
  scopes: Array<{
    scopeId: string;
    country: string;
    region: string | null;
    audience: string;
    platform: string;
    channel: string;
    device: string | null;
    os: string | null;
    language: string | null;
    ageBand: string | null;
    eligible: boolean | null;
    maxSpendUsd: number | null;
  }>;
  creatives: CreativeAsset[];
  comparablePerformance: Array<{
    deliveryId: string;
    adId: string;
    scopeId: string;
    country: string;
    region: string | null;
    platform: string;
    channel: string;
    eligible: boolean | null;
    scopeMaxSpendUsd: number | null;
    adMaxSpendUsd: number | null;
    deliveryDate: string;
    impressions: number;
    clicks: number;
    spendUsd: number;
    outcomesCount: number | null;
    costPerOutcomeUsd: number | null;
    secondaryRatePct: number | null;
    secondaryNumerator: number | null;
    secondaryDenominator: number | null;
    secondaryStatus: "confirmed" | "pending" | "unavailable";
    secondarySettlesOn: string | null;
  }>;
  videoSegments: CampaignDetailResponse["videoSegments"];
  abTests: CampaignDetailResponse["abTests"];
  versions: Array<{
    decisionId: string;
    versionNumber: number;
    status: LifecycleStatus;
    unallocatedBudgetUsd: number;
    createdAt: string;
  }>;
  auditTrail: Array<{
    auditId: string;
    decisionId: string;
    versionNumber: number;
    fromStatus: string | null;
    toStatus: LifecycleStatus;
    actor: string;
    eventType: string;
    reasonCode: string | null;
    reasonText: string | null;
    createdAt: string;
  }>;
  actualOutcomes: Array<{
    outcomeId: string;
    decisionId: string;
    observedSpendUsd: number;
    qualifyingOutcomes: number;
    observedPrimaryValue: number | null;
    observedSecondaryPct: number | null;
    metSecondaryLimit: boolean | null;
    windowStart: string;
    windowEnd: string;
    notes: string | null;
    recordedAt: string;
  }>;
}

export interface EvidenceRecordItem {
  evidenceId: string;
  sourceId: string;
  sourceTable: string;
  caseId: string | null;
  campaignId: string;
  brand: string;
  creativeId: string | null;
  market: string | null;
  metric: string;
  valueDisplay: string;
  status: "confirmed" | "pending" | "unavailable";
  reportingPeriod: string;
  detail: string;
}

export interface HistoryEventItem {
  auditId: string;
  decisionId: string;
  caseId: string;
  campaignId: string;
  brand: string;
  versionNumber: number;
  fromStatus: string | null;
  toStatus: LifecycleStatus;
  actor: string;
  eventType: string;
  reasonCode: string | null;
  reasonText: string | null;
  summary: string;
  unallocatedBudgetUsd: number;
  createdAt: string;
  actualOutcome: {
    observedSpendUsd: number;
    qualifyingOutcomes: number;
    observedPrimaryValue: number | null;
    observedSecondaryPct: number | null;
    metSecondaryLimit: boolean | null;
    windowStart: string;
    windowEnd: string;
    notes: string | null;
  } | null;
}

export interface BudgetIntelligenceResponse {
  requestedVsAllocated: {
    totalRequestedUsd: number;
    recommendedSpendUsd: number;
    unallocatedReserveUsd: number;
    constrainedOrUnsupportedUsd: number;
    capLimitedReserveUsd: number;
  };
  byObjective: Array<{
    objective: string;
    requestCount: number;
    requestedUsd: number;
    allocatedUsd: number;
    unallocatedUsd: number;
  }>;
  hasValidTrend: boolean;
  budgetTrend: Array<{
    asOfDate: string;
    requestedUsd: number;
    allocatedUsd: number;
    unallocatedUsd: number;
    caseCount: number;
  }>;
  campaignRanking: CampaignListItem[];
}

export interface EvaluationResponse {
  totalCasesEvaluated: number;
  passedCases: number;
  failedCases: number;
  passRatePct: number;
  constraintViolationRatePct: number;
  budgetReconciliationErrors: number;
  evidenceCoveragePct: number;
  unsupportedRecommendationRatePct: number;
  abstentionQualityPct: number | null;
  evaluationPeriod: string;
  datasetVersion: string;
  modelVersion: string;
  lastEvaluatedAt: string;
  usageStats: {
    provider: string;
    modelName: string;
    requestsProcessed: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  cases: Array<{
    caseId: string;
    campaignId: string;
    brand: string;
    campaignTitle: string;
    category: DecisionCategory;
    status: LifecycleStatus;
    asOf: string;
    budgetUsd: number;
    allocatedUsd: number;
    unallocatedUsd: number;
    evidenceCount: number;
    passed: boolean;
    failures: string[];
  }>;
}

export interface SimulationPrediction {
  expectedOutcomes: number;
  outcomeLow: number;
  outcomeHigh: number;
  estimatedNetValueUsd: number | null;
  deltaOutcomesVsRecommended: number;
  baselineExpectedOutcomes: number;
  epistemicStatus: "modeled_estimate";
  disclaimer: string;
}

export interface ExportValidationResponse {
  validation: {
    valid: boolean;
    scope: string;
    rowCount: number;
    expectedRowCount: number;
    schemaColumns: string[];
    missingCaseIds: string[];
    duplicateCaseIds: string[];
    schemaErrors: string[];
    budgetReconciliationErrors: string[];
    constraintViolations: string[];
  };
  previewRows: Array<Record<string, string>>;
}
