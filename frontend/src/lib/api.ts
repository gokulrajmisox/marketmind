import type {
  BudgetIntelligenceResponse,
  CampaignDetailResponse,
  CampaignListItem,
  ConstraintCheckView,
  DecisionDetailResponse,
  DecisionListItem,
  EvaluationResponse,
  EvidenceRecordItem,
  ExportValidationResponse,
  HealthResponse,
  HistoryEventItem,
  OverviewResponse,
} from "./types";

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function getHealth(): Promise<HealthResponse> {
  return fetchJson<HealthResponse>("/api/v1/health");
}

export function getOverview(campaignId?: string): Promise<OverviewResponse> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<OverviewResponse>(`/api/v1/overview${qs}`);
}

export function getCampaigns(campaignId?: string): Promise<{ campaigns: CampaignListItem[] }> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<{ campaigns: CampaignListItem[] }>(`/api/v1/campaigns${qs}`);
}

export function getBudgetIntelligence(
  campaignId?: string,
): Promise<BudgetIntelligenceResponse> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<BudgetIntelligenceResponse>(`/api/v1/budget-intelligence${qs}`);
}

export function getCampaignDetail(id: string): Promise<CampaignDetailResponse> {
  return fetchJson<CampaignDetailResponse>(`/api/v1/campaigns/${encodeURIComponent(id)}`);
}

export function getDecisions(params?: {
  status?: string;
  category?: string;
  campaignId?: string;
  split?: string;
  q?: string;
  limit?: number;
}): Promise<{ decisions: DecisionListItem[] }> {
  const sp = new URLSearchParams();
  if (params?.status) sp.set("status", params.status);
  if (params?.category) sp.set("category", params.category);
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.split) sp.set("split", params.split);
  if (params?.q) sp.set("q", params.q);
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return fetchJson<{ decisions: DecisionListItem[] }>(`/api/v1/decisions${qs ? `?${qs}` : ""}`);
}

export function getDecisionDetail(caseId: string): Promise<DecisionDetailResponse> {
  return fetchJson<DecisionDetailResponse>(`/api/v1/decisions/${encodeURIComponent(caseId)}`);
}

export function reviewDecision(
  caseId: string,
  payload: {
    action: "approved" | "rejected" | "modified";
    reasonCode?: string;
    reasonText?: string;
    reviewer?: string;
    allocations?: Array<{ adId: string; scopeId: string; allocationUsd: number }>;
  },
) {
  return fetchJson<{ ok: boolean; decision: DecisionDetailResponse["decision"] }>(
    `/api/v1/decisions/${encodeURIComponent(caseId)}/review`,
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function implementDecision(caseId: string) {
  return fetchJson<{ ok: boolean; decision: DecisionDetailResponse["decision"] }>(
    `/api/v1/decisions/${encodeURIComponent(caseId)}/implement`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export function recordDecisionOutcome(
  caseId: string,
  payload: {
    observedSpendUsd: number;
    qualifyingOutcomes: number;
    observedPrimaryValue?: number | null;
    observedSecondaryPct?: number | null;
    windowStart?: string;
    windowEnd?: string;
    notes?: string;
  },
) {
  return fetchJson<{ ok: boolean; outcomeId: string }>(
    `/api/v1/decisions/${encodeURIComponent(caseId)}/outcome`,
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function getBudgetPlanner(caseId?: string) {
  const qs = caseId ? `?caseId=${encodeURIComponent(caseId)}` : "";
  return fetchJson<{
    activeCaseId: string;
    cases: Array<{
      caseId: string;
      campaignId: string;
      brand: string;
      budgetUsd: number;
      objective: string;
      secondaryMetric: string;
      secondaryOperator: string;
      secondaryLimitPct: number;
      asOfDate: string;
      status: string;
      recommendedAllocations: Array<{ adId: string; scopeId: string; allocationUsd: number }>;
      unallocatedBudgetUsd: number;
    }>;
    activeDetail: {
      request: DecisionDetailResponse["request"];
      decision: DecisionDetailResponse["decision"];
      scopes: DecisionDetailResponse["scopes"];
      creatives: DecisionDetailResponse["creatives"];
      adLimits: CampaignDetailResponse["adLimits"];
    } | null;
    scenarios: Array<{
      scenarioId: string;
      caseId: string;
      name: string;
      scenarioKind: string;
      allocations: Array<{ adId: string; scopeId: string; allocationUsd: number }>;
      unallocatedBudgetUsd: number;
      notes: string | null;
      createdAt: string;
    }>;
  }>(`/api/v1/budget-planner${qs}`);
}

export function validateBudgetScenario(payload: {
  caseId: string;
  allocations: Array<{ adId: string; scopeId: string; allocationUsd: number }>;
  saveScenarioName?: string;
  notes?: string;
}) {
  return fetchJson<{
    valid: boolean;
    totalAllocatedUsd: number;
    unallocatedBudgetUsd: number;
    checks: ConstraintCheckView[];
    simulation?: import("./types").SimulationPrediction;
  }>("/api/v1/budget-planner/validate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getEvidence(params?: {
  campaignId?: string;
  sourceTable?: string;
  q?: string;
  limit?: number;
}): Promise<{ evidence: EvidenceRecordItem[] }> {
  const sp = new URLSearchParams();
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.sourceTable) sp.set("sourceTable", params.sourceTable);
  if (params?.q) sp.set("q", params.q);
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return fetchJson<{ evidence: EvidenceRecordItem[] }>(`/api/v1/evidence${qs ? `?${qs}` : ""}`);
}

export function getHistory(params?: {
  campaignId?: string;
  status?: string;
  date?: string;
}): Promise<{ history: HistoryEventItem[] }> {
  const sp = new URLSearchParams();
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.status) sp.set("status", params.status);
  if (params?.date) sp.set("date", params.date);
  const qs = sp.toString();
  return fetchJson<{ history: HistoryEventItem[] }>(`/api/v1/history${qs ? `?${qs}` : ""}`);
}

export function getEvaluation(params?: {
  scope?: "scored" | "sample" | "all";
  verdict?: "all" | "passed" | "failed";
}): Promise<EvaluationResponse> {
  const sp = new URLSearchParams();
  if (params?.scope) sp.set("scope", params.scope);
  if (params?.verdict) sp.set("verdict", params.verdict);
  const qs = sp.toString();
  return fetchJson<EvaluationResponse>(`/api/v1/evaluation${qs ? `?${qs}` : ""}`);
}

export function runEvaluation(scope: "scored" | "sample" | "all" = "scored"): Promise<EvaluationResponse> {
  return fetchJson<EvaluationResponse>("/api/v1/evaluation/run", {
    method: "POST",
    body: JSON.stringify({ scope }),
  });
}

export function validateExport(
  scope: "scored" | "sample" = "scored",
): Promise<ExportValidationResponse> {
  return fetchJson<ExportValidationResponse>(
    `/api/v1/export/validate?scope=${encodeURIComponent(scope)}`,
  );
}

export function getExportDownloadUrl(
  kind: "results_csv" | "evaluation_report" | "decision_audit" | "usage_report",
  scope: "scored" | "sample" = "scored",
): string {
  return `/api/v1/export/download?kind=${encodeURIComponent(kind)}&scope=${encodeURIComponent(scope)}`;
}
