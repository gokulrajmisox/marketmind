"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, FilterX, RefreshCw, Search } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { CampaignCreativeFallback } from "@/components/CampaignCreativeFallback";
import { TransitionLink } from "@/components/MotionSystem";
import { PerformanceStatusBadge, StatusBadge } from "@/components/StatusBadge";
import { useWorkspace } from "@/components/WorkspaceProvider";
import { getCampaigns, isAbortError } from "@/lib/api";
import type { CampaignListItem } from "@/lib/types";
import { describeObjective, formatInteger, formatUsd, humanizeToken } from "@/lib/utils";

export default function CampaignsPage() {
  const { selectedCampaignId, setSelectedCampaignId } = useWorkspace();
  const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [objective, setObjective] = useState("all");
  const [perfFilter, setPerfFilter] = useState("all");
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadCampaigns = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);

    getCampaigns(selectedCampaignId, { signal: controller.signal })
      .then((res) => {
        if (reqId !== reqIdRef.current) return;
        setCampaigns(res.campaigns);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : "Failed to load campaigns");
      })
      .finally(() => {
        if (reqId !== reqIdRef.current) return;
        setLoading(false);
      });
  }, [selectedCampaignId]);

  useEffect(() => {
    loadCampaigns();
    return () => abortRef.current?.abort();
  }, [loadCampaigns]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (objective !== "all" && c.primaryObjective !== objective) return false;
      if (perfFilter !== "all" && (c.performanceStatus ?? "Watch") !== perfFilter) return false;
      if (q) {
        const hay = `${c.brand} ${c.title} ${c.briefSummary} ${c.secondaryConstraint} ${(c.markets ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [campaigns, search, objective, perfFilter]);

  const hasFilters =
    selectedCampaignId !== "all" ||
    search.trim().length > 0 ||
    objective !== "all" ||
    perfFilter !== "all";

  const clearFilters = () => {
    setSelectedCampaignId("all");
    setSearch("");
    setObjective("all");
    setPerfFilter("all");
  };

  return (
    <AppShell
      title="Campaigns"
      subtitle="Browse client campaigns, explore real ad creatives, and see each account's primary goal and quality limit."
      actions={
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search brand, campaign, metric..."
              aria-label="Search campaigns"
              className="w-full min-h-[40px] sm:w-60 rounded-md border bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
            />
          </div>
          <select
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            aria-label="Filter by campaign objective"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
          >
            <option value="all">All goals</option>
            <option value="cost_per_outcome">Lower cost per verified result</option>
            <option value="net_value">Maximize net return</option>
            <option value="max_confirmed_outcomes">Maximize verified outcomes</option>
          </select>
          <select
            value={perfFilter}
            onChange={(e) => setPerfFilter(e.target.value)}
            aria-label="Filter by performance status"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
          >
            <option value="all">All statuses</option>
            <option value="Scale">Scale</option>
            <option value="Watch">Watch</option>
            <option value="Reduce">Reduce</option>
            <option value="Insufficient Data">Insufficient Data</option>
          </select>
        </div>
      }
    >
      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="mm-surface rounded-lg h-72 animate-pulse bg-[var(--bg-secondary)]/70"
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3">
          <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
          <button
            type="button"
            onClick={loadCampaigns}
            className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="mm-surface rounded-lg px-6 py-12 text-center space-y-3">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            No campaigns match your current filters
          </p>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Reset your search, objective, status, or global Client Context filter to browse all campaigns.
          </p>
          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90"
            >
              <FilterX className="h-3.5 w-3.5" />
              Clear filters
            </button>
          )}
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((c) => {
            const obj = describeObjective(c.primaryObjective);
            const hasImage = Boolean(c.previewImage && !brokenImages[c.campaignId]);
            return (
              <TransitionLink
                key={c.campaignId}
                href={`/campaigns/${c.campaignId}`}
                data-testid={`campaign-card-${c.campaignId}`}
                className="mm-surface mm-card-interactive rounded-lg overflow-hidden flex flex-col group active:scale-[0.99]"
              >
                <div className="h-44 bg-[var(--bg-secondary)] mm-media-outline flex items-center justify-center overflow-hidden border-b relative">
                  {hasImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={c.previewImage!}
                      alt={`${c.brand} creative preview`}
                      className="h-full w-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      loading="lazy"
                      onError={() =>
                        setBrokenImages((prev) => ({ ...prev, [c.campaignId]: true }))
                      }
                    />
                  ) : (
                    <CampaignCreativeFallback
                      brand={c.brand}
                      objective={c.primaryObjective}
                      adsCount={c.campaignAdsCount}
                      compact
                    />
                  )}
                  <div className="absolute top-2.5 left-2.5 z-20 flex flex-wrap gap-1.5 rounded-md bg-[var(--bg-surface)]/92 p-1 shadow-xs backdrop-blur-xs">
                    <StatusBadge tone="neutral">{c.brand}</StatusBadge>
                    <PerformanceStatusBadge status={c.performanceStatus ?? "Watch"} />
                  </div>
                  <div className="absolute top-2.5 right-2.5 z-20 rounded-md bg-[var(--bg-surface)]/92 p-1 shadow-xs backdrop-blur-xs">
                    <StatusBadge tone="accent">{formatUsd(c.totalBudgetUsd)}</StatusBadge>
                  </div>
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span>
                        {c.campaignAdsCount} ads · {formatUsd(c.actualSpendUsd)} spent
                      </span>
                      <span>{c.requestCount} reviews</span>
                    </div>
                    <h2 className="text-base font-semibold tracking-tight group-hover:text-[var(--accent-dark)] transition-colors duration-150">
                      {c.title}
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                      {c.briefSummary}
                    </p>
                  </div>

                  <div className="space-y-2 border-t pt-3.5 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[var(--text-muted)] shrink-0">Markets</span>
                      <span className="text-right font-mono text-[11px] text-[var(--text-secondary)] truncate max-w-[200px]">
                        {c.markets && c.markets.length > 0 ? c.markets.join(", ") : "Global"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[var(--text-muted)] shrink-0">Goal &amp; Result</span>
                      <span className="text-right font-medium truncate max-w-[210px]">
                        {obj.title}
                        {c.costPerOutcomeUsd !== null && c.costPerOutcomeUsd !== undefined
                          ? ` (${formatUsd(c.costPerOutcomeUsd, 2)}/res)`
                          : c.confirmedOutcomes
                            ? ` (${formatInteger(c.confirmedOutcomes)} res)`
                            : ""}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[var(--text-muted)] shrink-0">Limit</span>
                      <span className="text-right text-[var(--text-secondary)] truncate max-w-[210px]">
                        {c.secondaryConstraint ? humanizeToken(c.secondaryConstraint) : "Standard limit"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[var(--text-muted)] shrink-0">Period</span>
                      <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {c.reportingPeriod}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-end text-xs font-medium text-[var(--text-primary)] pt-1">
                    Open campaign details{" "}
                    <ArrowRight className="ml-1 h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                  </div>
                </div>
              </TransitionLink>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}
