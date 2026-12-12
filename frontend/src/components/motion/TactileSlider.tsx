"use client";

import React, { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * Accessible range control with rubber-band boundary cue and origin-aware floating value indicator.
 */
export function TactileSlider({
  value,
  min = 0,
  max = 100,
  step = 5,
  limitValue,
  disabled = false,
  ariaLabel,
  onChange,
  formatValue = (v) => `$${v}`,
  className,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  limitValue?: number | null;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (next: number) => void;
  formatValue?: (v: number) => string;
  className?: string;
}) {
  const prefersReduced = useReducedMotion();
  const [dragging, setDragging] = useState(false);
  const [nudge, setNudge] = useState(0);

  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const overCap = limitValue !== null && limitValue !== undefined && value > limitValue;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    onChange(next);
    if (!prefersReduced && (next <= min || next >= max || (limitValue && next > limitValue))) {
      setNudge(next <= min ? -3 : 3);
      window.setTimeout(() => setNudge(0), 140);
    }
  };

  return (
    <motion.div
      animate={prefersReduced ? undefined : { x: nudge }}
      transition={{ type: "spring", stiffness: 500, damping: 24 }}
      className={cn("relative pt-5 pb-1 flex-1", className)}
    >
      {/* Floating origin-aware thumb tooltip */}
      <motion.span
        aria-hidden="true"
        initial={false}
        animate={{
          opacity: dragging ? 1 : 0,
          y: dragging ? -2 : 4,
          scale: dragging ? 1 : 0.92,
        }}
        transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
        style={{ left: `${ratio * 100}%` }}
        className={cn(
          "pointer-events-none absolute top-0 -translate-x-1/2 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium shadow-sm whitespace-nowrap",
          overCap
            ? "bg-[var(--danger)] text-white"
            : "bg-[var(--text-primary)] text-[var(--bg-primary)]",
        )}
      >
        {formatValue(value)}
      </motion.span>

      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onPointerDown={() => setDragging(true)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onFocus={() => setDragging(true)}
        onBlur={() => setDragging(false)}
        onChange={handleChange}
        className={cn(
          "w-full h-2 cursor-pointer accent-[var(--accent-dark)] disabled:opacity-45 disabled:cursor-not-allowed",
          overCap && "accent-[var(--danger)]",
        )}
      />

      {limitValue !== null && limitValue !== undefined && max > min && limitValue <= max && (
        <span
          aria-hidden="true"
          title={`Cap: ${formatValue(limitValue)}`}
          style={{ left: `${((limitValue - min) / (max - min)) * 100}%` }}
          className="pointer-events-none absolute bottom-1 h-3 w-0.5 -translate-x-1/2 bg-[var(--warning)] opacity-75"
        />
      )}
    </motion.div>
  );
}
