"use client";

import React from "react";
import { motion, type Variants } from "motion/react";
import { cn } from "@/lib/utils";

type PerType = "word" | "line";
type PresetType = "fade-in-blur" | "slide" | "fade";

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

const PRESET_ITEM: Record<PresetType, Variants> = {
  "fade-in-blur": {
    hidden: { opacity: 0, y: 8, filter: "blur(5px)" },
    visible: {
      opacity: 1,
      y: 0,
      filter: "blur(0px)",
      transition: { duration: 0.26, ease: EASE_OUT },
    },
  },
  slide: {
    hidden: { opacity: 0, y: 6 },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration: 0.22, ease: EASE_OUT },
    },
  },
  fade: {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { duration: 0.2, ease: "easeOut" },
    },
  },
};

/**
 * Lightweight accessible text motion primitive adapted from Motion Primitives / React Bits.
 * Uses identical DOM structure across SSR and client hydration so reduced-motion never causes React #418;
 * global <MotionConfig reducedMotion="user"> automatically disables transform/blur motion under prefers-reduced-motion.
 */
export function TextEffect({
  children,
  as = "p",
  per = "word",
  preset = "fade-in-blur",
  delay = 0,
  stagger = 0.026,
  className,
}: {
  children: string;
  as?: "h1" | "h2" | "h3" | "p" | "span";
  per?: PerType;
  preset?: PresetType;
  delay?: number;
  stagger?: number;
  className?: string;
}) {
  const Tag = as;

  if (!children) {
    return <Tag className={className}>{children}</Tag>;
  }

  const segments = per === "line" ? children.split("\n") : children.split(/(\s+)/);
  const MotionTag = motion[as];

  const containerVariants: Variants = {
    hidden: { opacity: 1 },
    visible: {
      opacity: 1,
      transition: {
        delayChildren: delay,
        staggerChildren: per === "line" ? Math.max(0.06, stagger) : stagger,
      },
    },
  };

  return (
    <MotionTag
      variants={containerVariants}
      initial="hidden"
      animate="visible"
      aria-label={children}
      className={className}
    >
      <span className="sr-only">{children}</span>
      {segments.map((seg, i) => {
        if (/^\s+$/.test(seg)) {
          return (
            <span key={`ws-${i}`} aria-hidden="true">
              {seg}
            </span>
          );
        }
        return (
          <motion.span
            key={`seg-${i}`}
            aria-hidden="true"
            variants={PRESET_ITEM[preset]}
            className={cn(per === "line" ? "block" : "inline-block")}
          >
            {seg}
          </motion.span>
        );
      })}
    </MotionTag>
  );
}
