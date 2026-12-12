"use client";

import React, { useId, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Accessible animated disclosure component adapted from Motion Primitives Disclosure.
 * Combines smooth height expansion with secondary chevron follow-through and immediate user control.
 */
export function MotionDisclosure({
  summary,
  children,
  defaultOpen = false,
  className,
  triggerClassName,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  const prefersReduced = useReducedMotion();

  return (
    <div
      className={cn(
        "rounded-md border bg-[var(--bg-secondary)]/30 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]/60 transition-colors duration-150 active:scale-[0.99]",
          triggerClassName,
        )}
      >
        <span className="flex-1">{summary}</span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: open ? 180 : 0 }}
          transition={
            prefersReduced
              ? { duration: 0.01 }
              : { type: "spring", stiffness: 360, damping: 28 }
          }
          className="shrink-0 text-[var(--text-muted)]"
        >
          <ChevronDown className="h-4 w-4" />
        </motion.span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={contentId}
            initial={prefersReduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={prefersReduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={prefersReduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={
              prefersReduced
                ? { duration: 0.05 }
                : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }
            }
            className="overflow-hidden border-t"
          >
            <div className="p-4">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
