"use client";

import React, { useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronLeft, ChevronRight, FileText, Film, Image as ImageIcon, Play } from "lucide-react";
import type { CreativeAsset } from "@/lib/types";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./StatusBadge";

interface VideoSegmentHint {
  segmentReportId: string;
  segmentStartMs: number;
  segmentEndMs: number;
  playbacksAtStart: number;
  playbacksAtEnd: number;
  ctaClicks: number | null;
}

export function CreativePreview({
  creative,
  segments = [],
  compact = false,
  highlightTimestamp,
}: {
  creative: CreativeAsset;
  segments?: VideoSegmentHint[];
  compact?: boolean;
  highlightTimestamp?: string | null;
}) {
  const [slide, setSlide] = useState(0);
  const [imgError, setImgError] = useState(false);
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const prefersReduced = useReducedMotion();

  const mediaUrls = creative.mediaUrls ?? [];
  const hasMedia = mediaUrls.length > 0 && !imgError;

  const jumpToMs = (segmentId: string, ms: number) => {
    setActiveSegmentId(segmentId);
    if (videoRef.current) {
      videoRef.current.currentTime = ms / 1000;
      void videoRef.current.play().catch(() => {});
    }
  };

  return (
    <div className="mm-surface mm-card-interactive overflow-hidden rounded-lg flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5 bg-[var(--bg-secondary)]/60">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-xs font-medium text-[var(--text-primary)]">
            {creative.adId}
          </span>
          <StatusBadge tone={creative.adSource === "peer" ? "warning" : "neutral"}>
            {creative.adSource === "peer" ? "Peer Benchmark" : "Campaign Ad"}
          </StatusBadge>
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
          {creative.mediaType === "video" && <Film className="h-3.5 w-3.5" />}
          {(creative.mediaType === "image" || creative.mediaType === "carousel") && (
            <ImageIcon className="h-3.5 w-3.5" />
          )}
          {creative.mediaType === "text_only" && <FileText className="h-3.5 w-3.5" />}
          {creative.mediaType.replace("_", " ")}
        </span>
      </div>

      {/* Media viewport with crisp light/dark outline */}
      <div
        className={cn(
          "relative bg-[var(--bg-secondary)] mm-media-outline flex items-center justify-center overflow-hidden",
          compact ? "h-44" : "h-64",
        )}
      >
        {creative.mediaType === "video" && hasMedia ? (
          <video
            ref={videoRef}
            src={mediaUrls[0]}
            controls
            preload="metadata"
            className="h-full w-full object-contain bg-black/90"
          />
        ) : (creative.mediaType === "image" || creative.mediaType === "carousel") && hasMedia ? (
          <>
            <AnimatePresence mode="wait" initial={false}>
              <motion.img
                key={mediaUrls[slide] ?? mediaUrls[0]}
                src={mediaUrls[slide] ?? mediaUrls[0]}
                alt={`${creative.brand} ${creative.adId} creative frame ${slide + 1}`}
                onError={() => setImgError(true)}
                initial={prefersReduced ? { opacity: 1 } : { opacity: 0.45, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={prefersReduced ? { opacity: 1 } : { opacity: 0.45 }}
                transition={{ duration: prefersReduced ? 0.01 : 0.18 }}
                className="h-full w-full object-contain"
                loading="lazy"
              />
            </AnimatePresence>
            {mediaUrls.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setSlide((s) => (s - 1 + mediaUrls.length) % mediaUrls.length)}
                  aria-label="Previous carousel frame"
                  className="absolute left-2 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-surface)]/92 border text-[var(--text-primary)] shadow-sm hover:bg-[var(--bg-surface)] active:scale-[0.96] transition-[transform,background-color] duration-150"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSlide((s) => (s + 1) % mediaUrls.length)}
                  aria-label="Next carousel frame"
                  className="absolute right-2 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-surface)]/92 border text-[var(--text-primary)] shadow-sm hover:bg-[var(--bg-surface)] active:scale-[0.96] transition-[transform,background-color] duration-150"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <span className="absolute bottom-2 right-2 rounded bg-[var(--bg-surface)]/92 px-2 py-0.5 font-mono text-[11px] tabular-nums border">
                  {slide + 1} / {mediaUrls.length}
                </span>
              </>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center justify-center px-6 text-center gap-2">
            <FileText className="h-6 w-6 text-[var(--text-muted)]" />
            <p className="font-mono text-xs text-[var(--text-muted)]">
              {creative.mediaType === "text_only"
                ? "Text-only placement (no image or video asset)"
                : "Creative media file unavailable in local workspace"}
            </p>
          </div>
        )}
      </div>

      {/* Copy & CTA */}
      <div className="p-3.5 flex flex-col gap-2.5 flex-1">
        {creative.adCopy ? (
          <p className="text-sm leading-relaxed text-[var(--text-primary)] line-clamp-4">
            {creative.adCopy}
          </p>
        ) : (
          <p className="text-xs italic text-[var(--text-muted)]">No ad body copy recorded.</p>
        )}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 border-t">
          <span className="font-mono text-[11px] text-[var(--text-secondary)]">
            {creative.brand}
          </span>
          {creative.cta ? (
            <span className="rounded border px-2 py-0.5 font-mono text-[11px] font-medium bg-[var(--bg-secondary)]">
              CTA: {creative.cta}
            </span>
          ) : (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">No CTA button</span>
          )}
        </div>

        {highlightTimestamp && (
          <div className="rounded border border-[#668B4D]/35 bg-[var(--accent-soft)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--accent-dark)]">
            Referenced window: {highlightTimestamp}
          </div>
        )}

        {segments.length > 0 && (
          <div className="pt-2 border-t space-y-1.5">
            <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              Video Segment Retention
            </p>
            <div className="flex flex-wrap gap-1.5">
              {segments.slice(0, 6).map((seg) => {
                const sSec = (seg.segmentStartMs / 1000).toFixed(0);
                const eSec = (seg.segmentEndMs / 1000).toFixed(0);
                const isSelected = activeSegmentId === seg.segmentReportId;
                return (
                  <button
                    key={seg.segmentReportId}
                    type="button"
                    onClick={() => jumpToMs(seg.segmentReportId, seg.segmentStartMs)}
                    className={cn(
                      "inline-flex min-h-[34px] items-center gap-1 rounded border px-2.5 py-1 font-mono text-[11px] transition-[background-color,border-color,transform] duration-150 active:scale-[0.96]",
                      isSelected
                        ? "border-[var(--accent-dark)] bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                        : "hover:bg-[var(--bg-secondary)]",
                    )}
                  >
                    <Play className="h-3 w-3" />
                    {sSec}s–{eSec}s · {seg.ctaClicks ?? 0} CTA
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
