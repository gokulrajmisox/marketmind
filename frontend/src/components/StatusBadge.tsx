import React from "react";
import { cn, formatCategoryLabel, formatStatusLabel } from "@/lib/utils";

type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

const TONE_STYLES: Record<Tone, string> = {
  neutral:
    "bg-[var(--bg-secondary)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
  accent:
    "bg-[#A8C987] text-[#20231F] border-[#668B4D]/35",
  success:
    "bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[var(--success)] border-[color-mix(in_srgb,var(--success)_28%,transparent)]",
  warning:
    "bg-[color-mix(in_srgb,var(--warning)_15%,transparent)] text-[var(--warning)] border-[color-mix(in_srgb,var(--warning)_30%,transparent)]",
  danger:
    "bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] text-[var(--danger)] border-[color-mix(in_srgb,var(--danger)_30%,transparent)]",
};

export function StatusBadge({
  tone = "neutral",
  children,
  className,
}: {
  tone?: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] font-medium tracking-tight whitespace-nowrap",
        TONE_STYLES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function LifecycleBadge({ status }: { status: string }) {
  const tone: Tone =
    status === "approved" || status === "implemented" || status === "evaluated"
      ? "success"
      : status === "outcome_recorded"
        ? "accent"
        : status === "rejected"
          ? "danger"
          : status === "modified" || status === "pending_review"
            ? "warning"
            : "neutral";
  return <StatusBadge tone={tone}>{formatStatusLabel(status)}</StatusBadge>;
}

export function CategoryBadge({ category }: { category: string }) {
  const tone: Tone =
    category === "increase_budget"
      ? "success"
      : category === "reallocate_budget" || category === "test_new_creative"
        ? "accent"
        : category === "insufficient_evidence" || category === "keep_budget_unallocated"
          ? "warning"
          : category === "reduce_budget"
            ? "danger"
            : "neutral";
  return <StatusBadge tone={tone}>{formatCategoryLabel(category)}</StatusBadge>;
}

export function PerformanceStatusBadge({
  status,
}: {
  status: "Scale" | "Watch" | "Reduce" | "Insufficient Data" | string;
}) {
  const tone: Tone =
    status === "Scale"
      ? "success"
      : status === "Watch"
        ? "warning"
        : status === "Reduce"
          ? "danger"
          : "neutral";
  return <StatusBadge tone={tone}>{status}</StatusBadge>;
}
