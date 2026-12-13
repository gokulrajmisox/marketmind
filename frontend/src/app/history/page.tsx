"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  FilterX,
  RefreshCw,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { TransitionLink } from "@/components/MotionSystem";
import { LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import { useWorkspace } from "@/components/WorkspaceProvider";
import { getHistory, isAbortError } from "@/lib/api";
import type { HistoryEventItem } from "@/lib/types";
import { formatPct, formatStatusLabel, formatUsd, humanizeToken } from "@/lib/utils";

export default function HistoryPage() {
  const {
    selectedCampaignId,
    setSelectedCampaignId,
    clients,
    selectedClientLabel,
  } = useWorkspace();

  const [history, setHistory] = useState<HistoryEventItem[]>([]);
  const [status, setStatus] = useState("all");
  const [dateFilter, setDateFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const prefersReduced = useReducedMotion();

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadHistory = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);

    getHistory(
      {
        campaignId: selectedCampaignId,
        status,
        date: dateFilter,
      },
      { signal: controller.signal },
    )
      .then((r) => {
        if (reqId !== reqIdRef.current) return;
        setHistory(r.history);
        setError(null);
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : "Failed to load history");
      })
      .finally(() => {
        if (reqId !== reqIdRef.current) return;
        setLoading(false);
      });
  }, [selectedCampaignId, status, dateFilter]);

  useEffect(() => {
    loadHistory();
    return () => abortRef.current?.abort();
  }, [loadHistory]);

  const hasActiveFilters =
    selectedCampaignId !== "all" || status !== "all" || Boolean(dateFilter);

  const clearFilters = () => {
    setSelectedCampaignId("all");
    setStatus("all");
    setDateFilter("");
  };

  const activeFilterSummary: string[] = [];
  if (selectedCampaignId !== "all") activeFilterSummary.push(`Client: ${selectedClientLabel}`);
  if (status !== "all") activeFilterSummary.push(`Status: ${formatStatusLabel(status)}`);
  if (dateFilter) activeFilterSummary.push(`Date: ${dateFilter}`);

  return (
    <AppShell
      title="History"
      subtitle="See what was recommended, what your team approved or declined, and measured outcomes once live."
      actions={
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <select
            value={selectedCampaignId}
            onChange={(e) => setSelectedCampaignId(e.target.value)}
            aria-label="Filter history by campaign"
            data-testid="history-campaign-filter"
            className="min-h-[40px] flex-1 sm:flex-initial rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
          >
            <option value="all">
              All clients {clients.length > 0 ? `(${clients.length})` : ""}
            </option>
            {clients.map((c) => (
              <option key={c.campaignId} value={c.campaignId}>
                {c.brand} — {c.title}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter history by status"
            data-testid="history-status-filter"
            className="min-h-[40px] flex-1 sm:flex-initial rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
          >
            <option value="all">All statuses</option>
            <option value="pending_review">Needs review</option>
            <option value="approved">Approved</option>
            <option value="rejected">Declined</option>
            <option value="modified">Adjusted</option>
            <option value="implemented">Confirmed live</option>
            <option value="outcome_recorded">Outcome recorded</option>
          </select>
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="Filter history by date"
            data-testid="history-date-filter"
            className="min-h-[40px] flex-1 sm:flex-initial rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
          />
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              data-testid="history-clear-filters-toolbar"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-secondary)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors"
            >
              <FilterX className="h-3.5 w-3.5" />
              Reset
            </button>
          )}
        </div>
      }
    >
      {/* Active Filter Visibility Strip */}
      {hasActiveFilters && (
        <div
          data-testid="history-active-filters"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-[var(--bg-secondary)]/55 px-4 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2 text-[var(--text-primary)]">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
              Active filters:
            </span>
            {activeFilterSummary.map((label) => (
              <span
                key={label}
                className="rounded border bg-[var(--bg-surface)] px-2 py-0.5 font-medium text-[var(--text-primary)]"
              >
                {label}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={clearFilters}
            className="text-xs font-medium text-[var(--text-primary)] underline underline-offset-2 hover:opacity-80"
          >
            Clear all filters
          </button>
        </div>
      )}

      {loading && (
        <div className="space-y-3" aria-busy="true" aria-label="Loading decision history">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="mm-surface rounded-lg h-32 animate-pulse bg-[var(--bg-secondary)]/70"
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="mm-surface rounded-lg p-6 border-[var(--danger)] space-y-3"
        >
          <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
          <button
            type="button"
            onClick={loadHistory}
            className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!loading && !error && history.length === 0 && (
        <div
          data-testid="history-empty-state"
          className="mm-surface rounded-lg px-6 py-12 sm:px-10 text-center space-y-4"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border bg-[var(--bg-secondary)] text-[var(--text-primary)]">
            <Clock className="h-5 w-5" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              No decision history events match this view
            </h2>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              {hasActiveFilters
                ? `No recorded approvals, adjustments, or outcomes were found for ${activeFilterSummary.join(" · ")}.`
                : "Approved, declined, or adjusted recommendations will appear here as soon as your team logs a decision."}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                data-testid="history-empty-clear-filters"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90 transition-opacity"
              >
                <FilterX className="h-3.5 w-3.5" />
                Clear filters
              </button>
            )}
            <TransitionLink
              href="/recommendations"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] transition-colors"
            >
              Review Recommendations <ArrowRight className="h-3.5 w-3.5" />
            </TransitionLink>
          </div>
        </div>
      )}

      {!loading && !error && history.length > 0 && (
        <div className="space-y-4" data-testid="history-event-list">
          {history.map((ev, idx) => (
            <motion.div
              key={ev.auditId}
              initial={prefersReduced ? undefined : { opacity: 0, y: 6 }}
              animate={prefersReduced ? undefined : { opacity: 1, y: 0 }}
              transition={{
                duration: 0.2,
                delay: prefersReduced ? 0 : Math.min(idx, 6) * 0.025,
                ease: [0.22, 1, 0.36, 1],
              }}
              className="mm-surface mm-card-interactive rounded-lg p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start"
            >
              <div className="lg:col-span-3 space-y-1.5">
                <div className="flex items-center gap-2">
                  <LifecycleBadge status={ev.toStatus} />
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    v{ev.versionNumber}
                  </span>
                </div>
                <p className="font-mono text-xs text-[var(--text-secondary)]">
                  {ev.createdAt.slice(0, 10)}
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {ev.actor} · {humanizeToken(ev.eventType)}
                </p>
              </div>

              <div className="lg:col-span-5 space-y-1.5">
                <span className="text-sm font-semibold block text-[var(--text-primary)]">
                  {ev.brand}
                </span>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                  <strong>Proposed Move:</strong> {ev.summary}
                </p>
                {(ev.reasonText || ev.reasonCode) && (
                  <p className="text-xs text-[var(--text-secondary)]">
                    <strong>Decision Note:</strong>{" "}
                    {ev.reasonText ?? humanizeToken(ev.reasonCode)}
                  </p>
                )}
              </div>

              <div className="lg:col-span-4 flex flex-col sm:flex-row lg:flex-col items-start lg:items-end justify-between gap-2.5">
                {ev.actualOutcome ? (
                  <div className="rounded-md border p-3 bg-[var(--accent-soft)] w-full text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold inline-flex items-center gap-1 text-[var(--text-primary)]">
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />
                        Measured Outcome
                      </span>
                      <StatusBadge
                        tone={ev.actualOutcome.metSecondaryLimit === false ? "danger" : "success"}
                      >
                        {ev.actualOutcome.metSecondaryLimit === false ? "Limit Missed" : "Observed"}
                      </StatusBadge>
                    </div>
                    <p className="font-mono text-[11px] tabular-nums text-[var(--text-primary)]">
                      Spend {formatUsd(ev.actualOutcome.observedSpendUsd)} ·{" "}
                      {ev.actualOutcome.qualifyingOutcomes} verified · Quality{" "}
                      {formatPct(ev.actualOutcome.observedSecondaryPct)}
                    </p>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                    <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" /> No post-launch result
                    recorded yet
                  </span>
                )}

                <TransitionLink
                  href={`/recommendations/${ev.caseId}`}
                  className="group inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-[var(--text-primary)] hover:underline"
                >
                  Open Recommendation{" "}
                  <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </TransitionLink>
              </div>
            </motion.div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
