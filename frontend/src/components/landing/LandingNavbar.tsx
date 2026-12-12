"use client";

import React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowUpRight, Moon, Sun } from "lucide-react";
import { MarketMindMark } from "@/components/MarketMindMark";
import { useTheme } from "@/components/ThemeProvider";
import { TransitionLink } from "@/components/MotionSystem";

export function LandingNavbar() {
  const { theme, toggleTheme } = useTheme();
  const prefersReduced = useReducedMotion();

  return (
    <header className="sticky top-0 z-40 border-b bg-[var(--bg-primary)]/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between px-4 sm:px-6 lg:px-10">
        <TransitionLink
          href="/"
          className="flex min-h-[40px] items-center gap-2.5 text-[var(--text-primary)] active:scale-[0.97] transition-transform duration-150"
        >
          <MarketMindMark className="h-6 w-6" />
          <div className="leading-none">
            <span className="block text-sm font-semibold tracking-tight">MarketMind</span>
            <span className="hidden sm:block text-[10px] text-[var(--text-muted)] mt-0.5">
              Every dollar needs evidence.
            </span>
          </div>
        </TransitionLink>

        <nav
          aria-label="Landing sections"
          className="hidden md:flex items-center gap-7 text-xs font-medium text-[var(--text-secondary)]"
        >
          <a href="#section-problem" className="hover:text-[var(--text-primary)] transition-colors duration-150">
            Why It Matters
          </a>
          <a href="#section-intelligence" className="hover:text-[var(--text-primary)] transition-colors duration-150">
            Campaigns
          </a>
          <a href="#section-comparison" className="hover:text-[var(--text-primary)] transition-colors duration-150">
            Comparisons
          </a>
          <a href="#section-decision" className="hover:text-[var(--text-primary)] transition-colors duration-150">
            Recommendations
          </a>
          <a href="#section-budget" className="hover:text-[var(--text-primary)] transition-colors duration-150">
            Budget Shifts
          </a>
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            className="flex h-10 w-10 items-center justify-center rounded-md border bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors duration-150 active:scale-[0.96]"
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={theme}
                initial={
                  prefersReduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
                }
                animate={
                  prefersReduced
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, filter: "blur(0px)" }
                }
                exit={
                  prefersReduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
                }
                transition={{ type: "spring", duration: prefersReduced ? 0.04 : 0.3, bounce: 0 }}
              >
                {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              </motion.span>
            </AnimatePresence>
          </button>
          <TransitionLink
            href="/recommendations"
            className="hidden sm:inline-flex min-h-[40px] items-center gap-1 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] transition-colors duration-150 active:scale-[0.96]"
          >
            Recommendations
          </TransitionLink>
          <TransitionLink
            href="/overview"
            className="group inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-3.5 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90 transition-opacity duration-150 active:scale-[0.96]"
          >
            Open Workspace
            <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </TransitionLink>
        </div>
      </div>
    </header>
  );
}
