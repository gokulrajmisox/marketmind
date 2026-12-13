"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FilterX,
  RefreshCw,
  Search,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { CategoryBadge, LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import { useWorkspace } from "@/components/WorkspaceProvider";
import { getDecisions, isAbortError } from "@/lib/api";
import { paginateItems } from "@/lib/formatters";
import type { DecisionListItem } from "@/lib/types";
import { formatUsd } from "@/lib/utils";

const CATEGORIES = [
  { key: "all", label: "All" },
  { key: "increase_budget", label: "Fund placement" },
  { key: "reallocate_budget", label: "Split budget" },
  { key: "test_new_creative", label: "Test creative" },
  { key: "monitor_performance", label: "Partial allocation" },
  { key: "insufficient_evidence", label: "Awaiting evidence" },
  { key: "keep_budget_unallocated", label: "Keep unallocated" },
];

const PAGE_SIZES = [25, 50] as const;

export default function RecommendationsPage() {
  const { selectedCampaignId, setSelectedCampaignId, selectedClientLabel } = useWorkspace();

  const [decisions, setDecisions] = useState<DecisionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(25);

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const fetchDecisions = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);

    // Backend /api/v1/decisions supports limit up to 550 (no server-side offset/page parameter).
    // Fetch full filtered cohort and render one paginated slice at a time in the DOM.
    getDecisions(
      {
        campaignId: selectedCampaignId,
        category,
        status,
        q: search,
        limit: 550,
      },
      { signal: controller.signal },
    )
      .then((res) => {
        if (reqId !== reqIdRef.current) return;
        setDecisions(res.decisions);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : "Failed to load recommendations");
      })
      .finally(() => {
        if (reqId !== reqIdRef.current) return;
        setLoading(false);
      });
  }, [selectedCampaignId, category, status, search]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      fetchDecisions();
    }, 140);
    return () => {
      window.clearTimeout(handle);
      abortRef.current?.abort();
    };
  }, [fetchDecisions]);

  // Reset to page 1 whenever filters or page size change
  useEffect(() => {
    setPage(1);
  }, [selectedCampaignId, category, status, search, pageSize]);

  const summaryStats = useMemo(() => {
    let totalBudget = 0;
    let proposedSpend = 0;
    let pendingCount = 0;
    for (const d of decisions) {
      totalBudget += d.budgetUsd;
      proposedSpend += Math.max(0, d.budgetUsd - d.unallocatedBudgetUsd);
      if (d.status === "pending_review" || d.status === "generated") pendingCount += 1;
    }
    return {
      count: decisions.length,
      pendingCount,
      proposedSpend,
      reserved: Math.max(0, totalBudget - proposedSpend),
    };
  }, [decisions]);

  const paged = useMemo(
    () => paginateItems(decisions, page, pageSize),
    [decisions, page, pageSize],
  );

  const hasActiveFilters =
    selectedCampaignId !== "all" ||
    category !== "all" ||
    status !== "all" ||
    search.trim().length > 0;

  const clearFilters = () => {
    setSelectedCampaignId("all");
    setCategory("all");
    setStatus("all");
    setSearch("");
    setPage(1);
  };

  const pageNumbers = useMemo(() => {
    const total = paged.totalPages;
    const current = paged.currentPage;
    const pages: Array<number | "ellipsis"> = [];
    if (total <= 7) {
      for (let i = 1; i <= total; i += 1) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (current > 3) pages.push("ellipsis");
    const start = Math.max(2, current - 1);
    const end = Math.min(total - 1, current + 1);
    for (let i = start; i <= end; i += 1) pages.push(i);
    if (current < total - 2) pages.push("ellipsis");
    pages.push(total);
    return pages;
  }, [paged.currentPage, paged.totalPages]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), paged.totalPages);
    setPage(clamped);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  return (
    <AppShell
      title="Recommendations"
      subtitle="See what budget or creative changes are proposed, why evidence supports them, and approve or decline with full control."
      actions={
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search brand, campaign, summary..."
              aria-label="Search recommendations"
              data-testid="recommendations-search-input"
              className="w-full min-h-[40px] sm:w-64 rounded-md border bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
            />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter by status"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
          >
            <option value="all">All statuses</option>
            <option value="pending_review">Needs review</option>
            <option value="approved">Approved</option>
            <option value="modified">Adjusted</option>
            <option value="rejected">Declined</option>
            <option value="implemented">Confirmed live</option>
            <option value="outcome_recorded">Outcome recorded</option>
          </select>
        </div>
      }
    >
      {!loading && !error && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="mm-surface rounded-lg p-4">
            <p className="text-xs text-[var(--text-muted)]">Total Matching Cases</p>
            <p
              className="mt-1 font-mono text-xl font-semibold tabular-nums"
              data-testid="recommendations-total-count"
            >
              <AnimatedNumber
                value={summaryStats.count}
                format={(n) => Math.round(n).toLocaleString("en-US")}
              />
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              {summaryStats.pendingCount.toLocaleString("en-US")} awaiting sign-off
              {selectedCampaignId !== "all" ? ` · ${selectedClientLabel}` : ""}
            </p>
          </div>
          <div className="mm-surface rounded-lg p-4">
            <p className="text-xs text-[var(--text-muted)]">Recommended Spend</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--success)]">
              <AnimatedNumber value={summaryStats.proposedSpend} format={(n) => formatUsd(n)} />
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Backed by settled primary &amp; quality reports
            </p>
          </div>
          <div className="mm-surface rounded-lg p-4">
            <p className="text-xs text-[var(--text-muted)]">Protected Reserve</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--warning)]">
              <AnimatedNumber value={summaryStats.reserved} format={(n) => formatUsd(n)} />
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Held back due to caps or unsettled metrics
            </p>
          </div>
        </div>
      )}

      {/* Fluid sliding category filter pills */}
      <div className="mb-5">
        <SlidingTabs
          role="group"
          ariaLabel="Filter by recommendation category"
          layoutName="recommendation-category-tabs"
          items={CATEGORIES}
          value={category}
          onChange={setCategory}
        />
      </div>

      {/* Pagination & Range Toolbar */}
      {!loading && !error && decisions.length > 0 && (
        <div
          data-testid="recommendations-range-bar"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-[var(--bg-secondary)]/45 px-4 py-2.5 text-xs"
        >
          <p className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
            Showing{" "}
            <strong className="text-[var(--text-primary)]">
              {paged.startIndex.toLocaleString("en-US")}–{paged.endIndex.toLocaleString("en-US")}
            </strong>{" "}
            of{" "}
            <strong className="text-[var(--text-primary)]">
              {paged.totalItems.toLocaleString("en-US")}
            </strong>{" "}
            recommendations · Page {paged.currentPage} of {paged.totalPages}
          </p>

          <div className="flex items-center gap-2">
            <label
              htmlFor="recommendations-page-size"
              className="text-[11px] text-[var(--text-secondary)]"
            >
              Per page
            </label>
            <select
              id="recommendations-page-size"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="rounded border bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)]"
            >
              {PAGE_SIZES.map((sz) => (
                <option key={sz} value={sz}>
                  {sz}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {loading && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="mm-surface rounded-lg h-24 animate-pulse bg-[var(--bg-secondary)]/70"
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3">
          <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
          <button
            type="button"
            onClick={fetchDecisions}
            className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!loading && !error && decisions.length === 0 && (
        <div
          data-testid="recommendations-empty-state"
          className="mm-surface rounded-lg px-6 py-12 text-center space-y-3"
        >
          <p className="text-base font-semibold text-[var(--text-primary)]">
            No recommendations match your active filters
          </p>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Try clearing your search query, switching category or status, or expanding the Client Context scope.
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90"
            >
              <FilterX className="h-3.5 w-3.5" />
              Clear all filters
            </button>
          )}
        </div>
      )}

      {!loading && !error && paged.items.length > 0 && (
        <div className="space-y-4">
          <div
            data-testid="recommendations-list"
            className="mm-surface rounded-lg divide-y overflow-hidden"
          >
            {paged.items.map((item) => {
              const allocated = Math.max(0, item.budgetUsd - item.unallocatedBudgetUsd);
              const pct =
                item.budgetUsd > 0
                  ? Math.min(100, Math.round((allocated / item.budgetUsd) * 100))
                  : 0;
              return (
                <TransitionLink
                  key={item.caseId}
                  href={`/recommendations/${item.caseId}`}
                  data-testid="recommendation-row"
                  className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-secondary)]/55 transition-colors duration-150 group active:scale-[0.995]"
                >
                  <div className="min-w-0 space-y-1.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {item.caseId}
                      </span>
                      <span className="font-semibold text-sm">{item.brand}</span>
                      <span className="text-xs text-[var(--text-muted)] truncate max-w-xs">
                        {item.campaignTitle}
                      </span>
                      <CategoryBadge category={item.category} />
                      <LifecycleBadge status={item.status} />
                    </div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">{item.summary}</p>
                    <p className="text-xs text-[var(--text-secondary)] line-clamp-1">
                      {item.question}
                    </p>
                  </div>

                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-5 shrink-0">
                    <div className="min-w-[130px]">
                      <div className="flex items-center justify-between gap-2 font-mono text-xs font-medium tabular-nums">
                        <span>{formatUsd(allocated)}</span>
                        <span className="text-[var(--text-muted)]">
                          of {formatUsd(item.budgetUsd)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--accent-dark)] transition-[width] duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                        Due {item.decisionDeadline}
                      </p>
                    </div>

                    <div className="flex items-center gap-2.5">
                      {item.constraintStatus === "compliant" && (
                        <StatusBadge tone="success">
                          <CheckCircle2 className="h-3 w-3" /> Passes limits
                        </StatusBadge>
                      )}
                      {item.constraintStatus === "pending" && (
                        <StatusBadge tone="warning">
                          <Clock className="h-3 w-3" /> Awaiting data
                        </StatusBadge>
                      )}
                      {item.constraintStatus === "violation" && (
                        <StatusBadge tone="danger">
                          <AlertTriangle className="h-3 w-3" /> Quality limit hit
                        </StatusBadge>
                      )}
                      <ArrowRight className="h-4 w-4 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)]" />
                    </div>
                  </div>
                </TransitionLink>
              );
            })}
          </div>

          {/* Pagination Footer */}
          {paged.totalPages > 1 && (
            <nav
              aria-label="Recommendations pagination"
              data-testid="recommendations-pagination"
              className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-lg border bg-[var(--bg-surface)] px-4 py-3 text-xs"
            >
              <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                Showing {paged.startIndex.toLocaleString("en-US")}–
                {paged.endIndex.toLocaleString("en-US")} of{" "}
                {paged.totalItems.toLocaleString("en-US")}
              </span>

              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <button
                  type="button"
                  disabled={!paged.hasPrev}
                  onClick={() => goToPage(paged.currentPage - 1)}
                  data-testid="pagination-prev"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md border bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] disabled:opacity-40 disabled:pointer-events-none"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>

                {pageNumbers.map((entry, idx) =>
                  entry === "ellipsis" ? (
                    <span
                      key={`ellipsis-${idx}`}
                      className="px-2 text-[var(--text-muted)]"
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ) : (
                    <button
                      key={entry}
                      type="button"
                      aria-current={entry === paged.currentPage ? "page" : undefined}
                      onClick={() => goToPage(entry)}
                      className={`min-h-[36px] min-w-[36px] rounded-md border px-2.5 py-1.5 font-mono text-xs transition-colors ${
                        entry === paged.currentPage
                          ? "bg-[var(--text-primary)] text-[var(--bg-primary)] border-[var(--text-primary)] font-semibold"
                          : "bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
                      }`}
                    >
                      {entry}
                    </button>
                  ),
                )}

                <button
                  type="button"
                  disabled={!paged.hasNext}
                  onClick={() => goToPage(paged.currentPage + 1)}
                  data-testid="pagination-next"
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md border bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] disabled:opacity-40 disabled:pointer-events-none"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </nav>
          )}
        </div>
      )}
    </AppShell>
  );
}
