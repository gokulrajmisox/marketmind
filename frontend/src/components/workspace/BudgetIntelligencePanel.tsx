"use client";

import React, { useMemo, useState } from "react";
import { AlertCircle, ArrowUpRight, Info, RefreshCw, TrendingUp } from "lucide-react";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { TactileButton } from "@/components/motion/TactileButton";
import { PerformanceStatusBadge } from "@/components/StatusBadge";
import type { BudgetIntelligenceResponse, CampaignListItem } from "@/lib/types";
import {
  describeObjective,
  formatInteger,
  formatPct,
  formatUsd,
} from "@/lib/utils";

type RankingMetricKey =
  | "actualSpendUsd"
  | "costPerOutcomeUsd"
  | "conversionRatePct"
  | "roas"
  | "netValueUsd";

const RANKING_TABS: Array<{ key: RankingMetricKey; label: string }> = [
  { key: "actualSpendUsd", label: "Spend" },
  { key: "costPerOutcomeUsd", label: "Cost / Outcome" },
  { key: "conversionRatePct", label: "Conversion Rate" },
  { key: "roas", label: "ROAS" },
  { key: "netValueUsd", label: "Net Value" },
];

function getMetricValue(c: CampaignListItem, metric: RankingMetricKey): number | null {
  const val = c[metric];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function formatMetricValue(c: CampaignListItem, metric: RankingMetricKey): string {
  const val = getMetricValue(c, metric);
  if (val === null) return "N/A (no outcome value)";
  switch (metric) {
    case "actualSpendUsd":
    case "netValueUsd":
      return formatUsd(val, 0);
    case "costPerOutcomeUsd":
      return formatUsd(val, 2);
    case "conversionRatePct":
      return formatPct(val, 2);
    case "roas":
      return `${val.toFixed(2)}x`;
  }
}

export function BudgetIntelligencePanel({
  data,
  loading,
  error,
  onRetry,
  selectedClientLabel,
}: {
  data: BudgetIntelligenceResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedClientLabel: string;
}) {
  const [rankingMetric, setRankingMetric] = useState<RankingMetricKey>("actualSpendUsd");
  const [hoveredTrendIdx, setHoveredTrendIdx] = useState<number | null>(null);

  const sortedRanking = useMemo(() => {
    if (!data?.campaignRanking) return [];
    const copy = [...data.campaignRanking];
    copy.sort((a, b) => {
      const va = getMetricValue(a, rankingMetric);
      const vb = getMetricValue(b, rankingMetric);
      if (va === null && vb === null) return a.brand.localeCompare(b.brand);
      if (va === null) return 1;
      if (vb === null) return -1;
      // Lower cost per outcome is better; higher spend / conv rate / roas / net value is higher rank
      return rankingMetric === "costPerOutcomeUsd" ? va - vb : vb - va;
    });
    return copy;
  }, [data?.campaignRanking, rankingMetric]);

  const maxRankValue = useMemo(() => {
    const vals = sortedRanking
      .map((c) => getMetricValue(c, rankingMetric))
      .filter((v): v is number => v !== null && v > 0);
    return vals.length > 0 ? Math.max(...vals) : 1;
  }, [sortedRanking, rankingMetric]);

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading budget intelligence">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="mm-surface rounded-lg h-64 animate-pulse bg-[var(--bg-secondary)]/70" />
          <div className="mm-surface rounded-lg h-64 animate-pulse bg-[var(--bg-secondary)]/70" />
        </div>
        <div className="mm-surface rounded-lg h-72 animate-pulse bg-[var(--bg-secondary)]/70" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div role="alert" className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3">
        <p className="text-sm font-medium text-[var(--danger)]">
          {error ?? "Unable to load budget intelligence."}
        </p>
        <TactileButton
          variant="secondary"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={onRetry}
        >
          Retry
        </TactileButton>
      </div>
    );
  }

  const rva = data.requestedVsAllocated;
  const totalReq = Math.max(1, rva.totalRequestedUsd);
  const spendPct = (rva.recommendedSpendUsd / totalReq) * 100;
  const capPct = (rva.capLimitedReserveUsd / totalReq) * 100;
  const holdPct = (rva.constrainedOrUnsupportedUsd / totalReq) * 100;

  const trend = data.budgetTrend;
  const maxTrendUsd = Math.max(
    1,
    ...trend.map((t) => Math.max(t.requestedUsd, t.allocatedUsd + t.unallocatedUsd)),
  );
  const svgW = 640;
  const svgH = 220;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const coordX = (i: number) =>
    trend.length <= 1 ? padL + plotW / 2 : padL + (i / (trend.length - 1)) * plotW;
  const coordY = (val: number) => padT + plotH - (val / maxTrendUsd) * plotH;

  const reqPath = trend
    .map((p, i) => `${i === 0 ? "M" : "L"} ${coordX(i).toFixed(1)} ${coordY(p.requestedUsd).toFixed(1)}`)
    .join(" ");
  const allocPath = trend
    .map((p, i) => `${i === 0 ? "M" : "L"} ${coordX(i).toFixed(1)} ${coordY(p.allocatedUsd).toFixed(1)}`)
    .join(" ");
  const unallocPath = trend
    .map((p, i) => `${i === 0 ? "M" : "L"} ${coordX(i).toFixed(1)} ${coordY(p.unallocatedUsd).toFixed(1)}`)
    .join(" ");

  const activeTrendPoint =
    hoveredTrendIdx !== null && trend[hoveredTrendIdx]
      ? trend[hoveredTrendIdx]
      : trend[trend.length - 1] ?? null;

  return (
    <div className="space-y-6" data-testid="budget-intelligence-panel">
      {/* Scope header */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
        <span>
          Scope: <strong className="text-[var(--text-primary)]">{selectedClientLabel}</strong>
        </span>
        <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
          <Info className="h-3.5 w-3.5" />
          All figures computed live from verified delivery records and persisted decisions.
        </span>
      </div>

      {/* A & B: Requested vs Allocated + Allocation by Objective */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 mm-surface rounded-lg p-5 space-y-5">
          <div>
            <h2 className="text-sm font-semibold">Requested vs. Allocated Budget</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Separates evidence-backed recommended spend from unallocated reserves held for safety or cap limits.
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="h-5 w-full overflow-hidden rounded-full bg-[var(--bg-secondary)] flex border">
              {spendPct > 0 && (
                <div
                  style={{ width: `${spendPct}%` }}
                  className="bg-[var(--accent-dark)] h-full transition-[width] duration-300"
                  title={`Recommended Spend: ${formatUsd(rva.recommendedSpendUsd)}`}
                />
              )}
              {capPct > 0 && (
                <div
                  style={{ width: `${capPct}%` }}
                  className="bg-[var(--warning)] h-full transition-[width] duration-300"
                  title={`Cap-Limited Reserve: ${formatUsd(rva.capLimitedReserveUsd)}`}
                />
              )}
              {holdPct > 0 && (
                <div
                  style={{ width: `${holdPct}%` }}
                  className="bg-[var(--danger)]/85 h-full transition-[width] duration-300"
                  title={`Constrained / Unsupported Hold: ${formatUsd(rva.constrainedOrUnsupportedUsd)}`}
                />
              )}
            </div>
            <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-muted)]">
              <span>{spendPct.toFixed(1)}% recommended</span>
              <span>{(100 - spendPct).toFixed(1)}% held unallocated</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="rounded-md border bg-[var(--bg-secondary)]/35 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <span className="h-2.5 w-2.5 rounded-sm bg-[var(--accent-dark)]" />
                Recommended Spend
              </div>
              <p className="mt-1.5 font-mono text-base font-semibold tabular-nums">
                {formatUsd(rva.recommendedSpendUsd)}
              </p>
            </div>
            <div className="rounded-md border bg-[var(--bg-secondary)]/35 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <span className="h-2.5 w-2.5 rounded-sm bg-[var(--warning)]" />
                Cap-Limited Reserve
              </div>
              <p className="mt-1.5 font-mono text-base font-semibold tabular-nums">
                {formatUsd(rva.capLimitedReserveUsd)}
              </p>
            </div>
            <div className="rounded-md border bg-[var(--bg-secondary)]/35 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <span className="h-2.5 w-2.5 rounded-sm bg-[var(--danger)]/85" />
                Constrained / Held
              </div>
              <p className="mt-1.5 font-mono text-base font-semibold tabular-nums">
                {formatUsd(rva.constrainedOrUnsupportedUsd)}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between border-t pt-3 text-xs">
            <span className="text-[var(--text-secondary)]">Total Requested Across Scope</span>
            <span className="font-mono font-semibold tabular-nums">
              {formatUsd(rva.totalRequestedUsd)}
            </span>
          </div>
        </section>

        <section className="lg:col-span-6 mm-surface rounded-lg p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold">Allocation by Objective</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Distribution across verified client goals present in the active dataset.
            </p>
          </div>

          {data.byObjective.length === 0 ? (
            <div className="rounded-md border border-dashed p-8 text-center text-xs text-[var(--text-muted)]">
              No objective breakdown available for this scope.
            </div>
          ) : (
            <div className="space-y-4">
              {data.byObjective.map((row) => {
                const info = describeObjective(row.objective);
                const pct =
                  row.requestedUsd > 0 ? (row.allocatedUsd / row.requestedUsd) * 100 : 0;
                return (
                  <div key={row.objective} className="space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-[var(--text-primary)]">
                          {info.title}
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          {row.requestCount} decision{row.requestCount === 1 ? "" : "s"} · {info.explanation}
                        </p>
                      </div>
                      <div className="text-right font-mono text-xs tabular-nums">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {formatUsd(row.allocatedUsd)}
                        </span>
                        <span className="text-[var(--text-muted)]">
                          {" "}/ {formatUsd(row.requestedUsd)}
                        </span>
                      </div>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-secondary)]">
                      <div
                        className="h-full rounded-full bg-[var(--accent-dark)] transition-[width] duration-300"
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                    <div className="flex justify-between font-mono text-[10px] text-[var(--text-muted)]">
                      <span>{pct.toFixed(1)}% allocated</span>
                      <span>{formatUsd(row.unallocatedUsd)} unallocated reserve</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* C. Budget Trend Over Reporting Cutoffs */}
      <section className="mm-surface rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold inline-flex items-center gap-1.5">
              <TrendingUp className="h-4 w-4 text-[var(--accent-dark)]" />
              Budget Trend Over Reporting Periods
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Tracks requested, allocated, and unallocated budget across actual reporting cutoff dates (<code className="font-mono text-[11px]">as_of</code>).
            </p>
          </div>
          {data.hasValidTrend && activeTrendPoint && (
            <div className="flex flex-wrap items-center gap-4 rounded-md border bg-[var(--bg-secondary)]/45 px-3 py-2 font-mono text-[11px] tabular-nums">
              <span className="font-semibold text-[var(--text-primary)]">
                {activeTrendPoint.asOfDate} ({activeTrendPoint.caseCount} cases)
              </span>
              <span className="text-[var(--text-secondary)]">
                Req: {formatUsd(activeTrendPoint.requestedUsd)}
              </span>
              <span className="text-[var(--accent-dark)]">
                Alloc: {formatUsd(activeTrendPoint.allocatedUsd)}
              </span>
              <span className="text-[var(--warning)]">
                Unalloc: {formatUsd(activeTrendPoint.unallocatedUsd)}
              </span>
            </div>
          )}
        </div>

        {!data.hasValidTrend ? (
          <div
            data-testid="trend-empty-state"
            className="rounded-md border border-dashed p-8 text-center space-y-2 bg-[var(--bg-secondary)]/20"
          >
            <AlertCircle className="h-5 w-5 text-[var(--text-muted)] mx-auto" />
            <p className="text-xs font-medium text-[var(--text-primary)]">
              Not enough historical reporting cutoffs to chart a trend for {selectedClientLabel}.
            </p>
            <p className="text-xs text-[var(--text-muted)] max-w-lg mx-auto">
              At least two distinct reporting cutoff dates are required to display historical budget movement without fabricating data. Switch to <strong>All Clients</strong> in the sidebar to compare multi-period portfolio trajectories.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full min-w-[460px] h-56 select-none"
              role="img"
              aria-label="Requested, allocated, and unallocated budget trend across reporting cutoff dates"
            >
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = padT + plotH * (1 - t);
                const labelVal = maxTrendUsd * t;
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      x2={svgW - padR}
                      y1={y}
                      y2={y}
                      stroke="var(--border-subtle)"
                      strokeDasharray={t > 0 ? "3 3" : undefined}
                    />
                    <text
                      x={padL - 8}
                      y={y + 3}
                      textAnchor="end"
                      fill="var(--text-muted)"
                      className="font-mono text-[9px]"
                    >
                      ${Math.round(labelVal / 1000)}k
                    </text>
                  </g>
                );
              })}

              <path
                d={reqPath}
                fill="none"
                stroke="var(--text-primary)"
                strokeWidth="2"
                strokeDasharray="4 3"
              />
              <path
                d={allocPath}
                fill="none"
                stroke="var(--accent-dark)"
                strokeWidth="2.5"
              />
              <path
                d={unallocPath}
                fill="none"
                stroke="var(--warning)"
                strokeWidth="2"
              />

              {trend.map((pt, i) => {
                const x = coordX(i);
                const isSelected = hoveredTrendIdx === i;
                return (
                  <g key={pt.asOfDate}>
                    {isSelected && (
                      <line
                        x1={x}
                        x2={x}
                        y1={padT}
                        y2={padT + plotH}
                        stroke="var(--border-strong)"
                        strokeWidth="1"
                      />
                    )}
                    <circle
                      cx={x}
                      cy={coordY(pt.requestedUsd)}
                      r={isSelected ? 4.5 : 3}
                      fill="var(--text-primary)"
                    />
                    <circle
                      cx={x}
                      cy={coordY(pt.allocatedUsd)}
                      r={isSelected ? 5 : 3.5}
                      fill="var(--accent-dark)"
                    />
                    <circle
                      cx={x}
                      cy={coordY(pt.unallocatedUsd)}
                      r={isSelected ? 4.5 : 3}
                      fill="var(--warning)"
                    />
                    {(trend.length <= 8 ||
                      i === 0 ||
                      i === trend.length - 1 ||
                      i % Math.ceil(trend.length / 6) === 0) && (
                      <text
                        x={x}
                        y={svgH - 10}
                        textAnchor="middle"
                        fill="var(--text-muted)"
                        className="font-mono text-[9px]"
                      >
                        {pt.asOfDate.slice(5)}
                      </text>
                    )}
                    {/* Invisible generous hover hit strip */}
                    <rect
                      x={Math.max(padL, x - plotW / Math.max(2, trend.length * 2))}
                      y={padT}
                      width={plotW / Math.max(1, trend.length)}
                      height={plotH}
                      fill="transparent"
                      className="cursor-crosshair"
                      onMouseEnter={() => setHoveredTrendIdx(i)}
                      onMouseLeave={() => setHoveredTrendIdx(null)}
                    />
                  </g>
                );
              })}
            </svg>
            <div className="mt-2 flex flex-wrap items-center gap-5 text-[11px] text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 border-t-2 border-dashed border-[var(--text-primary)]" />
                Requested Budget
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-[var(--accent-dark)]" />
                Recommended Allocation
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-[var(--warning)]" />
                Unallocated Reserve
              </span>
            </div>
          </div>
        )}
      </section>

      {/* D. Interactive Campaign Ranking */}
      <section className="mm-surface rounded-lg overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold">Campaign Performance Ranking</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Compare campaigns on verified metrics. Campaigns without revenue-per-outcome definitions show N/A for ROAS and Net Value.
            </p>
          </div>
          <SlidingTabs
            items={RANKING_TABS}
            value={rankingMetric}
            onChange={setRankingMetric}
            ariaLabel="Rank campaigns by metric"
            layoutName="campaign-ranking-metric"
          />
        </div>

        <div className="divide-y">
          {sortedRanking.slice(0, 15).map((campaign, idx) => {
            const val = getMetricValue(campaign, rankingMetric);
            const barWidth =
              val !== null && maxRankValue > 0
                ? rankingMetric === "costPerOutcomeUsd"
                  ? Math.max(8, (1 - Math.min(0.92, val / (maxRankValue * 1.1))) * 100)
                  : Math.max(4, Math.min(100, (Math.max(0, val) / maxRankValue) * 100))
                : 0;
            const status = campaign.performanceStatus ?? "Watch";

            return (
              <TransitionLink
                key={campaign.campaignId}
                href={`/campaigns/${campaign.campaignId}`}
                data-testid={`ranking-row-${campaign.campaignId}`}
                className="group flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 hover:bg-[var(--bg-secondary)]/55 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-[var(--text-muted)] w-5">
                      #{idx + 1}
                    </span>
                    <span className="text-sm font-semibold text-[var(--text-primary)] group-hover:underline">
                      {campaign.brand}
                    </span>
                    <PerformanceStatusBadge status={status} />
                    {campaign.markets && campaign.markets.length > 0 && (
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {campaign.markets.slice(0, 3).join(", ")}
                        {campaign.markets.length > 3 ? ` +${campaign.markets.length - 3}` : ""}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 pl-7">
                    <div className="h-2 flex-1 max-w-sm overflow-hidden rounded-full bg-[var(--bg-secondary)]">
                      {val !== null && (
                        <div
                          className="h-full rounded-full bg-[var(--accent-dark)]/85 transition-[width] duration-300"
                          style={{ width: `${barWidth}%` }}
                        />
                      )}
                    </div>
                    <span className="text-[11px] text-[var(--text-muted)] hidden md:inline">
                      {formatInteger(campaign.confirmedOutcomes)} verified outcomes · {campaign.reportingPeriod}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4 pl-7 sm:pl-0 shrink-0">
                  <div className="sm:text-right">
                    <p
                      className={
                        val === null
                          ? "text-xs text-[var(--text-muted)]"
                          : "font-mono text-sm font-semibold tabular-nums"
                      }
                    >
                      {formatMetricValue(campaign, rankingMetric)}
                    </p>
                    <p className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      Budget {formatUsd(campaign.totalBudgetUsd)}
                    </p>
                  </div>
                  <ArrowUpRight className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors" />
                </div>
              </TransitionLink>
            );
          })}
        </div>
      </section>
    </div>
  );
}
