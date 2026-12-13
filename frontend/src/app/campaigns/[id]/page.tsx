"use client";

import React, { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, RefreshCw, XCircle } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { CreativePreview } from "@/components/CreativePreview";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { CategoryBadge, LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import { getCampaignDetail, isAbortError } from "@/lib/api";
import type { CampaignDetailResponse } from "@/lib/types";
import {
  describeConstraint,
  describeObjective,
  formatInteger,
  formatPct,
  formatUsd,
  humanizeToken,
} from "@/lib/utils";

type TabKey = "summary" | "creatives" | "performance" | "comparisons" | "recommendations";

export default function CampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [data, setData] = useState<CampaignDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("summary");
  const prefersReduced = useReducedMotion();

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadCampaign = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);
    getCampaignDetail(id, { signal: controller.signal })
      .then((res) => {
        if (reqId !== reqIdRef.current) return;
        setData(res);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : "Failed to load campaign");
      })
      .finally(() => {
        if (reqId !== reqIdRef.current) return;
        setLoading(false);
      });
  }, [id]);

  useEffect(() => {
    loadCampaign();
    return () => abortRef.current?.abort();
  }, [loadCampaign]);

  const groupedAbTests = useMemo(() => {
    if (!data?.abTests) return [];
    const map = new Map<string, typeof data.abTests>();
    for (const row of data.abTests) {
      const list = map.get(row.comparisonId) ?? [];
      list.push(row);
      map.set(row.comparisonId, list);
    }
    return Array.from(map.entries()).map(([comparisonId, arms]) => ({
      comparisonId,
      reportedOn: arms[0]?.reportedOn ?? "",
      arms,
    }));
  }, [data?.abTests]);

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: "summary", label: "Brief & Limits" },
    { key: "creatives", label: `Creatives (${data?.creatives.length ?? 0})` },
    { key: "performance", label: `Markets (${data?.marketPerformance.length ?? 0})` },
    { key: "comparisons", label: `Split Tests (${data?.abTests.length ?? 0})` },
    { key: "recommendations", label: `Recommendations (${data?.requests.length ?? 0})` },
  ];

  const primaryRequest = data?.requests[0];
  const objectiveCopy = describeObjective(primaryRequest?.objective);
  const constraintLabel = primaryRequest
    ? describeConstraint(
        primaryRequest.secondaryMetric,
        primaryRequest.secondaryOperator,
        primaryRequest.secondaryLimitPct,
      )
    : "Standard quality limit";
  const reportingWindow = primaryRequest
    ? `${primaryRequest.asOf} -> ${primaryRequest.decisionDeadline}`
    : data?.campaign.decisionDeadlineRule ?? "Per client review";

  return (
    <AppShell
      title={data?.campaign.title ?? "Campaign Details"}
      subtitle={
        data?.campaign.briefSummary ??
        "Campaign goal, creative previews, regional market performance, and budget limits."
      }
      actions={
        <TransitionLink
          href="/campaigns"
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-secondary)] transition-[background-color,transform] duration-150 active:scale-[0.96]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All Campaigns
        </TransitionLink>
      }
    >
      {loading && (
        <div className="mm-surface rounded-lg h-80 animate-pulse bg-[var(--bg-secondary)]/70" />
      )}

      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3">
          <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
          <button
            type="button"
            onClick={loadCampaign}
            className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!loading && data && (
        <div className="space-y-6">
          {/* Quick 10-Second Summary Header */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="mm-surface rounded-lg p-4">
              <p className="text-xs text-[var(--text-muted)]">Client</p>
              <p className="mt-1 text-base font-semibold">{data.campaign.brand}</p>
            </div>
            <div className="mm-surface rounded-lg p-4">
              <p className="text-xs text-[var(--text-muted)]">Campaign Budget</p>
              <p className="mt-1 font-mono text-base font-semibold tabular-nums">
                {data.campaign.totalBudgetUsd !== null ? (
                  <AnimatedNumber
                    value={data.campaign.totalBudgetUsd}
                    format={(n) => formatUsd(n)}
                  />
                ) : (
                  "—"
                )}
              </p>
            </div>
            <div className="mm-surface rounded-lg p-4">
              <p className="text-xs text-[var(--text-muted)]">Success Goal</p>
              <p className="mt-1 text-xs font-medium leading-snug">{objectiveCopy.title}</p>
            </div>
            <div className="mm-surface rounded-lg p-4">
              <p className="text-xs text-[var(--text-muted)]">Review Window</p>
              <p className="mt-1 font-mono text-xs font-medium">{reportingWindow}</p>
            </div>
          </div>

          {/* Fluid sliding tab strip (Motion Primitives pattern) */}
          <div className="border-b pb-3">
            <SlidingTabs
              items={tabs}
              value={tab}
              onChange={setTab}
              ariaLabel="Campaign sections"
              layoutName="campaign-detail-tabs"
            />
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={tab}
              role="tabpanel"
              initial={prefersReduced ? { opacity: 1 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: prefersReduced ? 0.04 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              {tab === "summary" && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 mm-surface rounded-lg p-6 space-y-5">
                    <div className="space-y-2">
                      <h2 className="text-sm font-semibold">Primary Objective</h2>
                      <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                        {data.campaign.objectiveSummary || data.campaign.briefSummary}
                      </p>
                    </div>

                    <div className="space-y-2 border-t pt-4">
                      <h2 className="text-sm font-semibold">What Counts as a Verified Outcome</h2>
                      <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                        {data.campaign.qualifyingOutcomeDefinition ||
                          "Verified business actions measured within the settlement window."}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t pt-4">
                      <div>
                        <p className="text-xs text-[var(--text-muted)]">Protected Quality Limit</p>
                        <p className="mt-1 text-xs font-medium">{constraintLabel}</p>
                      </div>
                      <div>
                        <p className="text-xs text-[var(--text-muted)]">Testing Allowance</p>
                        <p className="mt-1 font-mono text-sm font-medium">
                          {formatUsd(data.campaign.testingAllowanceUsd)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-[var(--text-muted)]">Decision Timing</p>
                        <p className="mt-1 text-xs font-medium">
                          {data.campaign.decisionDeadlineRule ?? "Per client review"}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-5 mm-surface rounded-lg p-6 space-y-4">
                    <h2 className="text-sm font-semibold">Active Placement Caps</h2>
                    {data.adLimits.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        No individual ad spend caps are restricting this campaign.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {data.adLimits.slice(0, 6).map((lim) => {
                          const mp = data.marketPerformance.find((m) => m.scopeId === lim.scopeId);
                          const cr = data.creatives.find((c) => c.adId === lim.adId);
                          return (
                            <div
                              key={lim.limitId}
                              className="rounded-md border p-3.5 bg-[var(--bg-secondary)]/40 text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium">
                                  {mp?.region ?? mp?.country ?? "Market"} · {cr ? humanizeToken(cr.mediaType) : "Ad"}
                                </span>
                                <span className="font-mono font-semibold">
                                  {lim.maxSpendUsd !== null
                                    ? `Cap ${formatUsd(lim.maxSpendUsd)}`
                                    : `Remaining ${lim.remainingCapacity}`}
                                </span>
                              </div>
                              <p className="text-[var(--text-secondary)]">{lim.reason}</p>
                              <p className="font-mono text-[10px] text-[var(--text-muted)]">
                                Effective {lim.effectiveOn}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === "creatives" && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                  {data.creatives.map((cr) => {
                    const delIds = new Set(
                      data.marketPerformance.filter((m) => m.adId === cr.adId).map((m) => m.deliveryId),
                    );
                    const segs = data.videoSegments.filter((v) => delIds.has(v.deliveryId));
                    return <CreativePreview key={cr.adId} creative={cr} segments={segs} />;
                  })}
                </div>
              )}

              {tab === "performance" && (
                <div className="mm-surface rounded-lg overflow-hidden">
                  <div className="md:hidden divide-y">
                    {data.marketPerformance.map((row) => (
                      <div key={row.deliveryId} className="p-4 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {row.region ?? row.country} · {row.platform}
                          </span>
                          {row.eligible === false && <StatusBadge tone="danger">Not Eligible</StatusBadge>}
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          {row.channel} · {row.deliveryDate}
                        </p>
                        <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[11px] tabular-nums">
                          <div>
                            <span className="block text-[var(--text-muted)]">Spent</span>
                            {formatUsd(row.spendUsd)}
                          </div>
                          <div>
                            <span className="block text-[var(--text-muted)]">Outcomes</span>
                            {row.outcomeCount ?? "Pending"}
                          </div>
                          <div>
                            <span className="block text-[var(--text-muted)]">Cost/Result</span>
                            {formatUsd(row.costPerOutcomeUsd, 2)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b bg-[var(--bg-secondary)]/60 text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                        <tr>
                          <th className="px-4 py-3 font-medium">Market &amp; Placement</th>
                          <th className="px-4 py-3 font-medium">Ad Format &amp; Date</th>
                          <th className="px-4 py-3 text-right font-medium">Impressions</th>
                          <th className="px-4 py-3 text-right font-medium">Clicks</th>
                          <th className="px-4 py-3 text-right font-medium">Spend</th>
                          <th className="px-4 py-3 text-right font-medium">Outcomes</th>
                          <th className="px-4 py-3 text-right font-medium">Cost / Outcome</th>
                          <th className="px-4 py-3 text-right font-medium">Quality Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {data.marketPerformance.map((row) => {
                          const creative = data.creatives.find((c) => c.adId === row.adId);
                          return (
                            <tr key={row.deliveryId} className="hover:bg-[var(--bg-secondary)]/40 transition-colors duration-100">
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-medium">{row.region ?? row.country}</span>
                                  {row.eligible === false && <StatusBadge tone="danger">Not Eligible</StatusBadge>}
                                </div>
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  {row.platform} · {row.channel}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="font-medium block">
                                  {creative ? humanizeToken(creative.mediaType) : "Ad"}
                                  {creative?.cta ? ` · ${creative.cta}` : ""}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                  {row.deliveryDate}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums">
                                {formatInteger(row.impressions)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums">
                                {formatInteger(row.clicks)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums">
                                {formatUsd(row.spendUsd)}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums">
                                {row.outcomeCount ?? "Pending"}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums font-medium">
                                {formatUsd(row.costPerOutcomeUsd, 2)}
                              </td>
                              <td className="px-4 py-3 text-right">
                                {row.secondaryStatus === "confirmed" ? (
                                  <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />
                                    {formatPct(row.secondaryRatePct)}
                                  </span>
                                ) : row.secondaryStatus === "pending" ? (
                                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--warning)]">
                                    <Clock className="h-3.5 w-3.5" />
                                    Pending
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                                    <XCircle className="h-3.5 w-3.5" />
                                    Unavailable
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === "comparisons" && (
                <div className="space-y-4">
                  {groupedAbTests.length === 0 ? (
                    <div className="mm-surface rounded-lg p-8 text-center text-sm text-[var(--text-secondary)]">
                      No controlled split tests have been recorded for this campaign yet.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {groupedAbTests.map((group) => (
                        <div key={group.comparisonId} className="mm-surface rounded-lg p-5 space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                            <div>
                              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                                {group.comparisonId}
                              </span>
                              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Controlled Split Test ({group.arms.length} arm
                                {group.arms.length === 1 ? "" : "s"})
                              </h3>
                            </div>
                            <StatusBadge tone="neutral">Reported {group.reportedOn}</StatusBadge>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                            {group.arms.map((t) => (
                              <div
                                key={`${t.comparisonId}_${t.armId}_${t.deliveryId}`}
                                className="rounded-md border bg-[var(--bg-secondary)]/35 p-4 space-y-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                                    {humanizeToken(t.armId)}
                                  </span>
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {t.deliveryId}
                                  </span>
                                </div>
                                <p className="text-xs text-[var(--text-secondary)]">
                                  <strong className="text-[var(--text-primary)]">What changed:</strong>{" "}
                                  {t.changedElement}
                                </p>
                                <p className="text-xs text-[var(--text-secondary)]">
                                  <strong className="text-[var(--text-primary)]">Kept identical:</strong>{" "}
                                  {t.heldFixed}
                                </p>
                                <p className="text-[11px] text-[var(--text-muted)]">
                                  {t.assignmentMethod}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === "recommendations" && (
                <div className="mm-surface rounded-lg divide-y overflow-hidden">
                  {data.requests.map((r) => (
                    <TransitionLink
                      key={r.caseId}
                      href={`/recommendations/${r.caseId}`}
                      className="group flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 hover:bg-[var(--bg-secondary)]/50 transition-colors duration-150"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {r.category && <CategoryBadge category={r.category} />}
                          <LifecycleBadge status={r.decisionStatus} />
                        </div>
                        <p className="text-sm font-medium">
                          {r.summary ?? r.question.slice(0, 110)}
                        </p>
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2">{r.question}</p>
                      </div>
                      <div className="shrink-0 sm:text-right space-y-1">
                        <p className="font-mono text-sm font-medium tabular-nums">{formatUsd(r.budgetUsd)}</p>
                        <p className="font-mono text-[11px] text-[var(--text-muted)]">
                          Review cutoff {r.asOf}
                        </p>
                        <span className="inline-flex items-center gap-1 text-xs font-medium">
                          Review Recommendation{" "}
                          <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                        </span>
                      </div>
                    </TransitionLink>
                  ))}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      )}
    </AppShell>
  );
}
