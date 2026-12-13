"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Layers,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { TactileButton } from "@/components/motion/TactileButton";
import {
  CategoryBadge,
  LifecycleBadge,
  PerformanceStatusBadge,
  StatusBadge,
} from "@/components/StatusBadge";
import { useWorkspace } from "@/components/WorkspaceProvider";
import { BudgetIntelligencePanel } from "@/components/workspace/BudgetIntelligencePanel";
import { EvaluationExportPanel } from "@/components/workspace/EvaluationExportPanel";
import { getBudgetIntelligence, getOverview, isAbortError } from "@/lib/api";
import type { BudgetIntelligenceResponse, OverviewResponse } from "@/lib/types";
import {
  describeObjective,
  formatStatusLabel,
  formatUsd,
  humanizeToken,
} from "@/lib/utils";

type OverviewSectionTab = "executive" | "budget" | "evaluation";

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export default function OverviewPage() {
  const { selectedCampaignId, setSelectedCampaignId, selectedClientLabel } = useWorkspace();
  const [activeTab, setActiveTab] = useState<OverviewSectionTab>("executive");

  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [budgetData, setBudgetData] = useState<BudgetIntelligenceResponse | null>(null);
  const [budgetLoading, setBudgetLoading] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);

  const overviewReqIdRef = useRef(0);
  const budgetReqIdRef = useRef(0);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const budgetAbortRef = useRef<AbortController | null>(null);
  const hasLoadedOverviewRef = useRef(false);

  const prefersReduced = useReducedMotion();

  const load = useCallback(() => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;
    const reqId = ++overviewReqIdRef.current;

    if (!hasLoadedOverviewRef.current) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    getOverview(selectedCampaignId, { signal: controller.signal })
      .then((res) => {
        if (reqId !== overviewReqIdRef.current) return;
        hasLoadedOverviewRef.current = true;
        setData(res);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== overviewReqIdRef.current || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : "Failed to load overview");
      })
      .finally(() => {
        if (reqId !== overviewReqIdRef.current) return;
        setLoading(false);
        setRefreshing(false);
      });
  }, [selectedCampaignId]);

  const loadBudget = useCallback(() => {
    budgetAbortRef.current?.abort();
    const controller = new AbortController();
    budgetAbortRef.current = controller;
    const reqId = ++budgetReqIdRef.current;

    setBudgetLoading(true);
    setBudgetError(null);

    getBudgetIntelligence(selectedCampaignId, { signal: controller.signal })
      .then((res) => {
        if (reqId !== budgetReqIdRef.current) return;
        setBudgetData(res);
        setBudgetError(null);
      })
      .catch((err) => {
        if (reqId !== budgetReqIdRef.current || isAbortError(err)) return;
        setBudgetError(
          err instanceof Error ? err.message : "Failed to load budget intelligence",
        );
      })
      .finally(() => {
        if (reqId !== budgetReqIdRef.current) return;
        setBudgetLoading(false);
      });
  }, [selectedCampaignId]);

  useEffect(() => {
    load();
    return () => overviewAbortRef.current?.abort();
  }, [load]);

  useEffect(() => {
    if (activeTab === "budget") {
      loadBudget();
    }
    return () => budgetAbortRef.current?.abort();
  }, [activeTab, loadBudget]);

  const kpiEnter = (idx: number) =>
    prefersReduced
      ? {}
      : {
          initial: { opacity: 0, y: 8 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.22, delay: idx * 0.035, ease: EASE_OUT },
        };

  return (
    <AppShell
      title="Overview"
      subtitle="See what is happening across your campaigns, how much budget is backed by evidence, and which decisions need your sign-off."
      actions={
        <>
          <TransitionLink
            href="/recommendations"
            className="group inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90 transition-[opacity,transform] duration-150 active:scale-[0.96]"
          >
            Review Recommendations
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
          </TransitionLink>
          <TransitionLink
            href="/campaigns"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-secondary)] transition-[background-color,transform] duration-150 active:scale-[0.96]"
          >
            Browse Campaigns
          </TransitionLink>
        </>
      }
    >
      {loading && !data && (
        <div className="space-y-6" aria-busy="true" aria-label="Loading overview">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="mm-surface rounded-lg p-5 h-32 animate-pulse bg-[var(--bg-secondary)]/70"
              />
            ))}
          </div>
          <div className="mm-surface rounded-lg h-72 animate-pulse bg-[var(--bg-secondary)]/70" />
        </div>
      )}

      {!loading && error && !data && (
        <div role="alert" className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3">
          <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
          <p className="text-xs text-[var(--text-secondary)]">
            Unable to load overview metrics right now. Please retry.
          </p>
          <TactileButton
            variant="secondary"
            busy={loading}
            busyLabel="Retrying..."
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={load}
          >
            Retry
          </TactileButton>
        </div>
      )}

      {data && (
        <div className="space-y-6">
          {/* Sub-navigation kept mounted across Client Context changes so tab panels never lose state */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <SlidingTabs<OverviewSectionTab>
              items={[
                { key: "executive", label: "Executive Overview" },
                { key: "budget", label: "Budget Intelligence" },
                { key: "evaluation", label: "Evaluation & Export" },
              ]}
              value={activeTab}
              onChange={setActiveTab}
              ariaLabel="Overview workspace views"
              layoutName="overview-workspace-tabs"
            />
            <div className="flex flex-wrap items-center gap-3">
              {refreshing && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--accent-dark)]">
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  Updating scope…
                </span>
              )}
              {data.reportingPeriod && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-muted)]">
                  <Calendar className="h-3.5 w-3.5" />
                  {selectedClientLabel} · {data.reportingPeriod.earliestAsOf} →{" "}
                  {data.reportingPeriod.latestDeadline}
                </span>
              )}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--danger)]/50 bg-[var(--bg-surface)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <span className="text-[var(--danger)] font-medium">{error}</span>
              <TactileButton
                variant="secondary"
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={load}
              >
                Retry
              </TactileButton>
            </div>
          )}

          {activeTab === "budget" ? (
            <BudgetIntelligencePanel
              data={budgetData}
              loading={budgetLoading}
              error={budgetError}
              onRetry={loadBudget}
              selectedClientLabel={selectedClientLabel}
            />
          ) : activeTab === "evaluation" ? (
            <EvaluationExportPanel
              selectedCampaignId={selectedCampaignId}
              selectedClientLabel={selectedClientLabel}
              onClearClientFilter={() => setSelectedCampaignId("all")}
            />
          ) : (
            <div className="space-y-8">
              {/* 10-Second Summary KPIs with tight sequential stagger */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <motion.div
                  {...kpiEnter(0)}
                  className="mm-surface mm-card-interactive rounded-lg p-5 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                    <span>Total Requested Budget</span>
                    <Wallet className="h-4 w-4 text-[var(--text-muted)]" />
                  </div>
                  <p className="mt-3 font-mono text-2xl sm:text-3xl font-semibold tabular-nums">
                    <AnimatedNumber
                      value={data.metrics.totalCampaignBudgetUsd}
                      format={(n) => formatUsd(n)}
                    />
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                    Requested across {data.metrics.totalCampaigns} active campaign
                    {data.metrics.totalCampaigns === 1 ? "" : "s"} ({data.metrics.totalRequests}{" "}
                    requests).
                  </p>
                </motion.div>

                <motion.div
                  {...kpiEnter(1)}
                  className="mm-surface mm-card-interactive rounded-lg p-5 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                    <span>Recommended Allocation</span>
                    <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                  </div>
                  <p className="mt-3 font-mono text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--success)]">
                    <AnimatedNumber
                      value={data.metrics.recommendedAllocatedUsd}
                      format={(n) => formatUsd(n)}
                    />
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                    Backed by settled delivery evidence out of{" "}
                    {formatUsd(data.metrics.activeReviewBudgetUsd)} under review.
                  </p>
                </motion.div>

                <motion.div
                  {...kpiEnter(2)}
                  className="mm-surface mm-card-interactive rounded-lg p-5 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                    <span>Unallocated Budget</span>
                    <AlertTriangle className="h-4 w-4 text-[var(--warning)]" />
                  </div>
                  <p className="mt-3 font-mono text-2xl sm:text-3xl font-semibold tabular-nums text-[var(--warning)]">
                    <AnimatedNumber
                      value={data.metrics.unallocatedBudgetUsd}
                      format={(n) => formatUsd(n)}
                    />
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                    Retained safely where quality limits, caps, or pending data apply.
                  </p>
                </motion.div>

                <motion.div
                  {...kpiEnter(3)}
                  className="mm-surface mm-card-interactive rounded-lg p-5 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                    <span>Campaigns Requiring Attention</span>
                    <AlertTriangle className="h-4 w-4 text-[var(--text-muted)]" />
                  </div>
                  <p className="mt-3 font-mono text-2xl sm:text-3xl font-semibold tabular-nums">
                    <AnimatedNumber
                      value={data.metrics.campaignsNeedingAttention ?? data.metrics.pendingDecisions}
                      format={(n) => Math.round(n).toLocaleString("en-US")}
                    />
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                    {data.metrics.pendingDecisions} awaiting sign-off ·{" "}
                    {data.metrics.approvedDecisions} approved · {data.metrics.rejectedDecisions}{" "}
                    declined
                  </p>
                </motion.div>
              </div>

              {/* What needs changing right now + Attention alerts */}
              <motion.div
                initial={prefersReduced ? undefined : { opacity: 0, y: 10 }}
                animate={prefersReduced ? undefined : { opacity: 1, y: 0 }}
                transition={{ duration: 0.24, delay: 0.12, ease: EASE_OUT }}
                className="grid grid-cols-1 lg:grid-cols-12 gap-6"
              >
                <section className="lg:col-span-7 mm-surface rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between border-b px-5 py-4 gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">Pending Recommendations</h2>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Prioritized by upcoming client deadlines.
                      </p>
                    </div>
                    <TransitionLink
                      href="/recommendations"
                      className="shrink-0 min-h-[36px] inline-flex items-center gap-1 text-xs font-medium text-[var(--text-primary)] hover:underline"
                    >
                      All recommendations <ArrowUpRight className="h-3.5 w-3.5" />
                    </TransitionLink>
                  </div>

                  {data.pendingDecisions.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[var(--text-secondary)]">
                      Every queued recommendation in this scope has been reviewed.
                    </div>
                  ) : (
                    <div className="divide-y">
                      {data.pendingDecisions.map((item) => (
                        <TransitionLink
                          key={item.caseId}
                          href={`/recommendations/${item.caseId}`}
                          className="group flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 hover:bg-[var(--bg-secondary)]/60 transition-[background-color,transform] duration-150 active:scale-[0.995]"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-sm">{item.brand}</span>
                              <CategoryBadge category={item.category} />
                            </div>
                            <p className="text-xs text-[var(--text-secondary)] line-clamp-2 sm:truncate">
                              {item.summary}
                            </p>
                          </div>
                          <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                            <div className="sm:text-right">
                              <p className="font-mono text-xs font-medium tabular-nums">
                                {formatUsd(item.allocatedUsd)} / {formatUsd(item.budgetUsd)}
                              </p>
                              <p className="font-mono text-[11px] text-[var(--text-muted)]">
                                Due {item.decisionDeadline}
                              </p>
                            </div>
                            <ArrowRight className="h-4 w-4 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)]" />
                          </div>
                        </TransitionLink>
                      ))}
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 space-y-6">
                  <div className="mm-surface rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between border-b px-5 py-4">
                      <h2 className="text-sm font-semibold">Campaigns Requiring Attention</h2>
                      <StatusBadge tone="warning">{data.warnings.length} flagged</StatusBadge>
                    </div>
                    {data.warnings.length === 0 ? (
                      <p className="p-5 text-xs text-[var(--text-secondary)]">
                        No active quality or data warnings.
                      </p>
                    ) : (
                      <div className="divide-y">
                        {data.warnings.map((w) => (
                          <TransitionLink
                            key={`${w.caseId}-${w.kind}`}
                            href={`/recommendations/${w.caseId}`}
                            className="block px-5 py-3.5 hover:bg-[var(--bg-secondary)]/60 transition-colors duration-150"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold">{w.brand}</span>
                              <span className="font-mono text-[11px] text-[var(--warning)] tabular-nums">
                                {formatUsd(w.unallocatedBudgetUsd)} held back
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-[var(--text-secondary)] line-clamp-2">
                              {w.message}
                            </p>
                          </TransitionLink>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mm-surface rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between border-b px-5 py-4">
                      <h2 className="text-sm font-semibold">Latest Decisions</h2>
                      <TransitionLink href="/history" className="text-xs font-medium hover:underline">
                        Full history
                      </TransitionLink>
                    </div>
                    <div className="divide-y">
                      {data.recentActivity.slice(0, 6).map((act) => (
                        <TransitionLink
                          key={act.auditId}
                          href={`/recommendations/${act.caseId}`}
                          className="flex items-start justify-between gap-3 px-5 py-3 hover:bg-[var(--bg-secondary)]/60 transition-colors duration-150"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold truncate">{act.brand}</p>
                            <p className="text-[11px] text-[var(--text-secondary)] truncate">
                              {act.notes ?? formatStatusLabel(act.toStatus)}
                            </p>
                          </div>
                          <LifecycleBadge status={act.toStatus} />
                        </TransitionLink>
                      ))}
                    </div>
                  </div>
                </section>
              </motion.div>

              {/* Campaign Health */}
              <motion.section
                initial={prefersReduced ? undefined : { opacity: 0, y: 10 }}
                animate={prefersReduced ? undefined : { opacity: 1, y: 0 }}
                transition={{ duration: 0.24, delay: 0.16, ease: EASE_OUT }}
                className="mm-surface rounded-lg overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
                  <div>
                    <h2 className="text-sm font-semibold">Campaign Health</h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Goals, quality limits, and active review status across accounts.
                    </p>
                  </div>
                  <TransitionLink
                    href="/campaigns"
                    className="text-xs font-medium hover:underline inline-flex items-center gap-1"
                  >
                    Explore all campaigns <Layers className="h-3.5 w-3.5" />
                  </TransitionLink>
                </div>

                {/* Mobile Card View (< md) */}
                <div className="md:hidden divide-y">
                  {data.campaignHealth.map((c) => {
                    const obj = describeObjective(c.primaryObjective);
                    return (
                      <TransitionLink
                        key={c.campaignId}
                        href={`/campaigns/${c.campaignId}`}
                        className="block p-4 space-y-2 hover:bg-[var(--bg-secondary)]/40 transition-colors duration-150"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm">{c.brand}</span>
                          <PerformanceStatusBadge
                            status={
                              c.performanceStatus ??
                              (c.healthStatus === "needs_review" ? "Watch" : "Scale")
                            }
                          />
                        </div>
                        <p className="text-xs text-[var(--text-secondary)]">{obj.title}</p>
                        <div className="flex items-center justify-between text-xs text-[var(--text-muted)] pt-1">
                          <span className="font-mono tabular-nums">
                            {formatUsd(c.totalBudgetUsd)} budget
                          </span>
                          <span>{c.creativeCount} creatives</span>
                        </div>
                      </TransitionLink>
                    );
                  })}
                </div>

                {/* Desktop Table (>= md) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b bg-[var(--bg-secondary)]/50 text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                      <tr>
                        <th className="px-5 py-3 font-medium">Client</th>
                        <th className="px-4 py-3 font-medium">Primary Result</th>
                        <th className="px-4 py-3 font-medium">Protected Limit</th>
                        <th className="px-4 py-3 text-right font-medium">Campaign Budget</th>
                        <th className="px-4 py-3 text-right font-medium">Creatives</th>
                        <th className="px-5 py-3 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {data.campaignHealth.map((c) => {
                        const obj = describeObjective(c.primaryObjective);
                        return (
                          <tr
                            key={c.campaignId}
                            className="hover:bg-[var(--bg-secondary)]/40 transition-colors duration-100"
                          >
                            <td className="px-5 py-3.5">
                              <TransitionLink
                                href={`/campaigns/${c.campaignId}`}
                                className="font-semibold hover:underline"
                              >
                                {c.brand}
                              </TransitionLink>
                              <span className="block text-[11px] text-[var(--text-muted)] mt-0.5">
                                {c.requestCount} decision{c.requestCount === 1 ? "" : "s"}
                              </span>
                            </td>
                            <td className="px-4 py-3.5 text-[var(--text-primary)]">{obj.title}</td>
                            <td className="px-4 py-3.5 text-[var(--text-secondary)] max-w-xs truncate">
                              {c.secondaryRule ? humanizeToken(c.secondaryRule) : "Standard limit"}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums font-medium">
                              {formatUsd(c.totalBudgetUsd)}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                              {c.creativeCount}
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <PerformanceStatusBadge
                                status={
                                  c.performanceStatus ??
                                  (c.healthStatus === "needs_review" ? "Watch" : "Scale")
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </motion.section>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
