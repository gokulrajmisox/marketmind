"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Search } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { StatusBadge } from "@/components/StatusBadge";
import { getCampaigns, getEvidence } from "@/lib/api";
import type { CampaignListItem, EvidenceRecordItem } from "@/lib/types";

export default function EvidenceLibraryPage() {
  const [evidence, setEvidence] = useState<EvidenceRecordItem[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
  const [campaignId, setCampaignId] = useState("all");
  const [sourceTable, setSourceTable] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getCampaigns()
      .then((r) => setCampaigns(r.campaigns))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setLoading(true);
      getEvidence({ campaignId, sourceTable, q: search, limit: 150 })
        .then((r) => setEvidence(r.evidence))
        .catch((err) => setError(err instanceof Error ? err.message : "Failed to load evidence"))
        .finally(() => setLoading(false));
    }, 150);
    return () => clearTimeout(t);
  }, [campaignId, sourceTable, search]);

  return (
    <AppShell
      title="Evidence Library"
      subtitle="Trace every recommendation back to its source reports, creative deliveries, reporting windows, and A/B test comparisons."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search source ID, market, metric..."
              aria-label="Search evidence"
              className="w-56 rounded-md border bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs"
            />
          </div>
          <select
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            aria-label="Filter by campaign"
            className="rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
          >
            <option value="all">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c.campaignId} value={c.campaignId}>
                {c.brand} ({c.campaignId})
              </option>
            ))}
          </select>
          <select
            value={sourceTable}
            onChange={(e) => setSourceTable(e.target.value)}
            aria-label="Filter by source table"
            className="rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
          >
            <option value="all">All record types</option>
            <option value="outcome_reports">Outcome Reports</option>
            <option value="secondary_reports">Secondary Constraints</option>
            <option value="ab_tests">A/B Comparisons</option>
          </select>
        </div>
      }
    >
      {loading && <div className="mm-surface rounded-lg h-80 animate-pulse bg-[var(--bg-secondary)]/70" />}
      {!loading && error && <div className="mm-surface rounded-lg p-6 text-sm text-[var(--danger)]">{error}</div>}
      {!loading && !error && evidence.length === 0 && (
        <div className="mm-surface rounded-lg p-12 text-center text-sm text-[var(--text-muted)]">
          No evidence records match your filter.
        </div>
      )}

      {!loading && !error && evidence.length > 0 && (
        <div className="mm-surface rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-[var(--bg-secondary)]/60 font-mono text-[11px] uppercase text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Source Record</th>
                  <th className="px-4 py-3">Campaign / Creative</th>
                  <th className="px-4 py-3">Market</th>
                  <th className="px-4 py-3">Metric</th>
                  <th className="px-4 py-3">Observed Value</th>
                  <th className="px-4 py-3">Reporting Period</th>
                  <th className="px-4 py-3 text-right">Provenance</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {evidence.map((item) => (
                  <tr key={item.evidenceId} className="hover:bg-[var(--bg-secondary)]/40">
                    <td className="px-4 py-3 font-mono">
                      <span className="font-semibold block">{item.sourceId}</span>
                      <span className="text-[10px] text-[var(--text-muted)]">{item.sourceTable}</span>
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/campaigns/${item.campaignId}`} className="font-medium hover:underline">
                        {item.brand}
                      </Link>
                      <span className="block font-mono text-[11px] text-[var(--text-muted)]">
                        {item.creativeId ?? "—"} · {item.campaignId}
                      </span>
                    </td>
                    <td className="px-4 py-3">{item.market ?? "—"}</td>
                    <td className="px-4 py-3 max-w-xs">
                      <span className="font-mono text-[11px] block">{item.metric}</span>
                      <span className="text-[11px] text-[var(--text-secondary)] line-clamp-1">
                        {item.detail}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <StatusBadge
                          tone={
                            item.status === "confirmed"
                              ? "success"
                              : item.status === "pending"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {item.status}
                        </StatusBadge>
                        <span className="font-mono text-[11px]">{item.valueDisplay}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                      {item.reportingPeriod}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {item.caseId ? (
                        <Link
                          href={`/recommendations/${item.caseId}`}
                          className="inline-flex items-center gap-1 font-mono text-[11px] font-medium hover:underline"
                        >
                          {item.caseId} <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      ) : (
                        <Link
                          href={`/campaigns/${item.campaignId}`}
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)] hover:underline"
                        >
                          Campaign <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </AppShell>
  );
}
