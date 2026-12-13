import React from "react";
import { Film } from "lucide-react";
import { getBrandMonogram } from "@/lib/formatters";
import { cn, describeObjective } from "@/lib/utils";

/**
 * Editorial fallback surface for campaigns that do not have a static image thumbnail
 * (e.g. video-only or text-only creative catalogs). Displays a typographic brand monogram
 * and campaign objective on a consistent neutral architectural grid without fabricating imagery.
 */
export function CampaignCreativeFallback({
  brand,
  objective,
  adsCount,
  compact = false,
  className,
}: {
  brand: string;
  objective?: string | null;
  adsCount?: number;
  compact?: boolean;
  className?: string;
}) {
  const monogram = getBrandMonogram(brand);
  const objectiveCopy = describeObjective(objective);

  return (
    <div
      role="img"
      aria-label={`${brand} campaign preview placeholder — no static image thumbnail. Objective: ${objectiveCopy.title}.${adsCount ? ` ${adsCount} ad creative${adsCount === 1 ? "" : "s"} available inside.` : ""}`}
      data-testid="campaign-creative-fallback"
      className={cn(
        "relative flex h-full w-full flex-col justify-between overflow-hidden bg-[var(--bg-secondary)] p-4 select-none",
        compact ? "p-3.5" : "p-5",
        className,
      )}
    >
      {/* Subtle architectural hairline grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--border-subtle) 1px, transparent 1px), linear-gradient(to bottom, var(--border-subtle) 1px, transparent 1px)",
          backgroundSize: "28px 28px",
        }}
      />

      <div className="relative z-10 flex items-center justify-between gap-2 pt-7">
        <div className="flex items-center gap-3 min-w-0">
          <div
            aria-hidden="true"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-sm font-semibold tracking-wider text-[var(--text-primary)] shadow-xs"
          >
            {monogram}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)] truncate">{brand}</p>
            <p className="text-[11px] text-[var(--text-secondary)] line-clamp-1">
              {objectiveCopy.title}
            </p>
          </div>
        </div>
      </div>

      <div className="relative z-10 mt-auto flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1.5 truncate">
          <Film className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          No static thumbnail · Video/text ads inside
        </span>
        {typeof adsCount === "number" && adsCount > 0 && (
          <span className="font-mono shrink-0 tabular-nums">
            {adsCount} ad{adsCount === 1 ? "" : "s"}
          </span>
        )}
      </div>
    </div>
  );
}
