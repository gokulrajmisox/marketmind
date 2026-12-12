"use client";

import { useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  Film,
  Layers,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import type { CampaignListItem, DecisionDetailResponse, OverviewResponse } from "@/lib/types";
import { formatUsd } from "@/lib/utils";
import { LandingNavbar } from "./LandingNavbar";
import { StatusBadge } from "@/components/StatusBadge";
import { TransitionLink, useMotionSystem } from "@/components/MotionSystem";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { TextEffect } from "@/components/motion/TextEffect";
import { SlidingTabs } from "@/components/motion/SlidingTabs";
import { TactileSlider } from "@/components/motion/TactileSlider";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const HeroParallaxCanvas = dynamic(
  () => import("./HeroParallaxCanvas").then((m) => m.HeroParallaxCanvas),
  { ssr: false },
);

const DECISION_STEPS = [
  {
    key: "A",
    title: "What is happening?",
    summary:
      "Boston’s video ad drove cheaper app orders ($6.00) than text ($9.00), while Seattle’s text uninstall report settles after the decision cutoff.",
    cite: "Controlled split test",
  },
  {
    key: "B",
    title: "What should change?",
    summary:
      "Fund Boston text up to its $55 ad cap and Seattle video up to its $110 market limit. Hold the remaining $15 unallocated.",
    cite: "Market & ad limits",
  },
  {
    key: "C",
    title: "Why does evidence back this?",
    summary:
      "Randomized Boston arms held copy, CTA, audience, and $72 spend fixed: video logged 12 fulfilled orders (12% uninstalls), text logged 8 (4% uninstalls).",
    cite: "Settled delivery data",
  },
  {
    key: "D",
    title: "What are the risks?",
    summary:
      "Boston video breached the 10% seven-day uninstall ceiling (3 of 25 installs = 12%). Seattle text uninstall count is still pending Jun 8.",
    cite: "Quality guardrail",
  },
  {
    key: "E",
    title: "What happens next?",
    summary:
      "Open the Seattle video cut with the phone shot and “Order ahead in the app” line at 00:03–00:04, holding audience and offer fixed.",
    cite: "Creative follow-up",
  },
];

export function LandingExperience({
  overview,
  campaigns,
  featuredCase,
}: {
  overview: OverviewResponse | null;
  campaigns: CampaignListItem[];
  featuredCase: DecisionDetailResponse | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { reducedMotion } = useMotionSystem();
  const [activeCampaignIdx, setActiveCampaignIdx] = useState(0);
  const [activeAbArm, setActiveAbArm] = useState<"arm_01" | "arm_02">("arm_02");
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [bostonAlloc, setBostonAlloc] = useState(55);
  const [seattleAlloc, setSeattleAlloc] = useState(110);
  const [previewFailed, setPreviewFailed] = useState<Record<string, boolean>>({});

  const showcaseCampaigns = useMemo(() => {
    const withMedia = campaigns.filter((c) => c.previewImage);
    return (withMedia.length >= 4 ? withMedia : campaigns).slice(0, 6);
  }, [campaigns]);

  const activeCampaign = showcaseCampaigns[activeCampaignIdx] ?? campaigns[0] ?? null;

  // Interactive budget planner demonstration on Section 6 (real case_01 caps: Boston $55, Seattle $110, Total $180)
  const totalDemoBudget = featuredCase?.request.budgetUsd ?? 180;
  const bostonCap = 55;
  const seattleCap = 110;
  const demoTotalAllocated = bostonAlloc + seattleAlloc;
  const demoUnallocated = Math.max(0, totalDemoBudget - demoTotalAllocated);
  const bostonOverCap = bostonAlloc > bostonCap;
  const seattleOverCap = seattleAlloc > seattleCap;
  const budgetExceeded = demoTotalAllocated > totalDemoBudget;

  useGSAP(
    () => {
      if (reducedMotion) return;

      gsap.from(".hero-stagger", {
        y: 22,
        opacity: 0,
        duration: 0.78,
        stagger: 0.08,
        ease: "power3.out",
        clearProps: "transform",
      });

      gsap.to(".hero-depth-card", {
        yPercent: -6,
        ease: "none",
        scrollTrigger: {
          trigger: ".hero-section-root",
          start: "top top",
          end: "bottom top",
          scrub: 0.8,
        },
      });

      const sections = gsap.utils.toArray<HTMLElement>(".story-reveal");
      sections.forEach((sec) => {
        gsap.from(sec, {
          y: 32,
          opacity: 0,
          duration: 0.7,
          ease: "power2.out",
          clearProps: "transform",
          scrollTrigger: {
            trigger: sec,
            start: "top 84%",
            once: true,
          },
        });
      });
    },
    { scope: containerRef, dependencies: [reducedMotion] },
  );

  const featuredCreatives = featuredCase?.creatives.filter((c) => c.adSource === "campaign") ?? [];

  return (
    <div ref={containerRef} className="min-h-screen bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <LandingNavbar />

      <main id="main-content">
        {/* 1. HERO SECTION */}
        <section className="hero-section-root relative overflow-hidden border-b min-h-[86vh] flex items-center">
          <HeroParallaxCanvas />

          <div className="relative z-10 mx-auto w-full max-w-[1360px] px-4 sm:px-6 lg:px-10 py-16 sm:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-end">
              <div className="lg:col-span-7 space-y-6">
                <div className="hero-stagger inline-flex items-center gap-2 rounded-full border bg-[var(--bg-surface)]/90 px-3 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-dark)]" />
                  Every dollar needs evidence · {overview?.metrics.totalCampaigns ?? 30} active campaigns
                </div>

                <TextEffect
                  as="h1"
                  per="word"
                  preset="fade-in-blur"
                  stagger={0.036}
                  className="text-balance font-display text-5xl sm:text-6xl lg:text-[4.75rem] leading-[0.98] tracking-[-0.02em] text-[var(--text-primary)]"
                >
                  Make every marketing decision count.
                </TextEffect>

                <p className="hero-stagger text-pretty text-base sm:text-lg leading-relaxed text-[var(--text-secondary)] max-w-xl">
                  Turn campaign performance into clear, evidence-backed budget decisions.
                </p>

                <div className="hero-stagger flex flex-wrap items-center gap-3 pt-2">
                  <TransitionLink
                    href="/campaigns"
                    className="group inline-flex min-h-[44px] items-center gap-2 rounded-md bg-[var(--text-primary)] px-5 py-3 text-sm font-medium text-[var(--bg-primary)] hover:opacity-90 transition-[opacity,transform] duration-150 active:scale-[0.96]"
                  >
                    Explore your campaigns
                    <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                  </TransitionLink>
                  <a
                    href="#section-problem"
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-md border bg-[var(--bg-surface)]/90 px-5 py-3 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] transition-[background-color,transform] duration-150 active:scale-[0.96]"
                  >
                    See how it works
                  </a>
                </div>
              </div>

              {/* Layered editorial telemetry card in Hero */}
              <div className="lg:col-span-5 hero-stagger hero-depth-card">
                <div className="mm-surface rounded-lg p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between border-b pb-3">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                      Portfolio Capital Ledger
                    </span>
                    <StatusBadge tone="accent">Live Workspace</StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-[var(--text-secondary)]">Total Campaign Budgets</p>
                      <p className="mt-1 font-mono text-2xl font-medium tabular-nums">
                        <AnimatedNumber
                          value={overview?.metrics.totalCampaignBudgetUsd ?? 0}
                          format={(n) => formatUsd(n)}
                        />
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-[var(--text-secondary)]">Pending Recommendations</p>
                      <p className="mt-1 font-mono text-2xl font-medium tabular-nums">
                        <AnimatedNumber
                          value={overview?.metrics.pendingDecisions ?? 0}
                          format={(n) => Math.round(n).toLocaleString("en-US")}
                        />
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-[var(--text-secondary)]">Backed Allocation</p>
                      <p className="mt-1 font-mono text-lg font-medium text-[var(--success)] tabular-nums">
                        <AnimatedNumber
                          value={overview?.metrics.recommendedAllocatedUsd ?? 0}
                          format={(n) => formatUsd(n)}
                        />
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-[var(--text-secondary)]">Held Unallocated</p>
                      <p className="mt-1 font-mono text-lg font-medium text-[var(--warning)] tabular-nums">
                        <AnimatedNumber
                          value={overview?.metrics.unallocatedBudgetUsd ?? 0}
                          format={(n) => formatUsd(n)}
                        />
                      </p>
                    </div>
                  </div>

                  <div className="border-t pt-3 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                    <span>{overview?.metrics.totalRequests ?? 537} budget reviews tracked</span>
                    <TransitionLink
                      href="/overview"
                      className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)] hover:underline"
                    >
                      Open Overview <ArrowUpRight className="h-3.5 w-3.5" />
                    </TransitionLink>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. THE MARKETING DECISION PROBLEM */}
        <section id="section-problem" className="story-reveal border-b py-20 lg:py-28">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
              <div className="lg:col-span-5 space-y-4 lg:sticky lg:top-24">
                <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                  01 / The Marketing Decision Problem
                </span>
                <h2 className="font-display text-4xl sm:text-5xl leading-[1.04]">
                  Cheaper clicks can quietly fail your client’s real limit.
                </h2>
                <p className="text-sm sm:text-base leading-relaxed text-[var(--text-secondary)]">
                  Surface metrics reward whoever looks cheapest at the top of the funnel. MarketMind
                  evaluates settled qualifying outcomes against the hard operational guardrail—and
                  blocks funding whenever evidence is unresolved or past limit.
                </p>
              </div>

              <div className="lg:col-span-7 space-y-4">
                <div className="mm-surface rounded-lg p-6 grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <div className="space-y-2 border-b sm:border-b-0 sm:border-r pb-4 sm:pb-0 sm:pr-6">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-[var(--text-muted)]">Boston · Video Ad</span>
                      <StatusBadge tone="danger">Guardrail Failed</StatusBadge>
                    </div>
                    <p className="font-mono text-3xl font-medium tabular-nums">$6.00</p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Cost per fulfilled order (12 orders on $72 spend)
                    </p>
                    <div className="pt-2 font-mono text-xs text-[var(--danger)] flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      12.0% 7-day uninstall rate (limit &le; 10%)
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-[var(--text-muted)]">Boston · Text Ad</span>
                      <StatusBadge tone="success">Funded ($55 cap)</StatusBadge>
                    </div>
                    <p className="font-mono text-3xl font-medium tabular-nums">$9.00</p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Cost per fulfilled order (8 orders on $72 spend)
                    </p>
                    <div className="pt-2 font-mono text-xs text-[var(--success)] flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      4.0% 7-day uninstall rate (passes &le; 10%)
                    </div>
                  </div>
                </div>

                <div className="mm-surface-muted rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-sm font-medium">
                      What about pending reports after the cutoff?
                    </p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      When a secondary report settles after the decision cutoff date, MarketMind
                      refuses to guess—keeping unbacked dollars unallocated until settled.
                    </p>
                  </div>
                  <TransitionLink
                    href="/recommendations/case_01"
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-secondary)] transition-colors"
                  >
                    See Starbucks Review <ArrowUpRight className="h-3.5 w-3.5" />
                  </TransitionLink>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3. CAMPAIGN INTELLIGENCE PREVIEW */}
        <section id="section-intelligence" className="story-reveal border-b py-20 lg:py-28 bg-[var(--bg-secondary)]/35">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
              <div>
                <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                  02 / Campaign Intelligence
                </span>
                <h2 className="mt-2 font-display text-4xl sm:text-5xl leading-[1.04]">
                  30 client briefs, real creatives, one unified view.
                </h2>
              </div>
              <TransitionLink
                href="/campaigns"
                className="inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
              >
                View all {campaigns.length || 30} campaigns <ArrowRight className="h-4 w-4" />
              </TransitionLink>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Selector rail */}
              <div className="lg:col-span-5 flex flex-col gap-2">
                {showcaseCampaigns.map((camp, idx) => {
                  const selected = idx === activeCampaignIdx;
                  return (
                    <button
                      key={camp.campaignId}
                      type="button"
                      onClick={() => setActiveCampaignIdx(idx)}
                      className={`text-left rounded-lg border p-4 transition-all ${
                        selected
                          ? "bg-[var(--bg-surface)] border-[var(--border-strong)] shadow-sm"
                          : "bg-transparent hover:bg-[var(--bg-surface)]/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-sm text-[var(--text-primary)]">
                          {camp.brand}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                          {camp.campaignId} · {formatUsd(camp.totalBudgetUsd)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-secondary)] line-clamp-1">
                        {camp.title}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Active Campaign Spotlight */}
              <div className="lg:col-span-7 mm-surface rounded-lg overflow-hidden grid grid-cols-1 md:grid-cols-2">
                <div className="bg-[var(--bg-secondary)] mm-media-outline relative min-h-[260px] flex items-center justify-center p-4 overflow-hidden">
                  {activeCampaign?.previewImage && !previewFailed[activeCampaign.campaignId] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={activeCampaign.previewImage}
                      alt={`${activeCampaign.brand} creative preview`}
                      className="max-h-72 w-full object-contain rounded mm-media-outline"
                      onError={() =>
                        setPreviewFailed((prev) => ({
                          ...prev,
                          [activeCampaign.campaignId]: true,
                        }))
                      }
                    />
                  ) : (
                    <div className="text-center text-xs text-[var(--text-muted)]">
                      <Layers className="h-6 w-6 mx-auto mb-2" />
                      Creative catalog ready in campaign view
                    </div>
                  )}
                </div>
                <div className="p-6 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <StatusBadge tone="neutral">{activeCampaign?.campaignId ?? "campaign"}</StatusBadge>
                      <span className="font-mono text-xs text-[var(--text-muted)]">
                        {activeCampaign?.campaignAdsCount ?? 0} ads · {activeCampaign?.requestCount ?? 0} cases
                      </span>
                    </div>
                    <h3 className="text-xl font-semibold tracking-tight">
                      {activeCampaign?.title ?? "Campaign Intelligence"}
                    </h3>
                    <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                      {activeCampaign?.briefSummary}
                    </p>
                  </div>

                  <div className="space-y-2 border-t pt-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--text-muted)]">Secondary Guardrail</span>
                      <span className="font-mono text-[var(--text-primary)]">
                        {activeCampaign?.secondaryConstraint || "Protected threshold"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--text-muted)]">Campaign Budget</span>
                      <span className="font-mono font-medium">
                        {formatUsd(activeCampaign?.totalBudgetUsd)}
                      </span>
                    </div>
                    {activeCampaign && (
                      <TransitionLink
                        href={`/campaigns/${activeCampaign.campaignId}`}
                        className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border bg-[var(--bg-secondary)] px-3 py-2 text-xs font-medium hover:bg-[var(--accent)] hover:text-[#20231F] transition-colors"
                      >
                        Inspect {activeCampaign.brand} Campaign <ArrowRight className="h-3.5 w-3.5" />
                      </TransitionLink>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 4. CREATIVE COMPARISON EXPERIENCE */}
        <section id="section-comparison" className="story-reveal border-b py-20 lg:py-28">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="max-w-2xl mb-10 space-y-3">
              <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                03 / Creative Comparison Experience
              </span>
              <h2 className="font-display text-4xl sm:text-5xl leading-[1.04]">
                Isolate what actually moved the outcome.
              </h2>
              <p className="text-sm sm:text-base text-[var(--text-secondary)]">
                Compare randomized test arms with identical copy, CTA, audience, and spend—or
                inspect frame-level video segment retention down to the exact second.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 mm-surface rounded-lg p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                  <div>
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      Controlled Experiment · ab-test_01 (Boston)
                    </span>
                    <h3 className="text-lg font-semibold mt-0.5">
                      Video Attachment vs. Text-Only Ad
                    </h3>
                  </div>
                  <SlidingTabs
                    ariaLabel="Experiment arm comparison"
                    layoutName="landing-ab-arm"
                    value={activeAbArm}
                    onChange={(k) => setActiveAbArm(k)}
                    items={[
                      { key: "arm_01", label: "Arm A · Video" },
                      { key: "arm_02", label: "Arm B · Text Only" },
                    ]}
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/40">
                    <p className="text-[11px] text-[var(--text-muted)]">Spend</p>
                    <p className="mt-1 font-mono text-lg font-medium">$72.00</p>
                  </div>
                  <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/40">
                    <p className="text-[11px] text-[var(--text-muted)]">Fulfilled Orders</p>
                    <p className="mt-1 font-mono text-lg font-medium">
                      {activeAbArm === "arm_01" ? "12" : "8"}
                    </p>
                  </div>
                  <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/40">
                    <p className="text-[11px] text-[var(--text-muted)]">Cost / Order</p>
                    <p className="mt-1 font-mono text-lg font-medium">
                      {activeAbArm === "arm_01" ? "$6.00" : "$9.00"}
                    </p>
                  </div>
                  <div className="rounded-md border p-3 bg-[var(--bg-secondary)]/40">
                    <p className="text-[11px] text-[var(--text-muted)]">7-Day Uninstalls</p>
                    <p
                      className={`mt-1 font-mono text-lg font-medium ${
                        activeAbArm === "arm_01" ? "text-[var(--danger)]" : "text-[var(--success)]"
                      }`}
                    >
                      {activeAbArm === "arm_01" ? "12.0%" : "4.0%"}
                    </p>
                  </div>
                </div>

                <div className="rounded-md border p-4 bg-[var(--bg-secondary)]/30 text-xs space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <span className="font-mono text-[var(--text-muted)]">Held fixed:</span>
                    {["Copy", "CTA (Install Now)", "Offer", "iPhone Boston audience", "Facebook feed", "$72 spend"].map(
                      (tag) => (
                        <span key={tag} className="rounded border bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px]">
                          {tag}
                        </span>
                      ),
                    )}
                  </div>
                  <p className="text-[var(--text-secondary)]">
                    {activeAbArm === "arm_01"
                      ? "Video attachment cut cost per fulfilled order to $6.00, but 3 of 25 reviewed installs uninstalled within 7 days (12% > 10% ceiling)."
                      : "Text-only creative ran at $9.00 per fulfilled order with 1 of 25 uninstalls (4%), passing the 10% limit cleanly."}
                  </p>
                </div>
              </div>

              {/* Creative frame preview from real dataset */}
              <div className="lg:col-span-5 mm-surface rounded-lg p-6 flex flex-col justify-between gap-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-[var(--text-muted)] inline-flex items-center gap-1.5">
                    <Film className="h-3.5 w-3.5" /> Video Retention Segment · 00:03–00:04
                  </span>
                  <StatusBadge tone="accent">Proposed Test</StatusBadge>
                </div>
                {featuredCreatives.find((c) => c.mediaType === "video")?.mediaUrls?.[0] ? (
                  <video
                    src={featuredCreatives.find((c) => c.mediaType === "video")!.mediaUrls[0]}
                    controls
                    preload="metadata"
                    className="w-full h-52 rounded bg-black/90 object-contain"
                  />
                ) : (
                  <div className="h-52 rounded border bg-[var(--bg-secondary)] flex items-center justify-center text-xs text-[var(--text-muted)]">
                    Starbucks creative preview loads when workspace backend is active
                  </div>
                )}
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  <strong>Next creative experiment:</strong> Open Seattle video directly with the
                  phone shot and “Order ahead in the app” prompt observed at{" "}
                  <span className="font-mono">00:03–00:04</span> (<span className="font-mono">video-segment_02</span>),
                  and judge on settled orders and 7-day uninstalls.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 5. EVIDENCE-BACKED RECOMMENDATION DEMONSTRATION */}
        <section id="section-decision" className="story-reveal border-b py-20 lg:py-28 bg-[var(--bg-secondary)]/35">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="max-w-2xl mb-10 space-y-3">
              <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                04 / Signature Decision Review
              </span>
              <h2 className="font-display text-4xl sm:text-5xl leading-[1.04]">
                Five plain-English answers before a dollar moves.
              </h2>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-2">
                {DECISION_STEPS.map((st, idx) => (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => setActiveStepIdx(idx)}
                    className={`w-full min-h-[60px] text-left rounded-lg border p-4 transition-[background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.985] flex items-start gap-3 ${
                      idx === activeStepIdx
                        ? "bg-[var(--bg-surface)] border-[var(--border-strong)] shadow-xs"
                        : "hover:bg-[var(--bg-surface)]/50"
                    }`}
                  >
                    <span
                      className={`font-mono text-xs font-semibold h-6 w-6 rounded flex items-center justify-center shrink-0 transition-colors duration-150 ${
                        idx === activeStepIdx
                          ? "bg-[#A8C987] text-[#20231F]"
                          : "bg-[var(--bg-secondary)] text-[var(--text-muted)]"
                      }`}
                    >
                      {st.key}
                    </span>
                    <div>
                      <p className="text-sm font-medium">{st.title}</p>
                      <p className="font-mono text-[11px] text-[var(--text-muted)] mt-0.5">{st.cite}</p>
                    </div>
                  </button>
                ))}
              </div>

              <div className="lg:col-span-7 mm-surface rounded-lg p-8 flex flex-col justify-between overflow-hidden">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={DECISION_STEPS[activeStepIdx].key}
                    initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                    transition={{ duration: reducedMotion ? 0.04 : 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs uppercase tracking-wider text-[var(--text-muted)]">
                        Step {DECISION_STEPS[activeStepIdx].key} · Decision Review
                      </span>
                      <StatusBadge tone="neutral">{DECISION_STEPS[activeStepIdx].cite}</StatusBadge>
                    </div>
                    <h3 className="font-display text-3xl sm:text-4xl">
                      {DECISION_STEPS[activeStepIdx].title}
                    </h3>
                    <p className="text-base leading-relaxed text-[var(--text-secondary)]">
                      {DECISION_STEPS[activeStepIdx].summary}
                    </p>
                  </motion.div>
                </AnimatePresence>

                <div className="mt-8 pt-6 border-t flex flex-wrap items-center justify-between gap-4">
                  <div className="text-xs text-[var(--text-muted)]">
                    No fake confidence percentages. Every claim backs into settled records.
                  </div>
                  <TransitionLink
                    href="/recommendations/case_01"
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-primary)] hover:opacity-90 active:scale-[0.96] transition-[opacity,transform] duration-150"
                  >
                    Open Live Recommendation <ArrowRight className="h-3.5 w-3.5" />
                  </TransitionLink>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 6. BUDGET ALLOCATION EXPERIENCE */}
        <section id="section-budget" className="story-reveal border-b py-20 lg:py-28">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-5 space-y-4">
                <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                  05 / Interactive Budget Allocation
                </span>
                <h2 className="font-display text-4xl sm:text-5xl leading-[1.04]">
                  Hard guardrails prevent unbacked overspending.
                </h2>
                <p className="text-sm sm:text-base text-[var(--text-secondary)] leading-relaxed">
                  Test allocation shifts live against real market spend caps and secondary quality
                  limits. Any leftover dollars without settled support remain cleanly unallocated.
                </p>
                <TransitionLink
                  href="/recommendations/case_01"
                  className="inline-flex items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-medium hover:bg-[var(--bg-secondary)]"
                >
                  <Sliders className="h-3.5 w-3.5" />
                  Adjust Inside Recommendation Review
                </TransitionLink>
              </div>

              <div className="lg:col-span-7 mm-surface rounded-lg p-6 space-y-6">
                <div className="flex items-center justify-between border-b pb-4">
                  <div>
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      Interactive Scenario · Starbucks App Orders
                    </span>
                    <p className="text-sm font-medium mt-0.5">
                      Available Budget: <span className="font-mono">$180.00</span>
                    </p>
                  </div>
                  <StatusBadge
                    tone={bostonOverCap || seattleOverCap || budgetExceeded ? "danger" : "success"}
                  >
                    {bostonOverCap || seattleOverCap || budgetExceeded
                      ? "Guardrail Warning"
                      : "All Limits Respected"}
                  </StatusBadge>
                </div>

                <div className="space-y-4">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span>Boston Text Ad (cap ${bostonCap})</span>
                      <span className="font-mono font-medium tabular-nums">
                        ${bostonAlloc} {bostonOverCap && "· Exceeds ad cap"}
                      </span>
                    </div>
                    <TactileSlider
                      min={0}
                      max={120}
                      step={5}
                      limitValue={bostonCap}
                      value={bostonAlloc}
                      ariaLabel="Boston text allocation"
                      onChange={setBostonAlloc}
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span>Seattle Video Ad (cap ${seattleCap})</span>
                      <span className="font-mono font-medium tabular-nums">
                        ${seattleAlloc} {seattleOverCap && "· Exceeds market cap"}
                      </span>
                    </div>
                    <TactileSlider
                      min={0}
                      max={150}
                      step={5}
                      limitValue={seattleCap}
                      value={seattleAlloc}
                      ariaLabel="Seattle video allocation"
                      onChange={setSeattleAlloc}
                    />
                  </div>
                </div>

                {/* Allocation bar */}
                <div className="space-y-2">
                  <div className="h-3 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden flex">
                    <div
                      className="h-full bg-[#668B4D] transition-all duration-200"
                      style={{ width: `${Math.min(100, (bostonAlloc / totalDemoBudget) * 100)}%` }}
                    />
                    <div
                      className="h-full bg-[#A8C987] transition-all duration-200"
                      style={{ width: `${Math.min(100, (seattleAlloc / totalDemoBudget) * 100)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 font-mono text-xs text-[var(--text-secondary)]">
                    <span>Allocated: ${demoTotalAllocated}</span>
                    <span>
                      Unallocated Reserve: ${demoUnallocated}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 7. TRUST AND TRANSPARENCY */}
        <section className="story-reveal border-b py-20 lg:py-24 bg-[var(--bg-secondary)]/35">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10">
            <div className="max-w-2xl mb-12 space-y-2">
              <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
                06 / Trust &amp; Transparency
              </span>
              <h2 className="font-display text-4xl sm:text-5xl leading-[1.04]">
                Built for scrutiny, never guesswork.
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="mm-surface rounded-lg p-6 space-y-3">
                <Eye className="h-5 w-5 text-[var(--accent-dark)]" />
                <h3 className="text-base font-semibold">Explicit Epistemic States</h3>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Confirmed observations, pending settlement windows, model estimates, and
                  hypothetical planner scenarios are strictly separated on every screen.
                </p>
              </div>
              <div className="mm-surface rounded-lg p-6 space-y-3">
                <ShieldCheck className="h-5 w-5 text-[var(--accent-dark)]" />
                <h3 className="text-base font-semibold">Immutable Evidence Provenance</h3>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Every recommendation links directly to source report IDs, delivery windows,
                  and cutoff dates—never hallucinated summaries or artificial scores.
                </p>
              </div>
              <div className="mm-surface rounded-lg p-6 space-y-3">
                <CheckCircle2 className="h-5 w-5 text-[var(--accent-dark)]" />
                <h3 className="text-base font-semibold">Human-in-the-Loop Governance</h3>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Reviewers accept, reject with structured feedback, or adjust allocations before
                  budget changes are confirmed and post-launch outcomes are logged.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 8. FINAL CALL TO ACTION */}
        <section className="story-reveal py-24 lg:py-32">
          <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10 text-center space-y-6">
            <span className="font-mono text-xs uppercase tracking-widest text-[var(--text-muted)]">
              Ready for Review
            </span>
            <h2 className="font-display text-4xl sm:text-6xl leading-[1.02] max-w-3xl mx-auto">
              Every campaign, every creative, backed by settled evidence.
            </h2>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <TransitionLink
                href="/overview"
                className="inline-flex items-center gap-2 rounded-md bg-[var(--text-primary)] px-6 py-3 text-sm font-medium text-[var(--bg-primary)] hover:opacity-90"
              >
                Enter MarketMind Overview <ArrowRight className="h-4 w-4" />
              </TransitionLink>
              <TransitionLink
                href="/recommendations"
                className="inline-flex items-center gap-2 rounded-md border bg-[var(--bg-surface)] px-6 py-3 text-sm font-medium hover:bg-[var(--bg-secondary)]"
              >
                Review Recommendations
              </TransitionLink>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t py-8 text-xs text-[var(--text-muted)]">
        <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10 flex flex-col sm:flex-row items-center justify-between gap-4">
          <span className="font-mono">MarketMind · Every dollar needs evidence.</span>
          <div className="flex flex-wrap items-center gap-5">
            <TransitionLink href="/overview" className="hover:text-[var(--text-primary)]">Overview</TransitionLink>
            <TransitionLink href="/campaigns" className="hover:text-[var(--text-primary)]">Campaigns</TransitionLink>
            <TransitionLink href="/recommendations" className="hover:text-[var(--text-primary)]">Recommendations</TransitionLink>
            <TransitionLink href="/history" className="hover:text-[var(--text-primary)]">History</TransitionLink>
          </div>
        </div>
      </footer>
    </div>
  );
}
