"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, Search } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { TransitionLink } from "@/components/MotionSystem";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { CategoryBadge, LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import { getDecisions } from "@/lib/api";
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

export default function RecommendationsPage() {
  const [decisions, setDecisions] = useState<DecisionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const handle = setTimeout(() => {
      setLoading(true);
      setError(null);
      getDecisions({ category, status, q: search, limit: 150 })
        .then((res) => setDecisions(res.decisions))
        .catch((err) => setError(err instanceof Error ? err.message : "Failed to load recommendations"))
        .finally(() => setLoading(false));
    }, 140);
    return () => clearTimeout(handle);
  }, [category, status, search]);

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
              className="w-full min-h-[40px] sm:w-64 rounded-md border bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs focus:outline-none focus:border-[var(--border-strong)]"
            />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter by status"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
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
            <p className="text-xs text-[var(--text-muted)]">Recommendations Shown</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums">
              <AnimatedNumber value={summaryStats.count} format={(n) => Math.round(n).toLocaleString("en-US")} />
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              {summaryStats.pendingCount} awaiting sign-off in this view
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
      <div className="mb-6">
        <SlidingTabs
          role="group"
          ariaLabel="Filter by recommendation category"
          layoutName="recommendation-category-tabs"
          items={CATEGORIES}
          value={category}
          onChange={setCategory}
        />
      </div>

      {loading && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="mm-surface rounded-lg h-24 animate-pulse bg-[var(--bg-secondary)]/70" />
          ))}
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 text-sm text-[var(--danger)]">{error}</div>
      )}

      {!loading && !error && decisions.length === 0 && (
        <div className="mm-surface rounded-lg p-12 text-center text-sm text-[var(--text-muted)]">
          No recommendations match your current filter.
        </div>
      )}

      {!loading && !error && decisions.length > 0 && (
        <div className="mm-surface rounded-lg divide-y overflow-hidden">
          {decisions.map((item) => {
            const allocated = Math.max(0, item.budgetUsd - item.unallocatedBudgetUsd);
            const pct = item.budgetUsd > 0 ? Math.min(100, Math.round((allocated / item.budgetUsd) * 100)) : 0;
            return (
              <TransitionLink
                key={item.caseId}
                href={`/recommendations/${item.caseId}`}
                className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-secondary)]/55 transition-colors duration-150 group active:scale-[0.995]"
              >
                <div className="min-w-0 space-y-1.5 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm">{item.brand}</span>
                    <span className="text-xs text-[var(--text-muted)] truncate max-w-xs">
                      {item.campaignTitle}
                    </span>
                    <CategoryBadge category={item.category} />
                    <LifecycleBadge status={item.status} />
                  </div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">{item.summary}</p>
                  <p className="text-xs text-[var(--text-secondary)] line-clamp-1">{item.question}</p>
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-5 shrink-0">
                  <div className="min-w-[130px]">
                    <div className="flex items-center justify-between gap-2 font-mono text-xs font-medium tabular-nums">
                      <span>{formatUsd(allocated)}</span>
                      <span className="text-[var(--text-muted)]">of {formatUsd(item.budgetUsd)}</span>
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
      )}
    </AppShell>
  );
}
