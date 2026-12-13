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

export interface FetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const timeoutMs = init?.timeoutMs ?? 25_000;
  const controller = new AbortController();
  let timedOut = false;

  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer =
    typeof window !== "undefined" && timeoutMs > 0
      ? window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });

    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (!res.ok) {
          throw new Error(`Request failed (${res.status})`);
        }
        throw new Error("Received an unexpected non-JSON response from the server.");
      }
    }

    if (!res.ok) {
      const errMsg =
        data && typeof data === "object" && "error" in data && typeof (data as { error?: unknown }).error === "string"
          ? (data as { error: string }).error
          : `Request failed (${res.status})`;
      throw new Error(errMsg);
    }

    return data as T;
  } catch (err) {
    if (timedOut) {
      throw new Error("Request timed out while waiting for MarketMind API. Please retry.");
    }
    throw err;
  } finally {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function getHealth(options?: FetchOptions): Promise<HealthResponse> {
  return fetchJson<HealthResponse>("/api/v1/health", {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 12_000,
  });
}

export function getOverview(
  campaignId?: string,
  options?: FetchOptions,
): Promise<OverviewResponse> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<OverviewResponse>(`/api/v1/overview${qs}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
}

export function getCampaigns(
  campaignId?: string,
  options?: FetchOptions,
): Promise<{ campaigns: CampaignListItem[] }> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<{ campaigns: CampaignListItem[] }>(`/api/v1/campaigns${qs}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
}

export function getBudgetIntelligence(
  campaignId?: string,
  options?: FetchOptions,
): Promise<BudgetIntelligenceResponse> {
  const qs =
    campaignId && campaignId !== "all"
      ? `?campaignId=${encodeURIComponent(campaignId)}`
      : "";
  return fetchJson<BudgetIntelligenceResponse>(`/api/v1/budget-intelligence${qs}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
}

export function getCampaignDetail(
  id: string,
  options?: FetchOptions,
): Promise<CampaignDetailResponse> {
  return fetchJson<CampaignDetailResponse>(`/api/v1/campaigns/${encodeURIComponent(id)}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
}

export function getDecisions(
  params?: {
    status?: string;
    category?: string;
    campaignId?: string;
    split?: string;
    q?: string;
    limit?: number;
  },
  options?: FetchOptions,
): Promise<{ decisions: DecisionListItem[] }> {
  const sp = new URLSearchParams();
  if (params?.status) sp.set("status", params.status);
  if (params?.category) sp.set("category", params.category);
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.split) sp.set("split", params.split);
  if (params?.q) sp.set("q", params.q);
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return fetchJson<{ decisions: DecisionListItem[] }>(
    `/api/v1/decisions${qs ? `?${qs}` : ""}`,
    {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
  );
}

export function getDecisionDetail(
  caseId: string,
  options?: FetchOptions,
): Promise<DecisionDetailResponse> {
  return fetchJson<DecisionDetailResponse>(`/api/v1/decisions/${encodeURIComponent(caseId)}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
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

export function getBudgetPlanner(caseId?: string, options?: FetchOptions) {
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
  }>(`/api/v1/budget-planner${qs}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });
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

export function getEvidence(
  params?: {
    campaignId?: string;
    sourceTable?: string;
    q?: string;
    limit?: number;
  },
  options?: FetchOptions,
): Promise<{ evidence: EvidenceRecordItem[] }> {
  const sp = new URLSearchParams();
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.sourceTable) sp.set("sourceTable", params.sourceTable);
  if (params?.q) sp.set("q", params.q);
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return fetchJson<{ evidence: EvidenceRecordItem[] }>(
    `/api/v1/evidence${qs ? `?${qs}` : ""}`,
    {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
  );
}

export function getHistory(
  params?: {
    campaignId?: string;
    status?: string;
    date?: string;
  },
  options?: FetchOptions,
): Promise<{ history: HistoryEventItem[] }> {
  const sp = new URLSearchParams();
  if (params?.campaignId) sp.set("campaignId", params.campaignId);
  if (params?.status) sp.set("status", params.status);
  if (params?.date) sp.set("date", params.date);
  const qs = sp.toString();
  return fetchJson<{ history: HistoryEventItem[] }>(
    `/api/v1/history${qs ? `?${qs}` : ""}`,
    {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    },
  );
}

export function getEvaluation(
  params?: {
    scope?: "scored" | "sample" | "all";
    verdict?: "all" | "passed" | "failed";
  },
  options?: FetchOptions,
): Promise<EvaluationResponse> {
  const sp = new URLSearchParams();
  if (params?.scope) sp.set("scope", params.scope);
  if (params?.verdict) sp.set("verdict", params.verdict);
  const qs = sp.toString();
  return fetchJson<EvaluationResponse>(`/api/v1/evaluation${qs ? `?${qs}` : ""}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 30_000,
  });
}

export function runEvaluation(
  scope: "scored" | "sample" | "all" = "scored",
  options?: FetchOptions,
): Promise<EvaluationResponse> {
  return fetchJson<EvaluationResponse>("/api/v1/evaluation/run", {
    method: "POST",
    body: JSON.stringify({ scope }),
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 35_000,
  });
}

export function validateExport(
  scope: "scored" | "sample" = "scored",
  options?: FetchOptions,
): Promise<ExportValidationResponse> {
  return fetchJson<ExportValidationResponse>(
    `/api/v1/export/validate?scope=${encodeURIComponent(scope)}`,
    {
      signal: options?.signal,
      timeoutMs: options?.timeoutMs ?? 30_000,
    },
  );
}

export function getExportDownloadUrl(
  kind: "results_csv" | "evaluation_report" | "decision_audit" | "usage_report",
  scope: "scored" | "sample" = "scored",
): string {
  return `/api/v1/export/download?kind=${encodeURIComponent(kind)}&scope=${encodeURIComponent(scope)}`;
}
