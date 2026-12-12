"use client";

import React, { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowUpRight, CheckCircle2, Clock } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { TransitionLink } from "@/components/MotionSystem";
import { LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import { getCampaigns, getHistory } from "@/lib/api";
import type { CampaignListItem, HistoryEventItem } from "@/lib/types";
import { formatPct, formatUsd, humanizeToken } from "@/lib/utils";

export default function HistoryPage() {
  const [history, setHistory] = useState<HistoryEventItem[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
  const [campaignId, setCampaignId] = useState("all");
  const [status, setStatus] = useState("all");
  const [dateFilter, setDateFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const prefersReduced = useReducedMotion();

  useEffect(() => {
    getCampaigns()
      .then((r) => setCampaigns(r.campaigns))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    getHistory({ campaignId, status, date: dateFilter })
      .then((r) => setHistory(r.history))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load history"))
      .finally(() => setLoading(false));
  }, [campaignId, status, dateFilter]);

  return (
    <AppShell
      title="History"
      subtitle="See what was recommended, what your team approved or declined, and measured outcomes once live."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            aria-label="Filter history by campaign"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
          >
            <option value="all">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c.campaignId} value={c.campaignId}>
                {c.brand} — {c.title}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter history by status"
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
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
            className="min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs font-mono"
          />
        </div>
      }
    >
      {loading && (
        <div className="mm-surface rounded-lg h-80 animate-pulse bg-[var(--bg-secondary)]/70" aria-busy="true" />
      )}
      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 text-sm text-[var(--danger)]">{error}</div>
      )}
      {!loading && !error && history.length === 0 && (
        <div className="mm-surface rounded-lg p-12 text-center text-sm text-[var(--text-muted)]">
          No historical events match your current filters.
        </div>
      )}

      {!loading && !error && history.length > 0 && (
        <div className="space-y-4">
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
                <span className="text-sm font-semibold block">{ev.brand}</span>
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
                      <span className="font-semibold inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />
                        Measured Outcome
                      </span>
                      <StatusBadge
                        tone={ev.actualOutcome.metSecondaryLimit === false ? "danger" : "success"}
                      >
                        {ev.actualOutcome.metSecondaryLimit === false ? "Limit Missed" : "Observed"}
                      </StatusBadge>
                    </div>
                    <p className="font-mono text-[11px] tabular-nums">
                      Spend {formatUsd(ev.actualOutcome.observedSpendUsd)} ·{" "}
                      {ev.actualOutcome.qualifyingOutcomes} verified · Quality{" "}
                      {formatPct(ev.actualOutcome.observedSecondaryPct)}
                    </p>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <Clock className="h-3.5 w-3.5" /> No post-launch result recorded yet
                  </span>
                )}

                <TransitionLink
                  href={`/recommendations/${ev.caseId}`}
                  className="group inline-flex min-h-[36px] items-center gap-1 text-xs font-medium hover:underline"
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
