"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Search, X } from "lucide-react";
import { getCampaigns, getDecisions } from "@/lib/api";
import type { CampaignListItem, DecisionListItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useMotionSystem } from "./MotionSystem";

const STATIC_ROUTES = [
  { label: "Overview", sub: "Portfolio budget, results & priority actions", href: "/overview" },
  { label: "Campaigns", sub: "Client campaigns, creative previews & markets", href: "/campaigns" },
  { label: "Recommendations", sub: "Actionable budget moves & evidence review", href: "/recommendations" },
  { label: "History", sub: "Approved choices, rejections & real outcomes", href: "/history" },
  { label: "Product Story", sub: "MarketMind narrative showcase", href: "/" },
];

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { navigate } = useMotionSystem();
  const prefersReduced = useReducedMotion();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
  const [decisions, setDecisions] = useState<DecisionListItem[]>([]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    Promise.all([getCampaigns(), getDecisions({ limit: 45 })])
      .then(([c, d]) => {
        if (!active) return;
        setCampaigns(c.campaigns);
        setDecisions(d.decisions);
      })
      .catch(() => {});
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const routes = STATIC_ROUTES.filter(
      (r) => !q || r.label.toLowerCase().includes(q) || r.sub.toLowerCase().includes(q),
    ).map((r) => ({ ...r, kind: "View" }));

    const camps = campaigns
      .filter(
        (c) =>
          !q ||
          c.brand.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q) ||
          c.campaignId.toLowerCase().includes(q),
      )
      .slice(0, 6)
      .map((c) => ({
        label: c.title,
        sub: `${c.brand} · $${(c.totalBudgetUsd ?? 0).toLocaleString()} budget`,
        href: `/campaigns/${c.campaignId}`,
        kind: "Campaign",
      }));

    const decs = decisions
      .filter(
        (d) =>
          !q ||
          d.caseId.toLowerCase().includes(q) ||
          d.brand.toLowerCase().includes(q) ||
          d.campaignTitle.toLowerCase().includes(q) ||
          d.summary.toLowerCase().includes(q),
      )
      .slice(0, 6)
      .map((d) => ({
        label: `${d.brand} · ${d.campaignTitle}`,
        sub: d.summary,
        href: `/recommendations/${d.caseId}`,
        kind: "Recommendation",
      }));

    return [...routes, ...camps, ...decs];
  }, [query, campaigns, decisions]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown" && items.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % items.length);
      } else if (e.key === "ArrowUp" && items.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      } else if (e.key === "Enter" && items[activeIndex]) {
        e.preventDefault();
        onClose();
        navigate(items[activeIndex].href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, activeIndex, onClose, navigate]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReduced ? 0.04 : 0.16 }}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.div
            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -12 }}
            animate={prefersReduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -8 }}
            transition={
              prefersReduced
                ? { duration: 0.04 }
                : { type: "spring", stiffness: 440, damping: 34, mass: 0.8 }
            }
            className="mm-surface w-full max-w-xl rounded-xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 border-b px-4 py-3">
              <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search campaigns, recommendations, or pages..."
                aria-label="Quick search input"
                className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close command palette"
                className="flex h-9 w-9 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] transition-colors active:scale-[0.96]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y">
              {items.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
                  No matching campaigns, recommendations, or views found.
                </p>
              ) : (
                items.map((item, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={`${item.kind}-${item.href}-${item.label}`}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onClose();
                        navigate(item.href);
                      }}
                      className={cn(
                        "group flex w-full min-h-[48px] items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors duration-100",
                        selected ? "bg-[var(--bg-secondary)]" : "hover:bg-[var(--bg-secondary)]/60",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                            {item.kind}
                          </span>
                          <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                            {item.label}
                          </span>
                        </div>
                        <p className="truncate text-xs text-[var(--text-secondary)]">{item.sub}</p>
                      </div>
                      <ArrowRight
                        className={cn(
                          "h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150",
                          selected && "translate-x-0.5 text-[var(--text-primary)]",
                        )}
                      />
                    </button>
                  );
                })
              )}
            </div>
            <div className="border-t bg-[var(--bg-secondary)]/45 px-4 py-2 flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)]">
              <span>Use ↑ ↓ to navigate · Enter to open</span>
              <span>Esc to close</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
