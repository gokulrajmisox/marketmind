"use client";

import React from "react";
import { Layers } from "lucide-react";
import {
  groupComparisonArms,
  summarizeIdentifierHeavyText,
} from "@/lib/formatters";
import { humanizeToken } from "@/lib/utils";
import { MotionDisclosure } from "@/components/motion/MotionDisclosure";
import { StatusBadge } from "@/components/StatusBadge";

/**
 * Formats recommendation rationale text cleanly: when the engine outputs long comma-separated
 * lists of raw placement identifiers (ad_XX__Market (scope_YY)), condenses them in the
 * primary paragraph into a concise market/ad summary while preserving all raw scope records
 * inside an accessible expandable disclosure.
 */
export function ReadableRationale({ text }: { text: string }) {
  const formatted = summarizeIdentifierHeavyText(text);

  if (!formatted.hasCondensedIdentifiers || !formatted.grouped) {
    return (
      <p className="text-pretty text-sm leading-relaxed text-[var(--text-primary)]">
        {formatted.originalText}
      </p>
    );
  }

  return (
    <div className="space-y-3" data-testid="readable-rationale">
      <p className="text-pretty text-sm leading-relaxed text-[var(--text-primary)]">
        {formatted.conciseText}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {formatted.grouped.marketGroups.slice(0, 6).map((group) => (
          <div
            key={group.market}
            className="rounded-md border bg-[var(--bg-secondary)]/45 px-3 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--text-primary)] truncate">
                {group.market}
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0 tabular-nums">
                {group.count} scope{group.count === 1 ? "" : "s"}
              </span>
            </div>
            {group.adIds.length > 0 && (
              <p className="mt-0.5 font-mono text-[10px] text-[var(--text-secondary)] truncate">
                Ads: {group.adIds.join(", ")}
              </p>
            )}
          </div>
        ))}
      </div>

      <MotionDisclosure
        summary={
          <span>
            Inspect all {formatted.grouped.totalEntries} placement scopes &amp; original rationale text
          </span>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-2">
            {formatted.grouped.marketGroups.map((group) => (
              <div
                key={group.market}
                className="rounded border bg-[var(--bg-surface)] p-2.5 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-primary)]">{group.market}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                    {group.adIds.length} ad{group.adIds.length === 1 ? "" : "s"} · {group.count} scope
                    {group.count === 1 ? "" : "s"}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-[var(--text-secondary)] break-words">
                  {group.rawEntries.join(", ")}
                </p>
              </div>
            ))}
          </div>
          <div className="border-t pt-2.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">
              Original Source Rationale
            </p>
            <p className="font-mono text-[11px] text-[var(--text-secondary)] leading-relaxed break-words">
              {formatted.originalText}
            </p>
          </div>
        </div>
      </MotionDisclosure>
    </div>
  );
}

/**
 * Renders structured comparison items (completed split tests & proposed follow-up experiments),
 * grouping large multi-scope arm arrays by Market and Ad ID with expandable raw scope provenance.
 */
export function ComparisonList({
  comparisons,
}: {
  comparisons: Array<Record<string, unknown>>;
}) {
  if (!comparisons || comparisons.length === 0) return null;

  return (
    <div className="space-y-3" data-testid="comparison-list">
      {comparisons.map((cmp, idx) => {
        const statusStr = String(cmp.status ?? "proposed");
        const isAnalyzed = statusStr === "analyzed";
        const comparisonId = cmp.comparison_id ? String(cmp.comparison_id) : null;

        const rawArms = Array.isArray(cmp.arms)
          ? cmp.arms.map((a) => String(a))
          : [];
        const groupedArms = rawArms.length > 0 ? groupComparisonArms(rawArms) : null;

        const varied = Array.isArray(cmp.varied)
          ? cmp.varied.map((v) => summarizeIdentifierHeavyText(String(v)).conciseText)
          : cmp.varied
            ? [summarizeIdentifierHeavyText(String(cmp.varied)).conciseText]
            : [];
        const heldFixed = Array.isArray(cmp.held_fixed)
          ? cmp.held_fixed.map((v) => summarizeIdentifierHeavyText(String(v)).conciseText)
          : cmp.held_fixed
            ? [summarizeIdentifierHeavyText(String(cmp.held_fixed)).conciseText]
            : [];

        const findingFormatted = cmp.finding
          ? summarizeIdentifierHeavyText(String(cmp.finding))
          : null;
        const ruleFormatted = cmp.decision_rule
          ? summarizeIdentifierHeavyText(String(cmp.decision_rule))
          : null;

        return (
          <div
            key={`${comparisonId ?? "cmp"}-${idx}`}
            className="rounded-md border p-4 bg-[var(--bg-secondary)]/40 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-[var(--accent-dark)] shrink-0" aria-hidden="true" />
                <span className="font-semibold text-[var(--text-primary)]">
                  {isAnalyzed ? "Completed Split Comparison" : "Proposed Follow-up Comparison"}
                </span>
                {comparisonId && (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    · {comparisonId}
                  </span>
                )}
              </div>
              <StatusBadge tone={isAnalyzed ? "success" : "accent"}>
                {humanizeToken(statusStr)}
              </StatusBadge>
            </div>

            {findingFormatted && (
              <p className="text-[var(--text-primary)] leading-relaxed">
                {findingFormatted.conciseText}
              </p>
            )}

            {ruleFormatted && (
              <p className="text-[var(--text-secondary)] leading-relaxed">
                <strong className="text-[var(--text-primary)]">Success rule:</strong>{" "}
                {ruleFormatted.conciseText}
              </p>
            )}

            {(varied.length > 0 || heldFixed.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {varied.length > 0 && (
                  <div className="rounded border bg-[var(--bg-surface)] px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Changed Element
                    </p>
                    <p className="mt-0.5 text-[var(--text-primary)]">{varied.join(", ")}</p>
                  </div>
                )}
                {heldFixed.length > 0 && (
                  <div className="rounded border bg-[var(--bg-surface)] px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Held Fixed
                    </p>
                    <p className="mt-0.5 text-[var(--text-secondary)]">{heldFixed.join(" · ")}</p>
                  </div>
                )}
              </div>
            )}

            {groupedArms && groupedArms.totalEntries > 0 && (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-secondary)]">
                    Comparison Scope Summary
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {groupedArms.summaryText}
                  </span>
                </div>

                {groupedArms.isMultiScope && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {groupedArms.marketGroups.slice(0, 4).map((mg) => (
                      <div
                        key={mg.market}
                        className="rounded border bg-[var(--bg-surface)] px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[var(--text-primary)] truncate">
                            {mg.market}
                          </p>
                          <p className="font-mono text-[10px] text-[var(--text-muted)] truncate">
                            {mg.adIds.join(", ")}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] text-[var(--text-secondary)] shrink-0 tabular-nums">
                          {mg.count} scope{mg.count === 1 ? "" : "s"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {groupedArms.totalEntries > 2 && (
                  <MotionDisclosure
                    summary={
                      <span>
                        View all {groupedArms.totalEntries} original comparison scopes &amp; arm IDs
                      </span>
                    }
                  >
                    <div className="space-y-2">
                      {groupedArms.marketGroups.map((mg) => (
                        <div
                          key={mg.market}
                          className="rounded border bg-[var(--bg-surface)] p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[var(--text-primary)]">
                              {mg.market}
                            </span>
                            <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                              {mg.count} placement{mg.count === 1 ? "" : "s"}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-[var(--text-secondary)] break-words">
                            {mg.rawEntries.join(", ")}
                          </p>
                        </div>
                      ))}
                    </div>
                  </MotionDisclosure>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
