"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { motion, useReducedMotion, type HTMLMotionProps } from "motion/react";
import { cn } from "@/lib/utils";

type Variant = "primary" | "accent" | "secondary" | "danger" | "darkOutline";

const VARIANT_STYLES: Record<Variant, string> = {
  primary:
    "bg-[var(--text-primary)] text-[var(--bg-primary)] hover:opacity-92 shadow-xs",
  accent:
    "bg-[#A8C987] text-[#20231F] font-semibold hover:brightness-95 shadow-xs border border-[#668B4D]/35",
  secondary:
    "border bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]",
  danger:
    "border border-[var(--danger)]/50 bg-[var(--bg-surface)] text-[var(--danger)] hover:bg-[var(--danger)]/10",
  darkOutline:
    "border border-[#3E453E] bg-[#222722] text-[#F5F4F0] hover:bg-[#2C332C]",
};

/**
 * Tactile interactive button enforcing Fitts's Law (min 40px target), Squash & Stretch (scale 0.96),
 * Doherty Threshold immediate pending indicator, and anticipation/follow-through icon motion.
 */
export function TactileButton({
  variant = "secondary",
  busy = false,
  busyLabel,
  icon,
  children,
  className,
  disabled,
  ...rest
}: {
  variant?: Variant;
  busy?: boolean;
  busyLabel?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
} & Omit<HTMLMotionProps<"button">, "children">) {
  const prefersReduced = useReducedMotion();
  const isDisabled = Boolean(disabled || busy);

  return (
    <motion.button
      type="button"
      whileTap={isDisabled || prefersReduced ? undefined : { scale: 0.96 }}
      whileHover={isDisabled || prefersReduced ? undefined : { y: -0.5 }}
      transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
      disabled={isDisabled}
      aria-busy={busy || undefined}
      className={cn(
        "group inline-flex min-h-[40px] items-center justify-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium transition-[background-color,border-color,opacity,box-shadow] duration-150 disabled:opacity-45 disabled:cursor-not-allowed select-none",
        VARIANT_STYLES[variant],
        className,
      )}
      {...rest}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
      ) : icon ? (
        <span
          aria-hidden="true"
          className="inline-flex shrink-0 transition-transform duration-150 group-hover:scale-105"
        >
          {icon}
        </span>
      ) : null}
      <span>{busy && busyLabel ? busyLabel : children}</span>
    </motion.button>
  );
}
