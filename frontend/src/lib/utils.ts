import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatUsd(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}%`;
}

export function formatInteger(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

export function humanizeToken(token: string | null | undefined): string {
  if (!token) return "—";
  return token
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Plain-English label for marketing objectives (no optimizer jargon) */
export function describeObjective(objective: string | null | undefined): {
  title: string;
  explanation: string;
} {
  switch (objective) {
    case "cost_per_outcome":
      return {
        title: "Lower cost per verified result",
        explanation: "Spend divided by verified customer actions.",
      };
    case "net_value":
      return {
        title: "Maximize net campaign return",
        explanation: "Verified customer value minus ad spend.",
      };
    case "max_confirmed_outcomes":
      return {
        title: "Maximize verified outcomes",
        explanation: "Total confirmed results within the budget and limit.",
      };
    default:
      return {
        title: humanizeToken(objective),
        explanation: "Measured client business outcome.",
      };
  }
}

/** Translates raw constraint strings into natural language */
export function describeConstraint(
  metric: string | null | undefined,
  operator: string | null | undefined,
  limitPct: number | null | undefined,
): string {
  if (!metric) return "Standard quality limit";
  const label = metric.replace(/_/g, " ");
  const opText =
    operator === "<="
      ? "at or below"
      : operator === ">="
        ? "at or above"
        : operator === "<"
          ? "under"
          : "above";
  return limitPct !== null && limitPct !== undefined
    ? `Keep ${label} ${opText} ${limitPct}%`
    : `Protect ${label}`;
}

export function formatCategoryLabel(category: string): string {
  const map: Record<string, string> = {
    increase_budget: "Fund placement",
    reduce_budget: "Reduce spend",
    reallocate_budget: "Split budget",
    test_new_creative: "Test creative change",
    monitor_performance: "Partial allocation",
    insufficient_evidence: "Hold — awaiting evidence",
    keep_budget_unallocated: "Keep unallocated",
  };
  return map[category] ?? humanizeToken(category);
}

export function formatStatusLabel(status: string): string {
  const map: Record<string, string> = {
    generated: "Draft",
    pending_review: "Needs review",
    approved: "Approved",
    rejected: "Rejected",
    modified: "Adjusted",
    implemented: "Confirmed live",
    outcome_recorded: "Outcome measured",
    evaluated: "Reviewed",
  };
  return map[status] ?? humanizeToken(status);
}
