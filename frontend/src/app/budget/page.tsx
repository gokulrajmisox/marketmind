"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { AlertTriangle, CheckCircle2, RotateCcw, Save, ShieldAlert } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { StatusBadge } from "@/components/StatusBadge";
import { getBudgetPlanner, validateBudgetScenario } from "@/lib/api";
import type { ConstraintCheckView, SimulationPrediction } from "@/lib/types";
import { formatUsd } from "@/lib/utils";

type PlannerData = Awaited<ReturnType<typeof getBudgetPlanner>>;

export default function BudgetPlannerPage() {
  const [data, setData] = useState<PlannerData | null>(null);
  const [caseId, setCaseId] = useState<string>("");
  const [allocs, setAllocs] = useState<Array<{ adId: string; scopeId: string; allocationUsd: number }>>(
    [],
  );
  const [checks, setChecks] = useState<ConstraintCheckView[]>([]);
  const [simulation, setSimulation] = useState<SimulationPrediction | null>(null);
  const [valid, setValid] = useState(true);
  const [loading, setLoading] = useState(true);
  const [scenarioName, setScenarioName] = useState("");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPlanner = (selectedCaseId?: string) => {
    setLoading(true);
    setError(null);
    getBudgetPlanner(selectedCaseId)
      .then((res) => {
        setData(res);
        setCaseId(res.activeCaseId);
        const recAllocs = res.activeDetail?.decision.allocations ?? [];
        setAllocs(recAllocs);
        setChecks(res.activeDetail?.decision.checks ?? []);
        setValid(
          (res.activeDetail?.decision.checks ?? []).every((c) => c.passed !== false),
        );
        if (res.activeCaseId) {
          void validateBudgetScenario({
            caseId: res.activeCaseId,
            allocations: recAllocs,
          })
            .then((v) => setSimulation(v.simulation ?? null))
            .catch(() => {});
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load budget planner"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPlanner();
  }, []);

  const activeReq = data?.activeDetail?.request;
  const activeDec = data?.activeDetail?.decision;
  const scopes = data?.activeDetail?.scopes ?? [];
  const creatives = data?.activeDetail?.creatives ?? [];
  const adLimits = data?.activeDetail?.adLimits ?? [];

  const totalAllocated = useMemo(
    () => allocs.reduce((s, a) => s + a.allocationUsd, 0),
    [allocs],
  );
  const budgetUsd = activeReq?.budgetUsd ?? 0;
  const unallocatedUsd = Math.max(0, budgetUsd - totalAllocated);

  const handleUpdateAmount = async (adId: string, scopeId: string, amount: number) => {
    const clean = Math.max(0, Math.round(amount * 100) / 100);
    const next = allocs.filter((a) => !(a.adId === adId && a.scopeId === scopeId));
    if (clean > 0) next.push({ adId, scopeId, allocationUsd: clean });
    setAllocs(next);
    setSaveMessage(null);
    try {
      const valRes = await validateBudgetScenario({ caseId, allocations: next });
      setChecks(valRes.checks);
      setValid(valRes.valid);
      setSimulation(valRes.simulation ?? null);
    } catch {
      // ignore transient input errors
    }
  };

  const handleSaveScenario = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !scenarioName.trim()) return;
    try {
      const res = await validateBudgetScenario({
        caseId,
        allocations: allocs,
        saveScenarioName: scenarioName.trim(),
      });
      if (res.valid) {
        setScenarioName("");
        setSaveMessage("Hypothetical scenario saved.");
        loadPlanner(caseId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save scenario");
    }
  };

  const candidatePairs = useMemo(() => {
    const pairs: Array<{ adId: string; scopeId: string }> = [];
    for (const sc of scopes) {
      for (const cr of creatives) {
        pairs.push({ adId: cr.adId, scopeId: sc.scopeId });
      }
    }
    return pairs.slice(0, 12);
  }, [scopes, creatives]);

  return (
    <AppShell
      title="Budget Planner"
      subtitle="Compare recommended allocations against hypothetical scenarios with live guardrail validation."
      actions={
        data && (
          <select
            value={caseId}
            aria-label="Select campaign decision case"
            onChange={(e) => loadPlanner(e.target.value)}
            className="rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium"
          >
            {data.cases.map((c) => (
              <option key={c.caseId} value={c.caseId}>
                {c.brand} · {c.caseId} ({formatUsd(c.budgetUsd)})
              </option>
            ))}
          </select>
        )
      }
    >
      {loading && <div className="mm-surface rounded-lg h-96 animate-pulse bg-[var(--bg-secondary)]/70" />}
      {!loading && error && <div className="mm-surface rounded-lg p-6 text-sm text-[var(--danger)]">{error}</div>}

      {!loading && data && activeReq && activeDec && (
        <div className="space-y-8">
          {/* Epistemic Clarity Legend */}
          <div className="mm-surface-muted rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="success">Confirmed Outcome</StatusBadge>
              <StatusBadge tone="neutral">Historical Observation</StatusBadge>
              <StatusBadge tone="accent">Model Estimate</StatusBadge>
              <StatusBadge tone="warning">Hypothetical Scenario</StatusBadge>
            </div>
            <span className="text-[var(--text-secondary)]">
              Projected allocations never guarantee future performance or bypass hard limits.
            </span>
          </div>

          {/* Side-by-side Scenario Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="mm-surface rounded-lg p-5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--text-secondary)]">Current Baseline</span>
                <StatusBadge tone="neutral">Historical</StatusBadge>
              </div>
              <p className="font-mono text-2xl font-medium">$0</p>
              <p className="text-xs text-[var(--text-muted)]">
                Uncommitted request budget of {formatUsd(budgetUsd)}
              </p>
            </div>

            <div className="mm-surface rounded-lg p-5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--text-secondary)]">Proposed Plan</span>
                <StatusBadge tone="accent">Model Estimate</StatusBadge>
              </div>
              <p className="font-mono text-2xl font-medium text-[var(--accent-dark)]">
                {formatUsd(Math.max(0, budgetUsd - activeDec.unallocatedBudgetUsd))}
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                {formatUsd(activeDec.unallocatedBudgetUsd)} held unallocated
              </p>
            </div>

            <div className="mm-surface rounded-lg p-5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--text-secondary)]">Custom Scenario</span>
                <StatusBadge tone={valid ? "warning" : "danger"}>
                  {valid ? "Hypothetical" : "Constraint Blocked"}
                </StatusBadge>
              </div>
              <p className="font-mono text-2xl font-medium">{formatUsd(totalAllocated)}</p>
              <p className="text-xs text-[var(--text-muted)]">
                Remaining unallocated: {formatUsd(unallocatedUsd)}
              </p>
            </div>
          </div>

          {/* Animated Allocation Bar */}
          <div className="mm-surface rounded-lg p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium">
                {activeReq.brand} · {activeReq.campaignTitle} ({activeReq.caseId})
              </span>
              <span className="font-mono text-[var(--text-muted)]">
                Guardrail: {activeReq.secondaryMetric} {activeReq.secondaryOperator}{" "}
                {activeReq.secondaryLimitPct}%
              </span>
            </div>
            <div className="h-4 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden flex">
              {allocs.map((a, idx) => {
                const pct = budgetUsd > 0 ? Math.min(100, (a.allocationUsd / budgetUsd) * 100) : 0;
                const bg = idx % 2 === 0 ? "#668B4D" : "#A8C987";
                return (
                  <motion.div
                    key={`${a.adId}-${a.scopeId}`}
                    layout
                    transition={{ type: "spring", stiffness: 260, damping: 28 }}
                    style={{ width: `${pct}%`, backgroundColor: bg }}
                    className="h-full border-r border-[var(--bg-primary)]"
                    title={`${a.adId} (${a.scopeId}): ${formatUsd(a.allocationUsd)}`}
                  />
                );
              })}
            </div>
            <div className="flex flex-wrap justify-between gap-2 font-mono text-xs text-[var(--text-secondary)]">
              <span>Allocated: {formatUsd(totalAllocated)}</span>
              <span>Unallocated Reserve: {formatUsd(unallocatedUsd)}</span>
            </div>
          </div>

          {/* Interactive Allocation Controls + Guardrail Validator */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-7 mm-surface rounded-lg p-6 space-y-4">
              <div className="flex items-center justify-between border-b pb-3">
                <h2 className="text-sm font-semibold">Placement &amp; Creative Allocations</h2>
                <button
                  type="button"
                  onClick={() => {
                    const rec = activeDec.allocations;
                    setAllocs(rec);
                    void validateBudgetScenario({ caseId, allocations: rec }).then((r) => {
                      setChecks(r.checks);
                      setValid(r.valid);
                      setSimulation(r.simulation ?? null);
                    });
                  }}
                  className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Reset to Proposed
                </button>
              </div>

              <div className="space-y-3">
                {candidatePairs.map(({ adId, scopeId }) => {
                  const sc = scopes.find((s) => s.scopeId === scopeId);
                  const lim = adLimits.find((l) => l.adId === adId && l.scopeId === scopeId);
                  const current = allocs.find((a) => a.adId === adId && a.scopeId === scopeId)?.allocationUsd ?? 0;
                  const maxAllowed = Math.min(
                    budgetUsd,
                    sc?.maxSpendUsd ?? budgetUsd,
                    lim?.maxSpendUsd ?? budgetUsd,
                  );

                  return (
                    <div
                      key={`${adId}-${scopeId}`}
                      className="rounded-md border p-3.5 bg-[var(--bg-secondary)]/30 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-mono font-medium">{adId}</span> ·{" "}
                          <span>{sc?.region ?? sc?.country ?? scopeId}</span>
                          <span className="ml-2 font-mono text-[11px] text-[var(--text-muted)]">
                            {sc?.channel} ({scopeId})
                          </span>
                        </div>
                        {sc?.eligible === false ? (
                          <StatusBadge tone="danger">Ineligible Scope</StatusBadge>
                        ) : (
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            Max cap: {formatUsd(maxAllowed)}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-4">
                        <input
                          type="range"
                          min={0}
                          max={Math.max(10, budgetUsd)}
                          step={1}
                          disabled={sc?.eligible === false}
                          value={current}
                          aria-label={`Allocation for ${adId} in ${scopeId}`}
                          onChange={(e) => void handleUpdateAmount(adId, scopeId, Number(e.target.value))}
                          className="flex-1 accent-[var(--accent-dark)]"
                        />
                        <input
                          type="number"
                          min={0}
                          max={budgetUsd}
                          disabled={sc?.eligible === false}
                          value={current}
                          onChange={(e) => void handleUpdateAmount(adId, scopeId, Number(e.target.value))}
                          className="w-24 rounded border bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-xs text-right"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="lg:col-span-5 space-y-6">
              {simulation && (
                <div
                  data-testid="counterfactual-simulation-card"
                  className="mm-surface rounded-lg p-6 space-y-3"
                >
                  <div className="flex items-center justify-between border-b pb-3">
                    <h2 className="text-sm font-semibold">Counterfactual Simulation</h2>
                    <StatusBadge tone="accent">Modeled Estimate</StatusBadge>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/35">
                      <p className="text-[11px] text-[var(--text-muted)]">Expected Outcomes</p>
                      <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                        {simulation.expectedOutcomes.toFixed(1)}
                      </p>
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        Range: {simulation.outcomeLow.toFixed(1)} – {simulation.outcomeHigh.toFixed(1)}
                      </p>
                    </div>
                    <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/35">
                      <p className="text-[11px] text-[var(--text-muted)]">Delta vs. Recommended</p>
                      <p
                        className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                          simulation.deltaOutcomesVsRecommended >= 0
                            ? "text-[var(--success)]"
                            : "text-[var(--warning)]"
                        }`}
                      >
                        {simulation.deltaOutcomesVsRecommended >= 0 ? "+" : ""}
                        {simulation.deltaOutcomesVsRecommended.toFixed(1)}
                      </p>
                      <p className="text-[10px] text-[var(--text-secondary)]">
                        {simulation.estimatedNetValueUsd !== null
                          ? `Net Value: ${formatUsd(simulation.estimatedNetValueUsd)}`
                          : "Baseline: " + simulation.baselineExpectedOutcomes.toFixed(1)}
                      </p>
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">{simulation.disclaimer}</p>
                </div>
              )}

              <div className="mm-surface rounded-lg p-6 space-y-4">
                <div className="flex items-center justify-between border-b pb-3">
                  <h2 className="text-sm font-semibold">Hard Constraint Guardrails</h2>
                  <StatusBadge tone={valid ? "success" : "danger"}>
                    {valid ? "Compliant" : "Blocked"}
                  </StatusBadge>
                </div>

                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {checks.map((c, idx) => (
                    <div
                      key={`${c.constraintName}-${idx}`}
                      className="flex items-start gap-2 rounded border p-2.5 text-xs"
                    >
                      {c.passed === true ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0 mt-0.5" />
                      ) : c.passed === false ? (
                        <ShieldAlert className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" />
                      )}
                      <span>{c.detail}</span>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleSaveScenario} className="border-t pt-4 space-y-3">
                  <label htmlFor="scenario-name" className="text-xs font-medium block">
                    Save Hypothetical Scenario
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="scenario-name"
                      type="text"
                      value={scenarioName}
                      onChange={(e) => setScenarioName(e.target.value)}
                      placeholder="e.g., Conservative Q3 cap test"
                      className="flex-1 rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={!valid || !scenarioName.trim()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-3.5 py-2 text-xs font-medium text-[var(--bg-primary)] disabled:opacity-40"
                    >
                      <Save className="h-3.5 w-3.5" /> Save
                    </button>
                  </div>
                  {!valid && (
                    <p className="text-[11px] text-[var(--danger)]">
                      Resolve hard constraint violations before saving this scenario.
                    </p>
                  )}
                  {saveMessage && (
                    <p className="text-[11px] text-[var(--success)]">{saveMessage}</p>
                  )}
                </form>
              </div>

              {data.scenarios.length > 0 && (
                <div className="mm-surface rounded-lg p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Saved Scenarios</h2>
                    <Link href={`/recommendations/${caseId}`} className="text-xs hover:underline">
                      Open Review
                    </Link>
                  </div>
                  <div className="space-y-2">
                    {data.scenarios.map((scn) => (
                      <button
                        key={scn.scenarioId}
                        type="button"
                        onClick={() => {
                          setAllocs(scn.allocations);
                          void validateBudgetScenario({ caseId, allocations: scn.allocations }).then(
                            (r) => {
                              setChecks(r.checks);
                              setValid(r.valid);
                            },
                          );
                        }}
                        className="w-full text-left rounded-md border p-3 hover:bg-[var(--bg-secondary)] text-xs flex items-center justify-between"
                      >
                        <span className="font-medium">{scn.name}</span>
                        <span className="font-mono text-[var(--text-muted)]">
                          {formatUsd(scn.unallocatedBudgetUsd)} unallocated
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
