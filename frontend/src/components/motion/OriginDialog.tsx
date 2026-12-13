"use client";

import React, { useEffect, useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface OriginCoords {
  x: number;
  y: number;
}

export function captureOriginCoords(e?: React.MouseEvent | React.PointerEvent): OriginCoords | null {
  if (!e?.currentTarget) return null;
  const rect = e.currentTarget.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

/**
 * Origin-aware accessible dialog container: opens from the clicked trigger's relative coordinates,
 * traps Tab focus, supports immediate Escape/backdrop dismissal, and restores focus cleanly.
 */
export function OriginDialog({
  open,
  onClose,
  ariaLabel,
  origin,
  maxWidthClass = "max-w-md",
  children,
}: {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  origin?: OriginCoords | null;
  maxWidthClass?: string;
  children: React.ReactNode;
}) {
  const prefersReduced = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      const timer = window.setTimeout(() => {
        const focusable = dialogRef.current?.querySelector<HTMLElement>(
          "input, select, textarea, button:not([disabled]), [tabindex]:not([tabindex='-1'])",
        );
        focusable?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus?.();
      previousFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const dx =
    typeof window !== "undefined" && origin
      ? Math.max(-180, Math.min(180, origin.x - window.innerWidth / 2))
      : 0;
  const dy =
    typeof window !== "undefined" && origin
      ? Math.max(-160, Math.min(160, origin.y - window.innerHeight / 2))
      : -16;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReduced ? 0.04 : 0.18, ease: "easeOut" }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 dark:bg-black/78 px-4 backdrop-blur-xs"
        >
          <motion.div
            ref={dialogRef}
            onClick={(e) => e.stopPropagation()}
            initial={
              prefersReduced
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.92, x: dx * 0.28, y: dy * 0.28 }
            }
            animate={
              prefersReduced
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, x: 0, y: 0 }
            }
            exit={
              prefersReduced
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.95, x: dx * 0.16, y: dy * 0.16 }
            }
            transition={
              prefersReduced
                ? { duration: 0.04 }
                : { type: "spring", stiffness: 420, damping: 32, mass: 0.85 }
            }
            className={cn(
              "mm-surface relative w-full rounded-xl p-6 shadow-2xl ring-1 ring-[var(--border-strong)]",
              maxWidthClass,
            )}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${ariaLabel}`}
              className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition-colors active:scale-[0.96]"
            >
              <X className="h-4 w-4" />
            </button>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
