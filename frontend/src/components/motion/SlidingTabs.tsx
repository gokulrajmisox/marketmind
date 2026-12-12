"use client";

import React, { useId } from "react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export interface SlidingTabItem<T extends string = string> {
  key: T;
  label: React.ReactNode;
  badge?: React.ReactNode;
}

/**
 * Shared-layout animated tab / pill group adapted from Motion Primitives AnimatedBackground.
 * Provides fluid spring indicator continuity across tabs and filters with full keyboard & reduced-motion support.
 */
export function SlidingTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  layoutName,
  className,
  pillClassName,
  role = "tablist",
}: {
  items: Array<SlidingTabItem<T>>;
  value: T;
  onChange: (key: T) => void;
  ariaLabel: string;
  layoutName?: string;
  className?: string;
  pillClassName?: string;
  role?: "tablist" | "group";
}) {
  const uid = useId();
  const prefersReduced = useReducedMotion();
  const sharedId = `sliding-pill-${layoutName ?? uid}`;

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn("inline-flex flex-wrap items-center gap-1.5", className)}
    >
      {items.map((item) => {
        const selected = item.key === value;
        return (
          <button
            key={item.key}
            type="button"
            role={role === "tablist" ? "tab" : undefined}
            aria-selected={role === "tablist" ? selected : undefined}
            aria-pressed={role === "group" ? selected : undefined}
            onClick={() => onChange(item.key)}
            className={cn(
              "relative inline-flex min-h-[40px] items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium transition-colors duration-150 active:scale-[0.96]",
              selected
                ? "text-[var(--bg-primary)]"
                : "border bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              pillClassName,
            )}
          >
            {selected && (
              <motion.span
                layoutId={sharedId}
                aria-hidden="true"
                transition={
                  prefersReduced
                    ? { duration: 0.01 }
                    : { type: "spring", stiffness: 460, damping: 36, mass: 0.8 }
                }
                className="absolute inset-0 rounded-md bg-[var(--text-primary)] shadow-xs"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <span>{item.label}</span>
              {item.badge}
            </span>
          </button>
        );
      })}
    </div>
  );
}
