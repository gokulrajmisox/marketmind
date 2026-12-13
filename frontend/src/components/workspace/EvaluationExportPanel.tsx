"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileCheck2,
  Filter,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { TactileButton } from "@/components/motion/TactileButton";
import { CategoryBadge, StatusBadge } from "@/components/StatusBadge";
import {
  getEvaluation,
  getExportDownloadUrl,
  isAbortError,
  runEvaluation,
  validateExport,
} from "@/lib/api";
import type { EvaluationResponse, ExportValidationResponse } from "@/lib/types";
import { formatInteger, formatPct, formatUsd } from "@/lib/utils";

type EvalScope = "scored" | "sample" | "all";
type VerdictFilter = "all" | "passed" | "failed";

export function EvaluationExportPanel({
  selectedCampaignId = "all",
  selectedClientLabel = "All Clients",
  onClearClientFilter,
}: {
  selectedCampaignId?: string;
  selectedClientLabel?: string;
  onClearClientFilter?: () => void;
}) {
  const [evalScope, setEvalScope] = useState<EvalScope>("scored");
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>("all");
  const [evaluation, setEvaluation] = useState<EvaluationResponse | null>(null);
  const [evalLoading, setEvalLoading] = useState(true);
  const [evalRunning, setEvalRunning] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [expandedCase, setExpandedCase] = useState<string | null>(null);

  const [exportScope, setExportScope] = useState<"scored" | "sample">("scored");
  const [exportValidation, setExportValidation] =
    useState<ExportValidationResponse | null>(null);
  const [exportLoading, setExportLoading] = useState(true);
  const [exportError, setExportError] = useState<string | null>(null);

  const evalReqIdRef = useRef(0);
  const exportReqIdRef = useRef(0);
  const evalAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const loadEvaluation = useCallback(() => {
    evalAbortRef.current?.abort();
    const controller = new AbortController();
    evalAbortRef.current = controller;
    const reqId = ++evalReqIdRef.current;

    setEvalLoading(true);
    setEvalError(null);

    getEvaluation(
      { scope: evalScope, verdict: verdictFilter },
      { signal: controller.signal },
    )
      .then((res) => {
        if (reqId !== evalReqIdRef.current) return;
        setEvaluation(res);
        setEvalError(null);
      })
      .catch((err) => {
        if (reqId !== evalReqIdRef.current || isAbortError(err)) return;
        setEvalError(err instanceof Error ? err.message : "Failed to load evaluation");
      })
      .finally(() => {
        if (reqId !== evalReqIdRef.current) return;
        setEvalLoading(false);
      });
  }, [evalScope, verdictFilter]);

  const loadExportValidation = useCallback(() => {
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    const reqId = ++exportReqIdRef.current;

    setExportLoading(true);
    setExportError(null);

    validateExport(exportScope, { signal: controller.signal })
      .then((res) => {
        if (reqId !== exportReqIdRef.current) return;
        setExportValidation(res);
        setExportError(null);
      })
      .catch((err) => {
        if (reqId !== exportReqIdRef.current || isAbortError(err)) return;
        setExportError(
          err instanceof Error ? err.message : "Failed to validate export output",
        );
      })
      .finally(() => {
        if (reqId !== exportReqIdRef.current) return;
        setExportLoading(false);
      });
  }, [exportScope]);

  useEffect(() => {
    loadEvaluation();
    return () => {
      evalAbortRef.current?.abort();
    };
  }, [loadEvaluation]);

  useEffect(() => {
    loadExportValidation();
    return () => {
      exportAbortRef.current?.abort();
    };
  }, [loadExportValidation]);

  const handleRunEvaluation = async () => {
    evalAbortRef.current?.abort();
    const controller = new AbortController();
    evalAbortRef.current = controller;
    const reqId = ++evalReqIdRef.current;

    setEvalRunning(true);
    setEvalError(null);
    try {
      const fresh = await runEvaluation(evalScope, { signal: controller.signal });
      if (reqId !== evalReqIdRef.current) return;
      if (verdictFilter === "all") {
        setEvaluation(fresh);
      } else {
        setEvaluation({
          ...fresh,
          cases: fresh.cases.filter((c) =>
            verdictFilter === "passed" ? c.passed : !c.passed,
          ),
        });
      }
      setEvalLoading(false);
    } catch (err) {
      if (reqId !== evalReqIdRef.current || isAbortError(err)) return;
      setEvalError(err instanceof Error ? err.message : "Evaluation run failed");
      setEvalLoading(false);
    } finally {
      if (reqId === evalReqIdRef.current) {
        setEvalRunning(false);
      }
    }
  };

  const isClientFiltered = selectedCampaignId !== "all";

  const filteredCases = useMemo(() => {
    if (!evaluation) return [];
    if (!isClientFiltered) return evaluation.cases;
    return evaluation.cases.filter((c) => c.campaignId === selectedCampaignId);
  }, [evaluation, isClientFiltered, selectedCampaignId]);

  return (
    <div className="space-y-8" data-testid="evaluation-export-panel">
      {/* SECTION 1: INDEPENDENT EVALUATION CENTER */}
      <section className="mm-surface rounded-lg overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--accent-dark)]" />
              <h2 className="text-base font-semibold">Independent Evaluation Center</h2>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Audits every recommendation against budget caps, secondary constraints, evidence coverage, and anti-hallucination rules.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <SlidingTabs<EvalScope>
              items={[
                { key: "scored", label: "Scored (500)" },
                { key: "sample", label: "Sample (37)" },
                { key: "all", label: "All (537)" },
              ]}
              value={evalScope}
              onChange={setEvalScope}
              ariaLabel="Evaluation dataset scope"
              layoutName="eval-scope-tabs"
            />
            <TactileButton
              variant="primary"
              busy={evalRunning}
              busyLabel="Running audit..."
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={handleRunEvaluation}
              data-testid="run-evaluation-btn"
            >
              Run Evaluation
            </TactileButton>
          </div>
        </div>

        {evalLoading && !evaluation ? (
          <div className="p-6 space-y-4" aria-busy="true" data-testid="evaluation-loading-skeleton">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-20 rounded-md bg-[var(--bg-secondary)]/70 animate-pulse" />
              ))}
            </div>
            <div className="h-40 rounded-md bg-[var(--bg-secondary)]/70 animate-pulse" />
          </div>
        ) : evalError && !evaluation ? (
          <div role="alert" className="p-6 space-y-3">
            <p className="text-sm font-medium text-[var(--danger)]">
              {evalError ?? "Unable to load evaluation metrics."}
            </p>
            <TactileButton
              variant="secondary"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={loadEvaluation}
            >
              Retry
            </TactileButton>
          </div>
        ) : evaluation ? (
          <div className="p-5 space-y-6" data-testid="evaluation-loaded-content">
            {evalError && (
              <div
                role="alert"
                className="rounded-md border border-[var(--danger)]/45 bg-[var(--danger)]/5 px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <span className="text-[var(--danger)] font-medium">{evalError}</span>
                <button
                  type="button"
                  onClick={loadEvaluation}
                  className="underline font-medium text-[var(--text-primary)]"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Run Metadata Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-[var(--bg-secondary)]/40 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span>
                  Period:{" "}
                  <strong className="font-mono text-[var(--text-primary)]">
                    {evaluation.evaluationPeriod}
                  </strong>
                </span>
                <span>
                  Dataset:{" "}
                  <strong className="font-mono text-[var(--text-primary)]">
                    {evaluation.datasetVersion}
                  </strong>
                </span>
                <span>
                  Engine:{" "}
                  <strong className="font-mono text-[var(--text-primary)]">
                    {evaluation.modelVersion}
                  </strong>
                </span>
              </div>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {evalLoading ? "Refreshing…" : `Audited ${new Date(evaluation.lastEvaluatedAt).toLocaleTimeString()}`}
              </span>
            </div>

            {/* Real Scorecard KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Evaluated</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {formatInteger(evaluation.totalCasesEvaluated)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">Total cases</p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Passed</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--success)]">
                  {formatInteger(evaluation.passedCases)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">
                  {formatPct(evaluation.passRatePct, 1)} pass rate
                </p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Failed</p>
                <p
                  className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                    evaluation.failedCases > 0 ? "text-[var(--danger)]" : ""
                  }`}
                >
                  {formatInteger(evaluation.failedCases)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">Audit exceptions</p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Constraint Viol.</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {formatPct(evaluation.constraintViolationRatePct, 2)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">Limit breaches</p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Reconciliation</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {formatInteger(evaluation.budgetReconciliationErrors)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">Budget math errors</p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Evidence Cov.</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {formatPct(evaluation.evidenceCoveragePct, 1)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">Cited records</p>
              </div>
              <div className="rounded-md border p-3.5 bg-[var(--bg-surface)]">
                <p className="text-[11px] text-[var(--text-muted)]">Abstention Qual.</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {evaluation.abstentionQualityPct === null
                    ? "N/A"
                    : formatPct(evaluation.abstentionQualityPct, 1)}
                </p>
                <p className="text-[10px] text-[var(--text-secondary)]">
                  Unsupported: {formatPct(evaluation.unsupportedRecommendationRatePct, 1)}
                </p>
              </div>
            </div>

            {/* Engine Usage Metadata */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] border-t pt-4">
              <span>
                Runtime Profile:{" "}
                <strong className="text-[var(--text-primary)]">
                  {evaluation.usageStats.provider}
                </strong>{" "}
                ({evaluation.usageStats.modelName})
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {formatInteger(evaluation.usageStats.requestsProcessed)} requests ·{" "}
                {formatInteger(evaluation.usageStats.totalTokens)} external LLM tokens ·{" "}
                {formatUsd(evaluation.usageStats.estimatedCostUsd, 2)} metered cost
              </span>
            </div>

            {/* Client Context Scope Transparency Banner */}
            {isClientFiltered && (
              <div className="rounded-md border border-[var(--accent-dark)]/35 bg-[var(--accent)]/12 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-[var(--text-primary)]">
                  <Filter className="h-3.5 w-3.5 text-[var(--accent-dark)] shrink-0" />
                  <span>
                    Scorecard reflects the full <strong>{evalScope}</strong> cohort ({evaluation.totalCasesEvaluated} cases).
                    Case list below is filtered to <strong>{selectedClientLabel}</strong> ({filteredCases.length} matching).
                  </span>
                </div>
                {onClearClientFilter && (
                  <button
                    type="button"
                    onClick={onClearClientFilter}
                    className="rounded-md border bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
                  >
                    Show all clients
                  </button>
                )}
              </div>
            )}

            {/* Case Filter & Inspection List */}
            <div className="space-y-3 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                  Case-Level Validation Audit ({filteredCases.length} shown)
                </h3>
                <SlidingTabs<VerdictFilter>
                  items={[
                    { key: "all", label: "All" },
                    { key: "passed", label: `Passed (${evaluation.passedCases})` },
                    { key: "failed", label: `Failed (${evaluation.failedCases})` },
                  ]}
                  value={verdictFilter}
                  onChange={setVerdictFilter}
                  ariaLabel="Filter evaluated cases by verdict"
                  layoutName="eval-verdict-filter"
                />
              </div>

              {filteredCases.length === 0 ? (
                <div className="rounded-md border border-dashed bg-[var(--bg-secondary)]/35 p-6 text-center space-y-3">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    No evaluated cases match the active filters.
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                    {isClientFiltered
                      ? `${selectedClientLabel} has no cases in the "${evalScope}" cohort matching the "${verdictFilter}" verdict filter. Try switching to All (537) or clearing the client filter.`
                      : "No cases match the current verdict filter."}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {evalScope !== "all" && (
                      <button
                        type="button"
                        onClick={() => setEvalScope("all")}
                        className="rounded-md border bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
                      >
                        Switch to All (537)
                      </button>
                    )}
                    {verdictFilter !== "all" && (
                      <button
                        type="button"
                        onClick={() => setVerdictFilter("all")}
                        className="rounded-md border bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
                      >
                        Show all verdicts
                      </button>
                    )}
                    {isClientFiltered && onClearClientFilter && (
                      <button
                        type="button"
                        onClick={onClearClientFilter}
                        className="rounded-md bg-[var(--text-primary)] px-3 py-1.5 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90"
                      >
                        Show all clients
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="divide-y rounded-md border">
                  {filteredCases.slice(0, 40).map((item) => {
                    const open = expandedCase === item.caseId;
                    return (
                      <div key={item.caseId} className="bg-[var(--bg-surface)]">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                            {item.passed ? (
                              <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0" />
                            ) : (
                              <XCircle className="h-4 w-4 text-[var(--danger)] shrink-0" />
                            )}
                            <span className="font-mono font-semibold">{item.caseId}</span>
                            <span className="font-medium text-[var(--text-primary)] truncate">
                              {item.brand}
                            </span>
                            <CategoryBadge category={item.category} />
                            <StatusBadge tone={item.passed ? "success" : "danger"}>
                              {item.passed ? "Passed" : "Failed"}
                            </StatusBadge>
                          </div>

                          <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                            <span>
                              Alloc {formatUsd(item.allocatedUsd)} / {formatUsd(item.budgetUsd)}
                            </span>
                            <span className="text-[var(--text-muted)]">
                              {item.evidenceCount} evidence refs
                            </span>
                            <TransitionLink
                              href={`/recommendations/${item.caseId}`}
                              className="text-xs font-sans font-medium text-[var(--text-primary)] hover:underline"
                            >
                              Inspect
                            </TransitionLink>
                            <button
                              type="button"
                              onClick={() => setExpandedCase(open ? null : item.caseId)}
                              aria-expanded={open}
                              aria-label={`Toggle audit details for ${item.caseId}`}
                              className="rounded p-1 hover:bg-[var(--bg-secondary)]"
                            >
                              {open ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        {open && (
                          <div className="border-t bg-[var(--bg-secondary)]/35 px-4 py-3 text-xs space-y-1.5">
                            <p className="font-medium text-[var(--text-primary)]">
                              Campaign: {item.campaignTitle} (cutoff {item.asOf})
                            </p>
                            {item.failures.length === 0 ? (
                              <p className="text-[var(--success)]">
                                Passed budget reconciliation, schema compliance, secondary constraints, and evidence grounding checks.
                              </p>
                            ) : (
                              <ul className="list-disc pl-5 text-[var(--danger)] space-y-1">
                                {item.failures.map((f, idx) => (
                                  <li key={idx}>{f}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {/* SECTION 2: EXPORT CENTER */}
      <section className="mm-surface rounded-lg overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <FileCheck2 className="h-4 w-4 text-[var(--accent-dark)]" />
              <h2 className="text-base font-semibold">Export Center & Output Contract Gate</h2>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Validates the official challenge CSV schema, IDs, budget reconciliation, and constraints before generating downloads.
            </p>
          </div>

          <SlidingTabs<"scored" | "sample">
            items={[
              { key: "scored", label: "Official Scored (500)" },
              { key: "sample", label: "Sample Cohort (37)" },
            ]}
            value={exportScope}
            onChange={setExportScope}
            ariaLabel="Export dataset scope"
            layoutName="export-scope-tabs"
          />
        </div>

        {exportLoading && !exportValidation ? (
          <div className="p-6" aria-busy="true">
            <div className="h-36 rounded-md bg-[var(--bg-secondary)]/70 animate-pulse" />
          </div>
        ) : exportError && !exportValidation ? (
          <div role="alert" className="p-6 space-y-3">
            <p className="text-sm font-medium text-[var(--danger)]">
              {exportError ?? "Failed to validate export output."}
            </p>
            <TactileButton
              variant="secondary"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={loadExportValidation}
            >
              Re-validate Export
            </TactileButton>
          </div>
        ) : exportValidation ? (
          <div className="p-5 space-y-5">
            {/* Validation Banner */}
            <div
              data-testid="export-validation-status"
              className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3 ${
                exportValidation.validation.valid
                  ? "border-[var(--success)]/45 bg-[var(--success)]/10"
                  : "border-[var(--danger)]/50 bg-[var(--danger)]/10"
              }`}
            >
              <div className="flex items-center gap-2.5">
                {exportValidation.validation.valid ? (
                  <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-[var(--danger)] shrink-0" />
                )}
                <div className="text-xs">
                  <p className="font-semibold text-[var(--text-primary)]">
                    {exportValidation.validation.valid
                      ? "Output Schema & Integrity Checks Passed"
                      : "Validation Errors Detected — Fix Before Submission"}
                  </p>
                  <p className="text-[var(--text-secondary)]">
                    {exportValidation.validation.rowCount} /{" "}
                    {exportValidation.validation.expectedRowCount} rows verified across{" "}
                    {exportValidation.validation.schemaColumns.length} official columns.
                  </p>
                </div>
              </div>
              <StatusBadge tone={exportValidation.validation.valid ? "success" : "danger"}>
                {exportValidation.validation.valid ? "Ready to Export" : "Blocked"}
              </StatusBadge>
            </div>

            {/* Pre-flight Check Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
              <div className="rounded-md border p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Schema Errors</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {exportValidation.validation.schemaErrors.length}
                </p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Missing IDs</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {exportValidation.validation.missingCaseIds.length}
                </p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Duplicate IDs</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {exportValidation.validation.duplicateCaseIds.length}
                </p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Reconciliation</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {exportValidation.validation.budgetReconciliationErrors.length} errors
                </p>
              </div>
              <div className="rounded-md border p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Constraints</p>
                <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {exportValidation.validation.constraintViolations.length} violations
                </p>
              </div>
            </div>

            {!exportValidation.validation.valid && (
              <div className="rounded-md border border-[var(--danger)]/40 bg-[var(--danger)]/5 p-3 text-xs text-[var(--danger)] space-y-1">
                <p className="font-semibold inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Validation Failures
                </p>
                {[
                  ...exportValidation.validation.schemaErrors,
                  ...exportValidation.validation.budgetReconciliationErrors,
                  ...exportValidation.validation.constraintViolations,
                ]
                  .slice(0, 6)
                  .map((err, i) => (
                    <p key={i} className="font-mono text-[11px]">
                      {err}
                    </p>
                  ))}
              </div>
            )}

            {/* Downloadable Artifacts */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              {(
                [
                  {
                    kind: "results_csv",
                    title: "Official Results CSV",
                    subtitle: "Challenge output.csv contract",
                    requiresValid: true,
                  },
                  {
                    kind: "evaluation_report",
                    title: "Evaluation Report",
                    subtitle: "Markdown scorecard & rates",
                    requiresValid: false,
                  },
                  {
                    kind: "decision_audit",
                    title: "Decision Audit Report",
                    subtitle: "JSON log with persisted state",
                    requiresValid: false,
                  },
                  {
                    kind: "usage_report",
                    title: "Usage Report",
                    subtitle: "Provider, tokens & cost log",
                    requiresValid: false,
                  },
                ] as const
              ).map((item) => {
                const blocked = item.requiresValid && !exportValidation.validation.valid;
                const href = getExportDownloadUrl(item.kind, exportScope);
                return (
                  <a
                    key={item.kind}
                    href={blocked ? undefined : href}
                    download
                    aria-disabled={blocked}
                    data-testid={`download-${item.kind}`}
                    className={`flex items-center justify-between gap-3 rounded-md border p-3.5 text-left transition-colors ${
                      blocked
                        ? "opacity-50 pointer-events-none bg-[var(--bg-secondary)]/30"
                        : "bg-[var(--bg-surface)] hover:bg-[var(--bg-secondary)]/60 hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] truncate">
                        {item.subtitle}
                      </p>
                    </div>
                    <Download className="h-4 w-4 shrink-0 text-[var(--accent-dark)]" />
                  </a>
                );
              })}
            </div>

            {/* Preview of Verified Rows */}
            {exportValidation.previewRows.length > 0 && (
              <div className="space-y-2 border-t pt-4">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Validated CSV Output Sample (First {exportValidation.previewRows.length} Rows)
                </p>
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="border-b bg-[var(--bg-secondary)]/50 text-[var(--text-muted)]">
                      <tr>
                        <th className="px-3 py-2">case_id</th>
                        <th className="px-3 py-2">allocations_json</th>
                        <th className="px-3 py-2 text-right">unallocated</th>
                        <th className="px-3 py-2">evidence_refs</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {exportValidation.previewRows.map((row) => (
                        <tr key={row.case_id}>
                          <td className="px-3 py-2 font-semibold">{row.case_id}</td>
                          <td className="px-3 py-2 max-w-[260px] truncate text-[var(--text-secondary)]">
                            {row.allocations_json}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {row.unallocated_budget_usd}
                          </td>
                          <td className="px-3 py-2 max-w-[240px] truncate text-[var(--text-secondary)]">
                            {row.evidence_refs_json}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
