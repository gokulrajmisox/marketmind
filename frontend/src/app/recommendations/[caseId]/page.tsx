"use client";

import React, { use, useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { CreativePreview } from "@/components/CreativePreview";
import { TransitionLink } from "@/components/MotionSystem";
import { MotionDisclosure } from "@/components/motion/MotionDisclosure";
import {
  OriginDialog,
  captureOriginCoords,
  type OriginCoords,
} from "@/components/motion/OriginDialog";
import { TactileButton } from "@/components/motion/TactileButton";
import { TactileSlider } from "@/components/motion/TactileSlider";
import { CategoryBadge, LifecycleBadge, StatusBadge } from "@/components/StatusBadge";
import {
  getDecisionDetail,
  implementDecision,
  recordDecisionOutcome,
  reviewDecision,
  validateBudgetScenario,
} from "@/lib/api";
import type { ConstraintCheckView, DecisionDetailResponse } from "@/lib/types";
import {
  describeConstraint,
  describeObjective,
  formatPct,
  formatUsd,
  humanizeToken,
} from "@/lib/utils";

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export default function RecommendationReviewPage({
  params,
}: {
  params: Promise<{ caseId: string }>;
}) {
  const { caseId } = use(params);
  const prefersReduced = useReducedMotion();
  const [data, setData] = useState<DecisionDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    "approve" | "reject" | "modify" | "implement" | "outcome" | null
  >(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "ok" | "err";
    msg: string;
    detail?: string;
  } | null>(null);

  // Origin-aware modals
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectOrigin, setRejectOrigin] = useState<OriginCoords | null>(null);
  const [rejectReasonCode, setRejectReasonCode] = useState("creative_direction_mismatch");
  const [rejectReasonText, setRejectReasonText] = useState("");

  const [modifyOpen, setModifyOpen] = useState(false);
  const [draftAllocs, setDraftAllocs] = useState<
    Array<{ adId: string; scopeId: string; allocationUsd: number }>
  >([]);
  const [liveChecks, setLiveChecks] = useState<ConstraintCheckView[] | null>(null);
  const [liveValid, setLiveValid] = useState(true);

  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [outcomeOrigin, setOutcomeOrigin] = useState<OriginCoords | null>(null);
  const [obsSpend, setObsSpend] = useState("");
  const [obsOutcomes, setObsOutcomes] = useState("");
  const [obsSecPct, setObsSecPct] = useState("");
  const [obsNotes, setObsNotes] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    getDecisionDetail(caseId)
      .then((d) => {
        setData(d);
        setDraftAllocs(d.decision.allocations);
        setObsSpend(String(Math.max(0, d.request.budgetUsd - d.decision.unallocatedBudgetUsd)));
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load recommendation"))
      .finally(() => setLoading(false));
  }, [caseId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleApprove = async () => {
    if (!data || busyAction) return;
    setBusyAction("approve");
    setFeedbackBanner(null);
    try {
      await reviewDecision(caseId, { action: "approved", reviewer: "Marketing Lead" });
      setFeedbackBanner({
        type: "ok",
        msg: "Recommendation approved and saved to Decision History.",
        detail: "Ready for your media team to confirm live spend.",
      });
      load();
    } catch (err) {
      setFeedbackBanner({
        type: "err",
        msg: err instanceof Error ? err.message : "Failed to approve recommendation",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectReasonText.trim() || busyAction) {
      setFeedbackBanner({ type: "err", msg: "Please share a short reason for declining." });
      return;
    }
    setBusyAction("reject");
    setFeedbackBanner(null);
    try {
      await reviewDecision(caseId, {
        action: "rejected",
        reasonCode: rejectReasonCode,
        reasonText: rejectReasonText.trim(),
        reviewer: "Marketing Lead",
      });
      setRejectOpen(false);
      setRejectReasonText("");
      setFeedbackBanner({
        type: "ok",
        msg: "Recommendation declined and your feedback has been recorded.",
      });
      load();
    } catch (err) {
      setFeedbackBanner({
        type: "err",
        msg: err instanceof Error ? err.message : "Failed to save rejection",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLiveValidate = async (
    next: Array<{ adId: string; scopeId: string; allocationUsd: number }>,
  ) => {
    setDraftAllocs(next);
    try {
      const res = await validateBudgetScenario({ caseId, allocations: next });
      setLiveChecks(res.checks);
      setLiveValid(res.valid);
    } catch {
      // ignore transient typing errors
    }
  };

  const handleSaveModified = async () => {
    if (busyAction) return;
    setBusyAction("modify");
    setFeedbackBanner(null);
    try {
      await reviewDecision(caseId, {
        action: "modified",
        allocations: draftAllocs,
        reasonText: "Adjusted budget split during Recommendation Review",
        reviewer: "Marketing Lead",
      });
      setModifyOpen(false);
      setFeedbackBanner({
        type: "ok",
        msg: "Adjusted budget plan saved as a new decision version.",
      });
      load();
    } catch (err) {
      setFeedbackBanner({
        type: "err",
        msg: err instanceof Error ? err.message : "Constraint check blocked adjusted budget",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleImplement = async () => {
    if (busyAction) return;
    setBusyAction("implement");
    setFeedbackBanner(null);
    try {
      await implementDecision(caseId);
      setFeedbackBanner({
        type: "ok",
        msg: "Budget change confirmed live in History.",
        detail: "You can now log measured campaign performance once settled.",
      });
      load();
    } catch (err) {
      setFeedbackBanner({
        type: "err",
        msg: err instanceof Error ? err.message : "Unable to confirm budget live",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordOutcome = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    setBusyAction("outcome");
    setFeedbackBanner(null);
    try {
      await recordDecisionOutcome(caseId, {
        observedSpendUsd: Number(obsSpend),
        qualifyingOutcomes: Number(obsOutcomes),
        observedSecondaryPct: obsSecPct.trim() ? Number(obsSecPct) : null,
        notes: obsNotes.trim() || undefined,
      });
      setOutcomeOpen(false);
      setFeedbackBanner({
        type: "ok",
        msg: "Measured follow-up performance saved.",
        detail: "Recorded in Decision History separately from projections.",
      });
      load();
    } catch (err) {
      setFeedbackBanner({
        type: "err",
        msg: err instanceof Error ? err.message : "Failed to record follow-up result",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const dec = data?.decision;
  const req = data?.request;
  const proposedAllocatedUsd =
    req && dec ? Math.max(0, req.budgetUsd - dec.unallocatedBudgetUsd) : 0;
  const draftTotalUsd = draftAllocs.reduce((sum, item) => sum + item.allocationUsd, 0);

  const sectionEnter = (idx: number) =>
    prefersReduced
      ? {}
      : {
          initial: { opacity: 0, y: 10 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.24, delay: idx * 0.05, ease: EASE_OUT },
        };

  return (
    <AppShell
      title={req ? `${req.brand} · Recommendation` : "Recommendation Review"}
      subtitle={
        req
          ? `${req.campaignTitle} — ${describeConstraint(req.secondaryMetric, req.secondaryOperator, req.secondaryLimitPct)}`
          : "Review proposed budget changes, supporting evidence, and quality limits."
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <TransitionLink
            href="/recommendations"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-secondary)] transition-[background-color,transform] duration-150 active:scale-[0.96]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Recommendations
          </TransitionLink>
          {req && (
            <TransitionLink
              href={`/campaigns/${req.campaignId}`}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md border bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-secondary)] transition-[background-color,transform] duration-150 active:scale-[0.96]"
            >
              View Campaign
            </TransitionLink>
          )}
        </div>
      }
    >
      {/* Peak-End animated confirmation & error notification banner */}
      <AnimatePresence initial={false}>
        {feedbackBanner && (
          <motion.div
            key={feedbackBanner.msg}
            role={feedbackBanner.type === "err" ? "alert" : "status"}
            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
            animate={prefersReduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className={`mb-6 rounded-lg border px-4 py-3.5 text-xs flex items-center justify-between gap-3 ${
              feedbackBanner.type === "ok"
                ? "border-[var(--success)]/50 bg-[var(--accent-soft)] text-[var(--text-primary)] shadow-sm"
                : "border-[var(--danger)]/50 bg-[var(--danger)]/10 text-[var(--danger)]"
            }`}
          >
            <div className="flex items-start gap-2.5">
              {feedbackBanner.type === "ok" ? (
                <motion.span
                  initial={prefersReduced ? undefined : { scale: 0.25, opacity: 0, filter: "blur(4px)" }}
                  animate={prefersReduced ? undefined : { scale: 1, opacity: 1, filter: "blur(0px)" }}
                  transition={{ type: "spring", duration: 0.35, bounce: 0 }}
                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--success)] text-white"
                >
                  <Check className="h-3 w-3" />
                </motion.span>
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-semibold">{feedbackBanner.msg}</p>
                {feedbackBanner.detail && (
                  <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">{feedbackBanner.detail}</p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              aria-label="Dismiss message"
              className="flex h-8 w-8 items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/10 active:scale-[0.96]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {loading && (
        <div className="space-y-6" aria-busy="true">
          <div className="mm-surface rounded-lg h-36 animate-pulse bg-[var(--bg-secondary)]/70" />
          <div className="mm-surface rounded-lg h-96 animate-pulse bg-[var(--bg-secondary)]/70" />
        </div>
      )}

      {!loading && error && (
        <div role="alert" className="mm-surface rounded-lg p-6 text-sm text-[var(--danger)]">{error}</div>
      )}

      {!loading && data && req && dec && (
        <div className="space-y-6">
          {/* High-contrast Editorial Decision Action Bar */}
          <motion.section
            {...sectionEnter(0)}
            className="rounded-lg border border-[#323832] bg-[#171A18] text-[#F5F4F0] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5 shadow-md"
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <CategoryBadge category={dec.category} />
                <LifecycleBadge status={dec.status} />
                <span className="font-mono text-[11px] text-[#C8CBC2]">
                  Decision due {req.decisionDeadline}
                </span>
              </div>
              <p className="text-balance text-base sm:text-lg font-medium leading-snug text-white">
                {dec.summary}
              </p>
              <p className="text-xs text-[#C8CBC2]">
                Based on campaign activity settled by {req.asOf}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {(dec.status === "pending_review" ||
                dec.status === "generated" ||
                dec.status === "modified") && (
                <>
                  <TactileButton
                    variant="darkOutline"
                    disabled={Boolean(busyAction)}
                    icon={<Edit3 className="h-3.5 w-3.5" />}
                    onClick={() => setModifyOpen((v) => !v)}
                  >
                    {modifyOpen ? "Close Adjuster" : "Adjust Budget"}
                  </TactileButton>
                  <TactileButton
                    variant="darkOutline"
                    disabled={Boolean(busyAction)}
                    icon={<X className="h-3.5 w-3.5 text-[#F2ADA3]" />}
                    onClick={(e) => {
                      setRejectOrigin(captureOriginCoords(e));
                      setRejectOpen(true);
                    }}
                    className="border-[#C87568]/60 text-[#F2ADA3] hover:bg-[#C87568]/15"
                  >
                    Decline
                  </TactileButton>
                  <TactileButton
                    variant="accent"
                    busy={busyAction === "approve"}
                    busyLabel="Approving..."
                    disabled={Boolean(busyAction && busyAction !== "approve")}
                    icon={<Check className="h-3.5 w-3.5" />}
                    onClick={handleApprove}
                  >
                    Approve Recommendation
                  </TactileButton>
                </>
              )}

              {(dec.status === "approved" || dec.status === "modified") && (
                <TactileButton
                  variant="accent"
                  busy={busyAction === "implement"}
                  busyLabel="Confirming..."
                  icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  onClick={handleImplement}
                >
                  Confirm Budget Live
                </TactileButton>
              )}

              {dec.status === "implemented" && (
                <TactileButton
                  variant="accent"
                  onClick={(e) => {
                    setOutcomeOrigin(captureOriginCoords(e));
                    setOutcomeOpen(true);
                  }}
                >
                  Record Actual Outcome
                </TactileButton>
              )}
            </div>
          </motion.section>

          {/* Animated Expandable Budget Scenario Adjuster */}
          <AnimatePresence initial={false}>
            {modifyOpen && (
              <motion.section
                initial={prefersReduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={prefersReduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
                exit={prefersReduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={{ duration: prefersReduced ? 0.04 : 0.24, ease: EASE_OUT }}
                className="overflow-hidden"
              >
                <div className="mm-surface rounded-lg p-6 border-[var(--border-strong)] space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                    <div>
                      <h2 className="text-sm font-semibold">Adjust Budget Distribution</h2>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Test an alternative split across eligible markets. Quality and spending limits are verified live.
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                        Remaining Reserve: {formatUsd(Math.max(0, req.budgetUsd - draftTotalUsd))}
                      </span>
                      <StatusBadge tone={liveValid ? "success" : "danger"}>
                        {liveValid ? "Within Limits" : "Blocked by Limit"}
                      </StatusBadge>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {data.comparablePerformance.map((perf) => {
                      const cr = data.creatives.find((c) => c.adId === perf.adId);
                      const existing = draftAllocs.find(
                        (a) => a.adId === perf.adId && a.scopeId === perf.scopeId,
                      );
                      const val = existing?.allocationUsd ?? 0;
                      const maxAllowed = Math.min(
                        req.budgetUsd,
                        perf.scopeMaxSpendUsd ?? req.budgetUsd,
                        perf.adMaxSpendUsd ?? req.budgetUsd,
                      );

                      const updateVal = (amount: number) => {
                        const clean = Math.max(0, amount || 0);
                        const filtered = draftAllocs.filter(
                          (a) => !(a.adId === perf.adId && a.scopeId === perf.scopeId),
                        );
                        if (clean > 0) {
                          filtered.push({
                            adId: perf.adId,
                            scopeId: perf.scopeId,
                            allocationUsd: clean,
                          });
                        }
                        void handleLiveValidate(filtered);
                      };

                      return (
                        <div
                          key={perf.deliveryId}
                          className="rounded-md border p-4 bg-[var(--bg-secondary)]/35 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2 text-xs">
                            <div>
                              <p className="font-semibold">
                                {perf.region ?? perf.country} · {cr ? humanizeToken(cr.mediaType) : "Ad"}
                              </p>
                              <p className="text-[11px] text-[var(--text-muted)]">
                                {perf.platform} · {perf.channel}
                              </p>
                            </div>
                            {perf.eligible === false ? (
                              <StatusBadge tone="danger">Not Eligible</StatusBadge>
                            ) : (
                              <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                                {formatUsd(perf.costPerOutcomeUsd, 2)} / result
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-3">
                            <TactileSlider
                              min={0}
                              max={Math.max(10, req.budgetUsd)}
                              step={5}
                              limitValue={maxAllowed}
                              disabled={perf.eligible === false}
                              value={val}
                              ariaLabel={`Budget slider for ${perf.region ?? perf.country} ${cr?.mediaType ?? ""}`}
                              onChange={updateVal}
                            />
                            <input
                              type="number"
                              min={0}
                              max={req.budgetUsd}
                              step={1}
                              disabled={perf.eligible === false}
                              value={val}
                              aria-label={`Budget dollar input for ${perf.region ?? perf.country} ${cr?.mediaType ?? ""}`}
                              onChange={(e) => updateVal(Number(e.target.value))}
                              className="w-24 min-h-[40px] rounded border bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs text-right tabular-nums"
                            />
                          </div>

                          <p className="font-mono text-[11px] text-[var(--text-muted)]">
                            Placement ceiling: {formatUsd(maxAllowed)} · Quality metric:{" "}
                            {perf.secondaryStatus === "confirmed"
                              ? formatPct(perf.secondaryRatePct)
                              : perf.secondaryStatus}
                          </p>
                        </div>
                      );
                    })}
                  </div>

                  {liveChecks && liveChecks.some((c) => c.passed !== true) && (
                    <div className="rounded-md border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3.5 space-y-1.5">
                      {liveChecks
                        .filter((c) => c.passed !== true)
                        .map((c) => (
                          <p key={c.constraintName} className="text-xs text-[var(--danger)] flex items-center gap-1.5">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                            {c.detail}
                          </p>
                        ))}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-2 border-t">
                    <TactileButton variant="secondary" onClick={() => setModifyOpen(false)}>
                      Cancel
                    </TactileButton>
                    <TactileButton
                      variant="primary"
                      busy={busyAction === "modify"}
                      busyLabel="Saving..."
                      disabled={!liveValid}
                      onClick={handleSaveModified}
                    >
                      Save Adjusted Allocation
                    </TactileButton>
                  </div>
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          {/* Main 60-Second Sequential Review Columns */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8 space-y-6">
              {/* What is happening? Context card */}
              <motion.section {...sectionEnter(1)} className="mm-surface rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">What is happening?</h2>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    Reporting period ending {req.asOf} · Goal: {describeObjective(req.objective).title}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {req.question || req.qualifyingOutcomeDefinition || dec.summary}
                </p>
              </motion.section>

              <motion.section {...sectionEnter(1)} className="mm-surface rounded-lg p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">1. What should change?</h2>
                  <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                    Original budget: {formatUsd(req.budgetUsd)} · Remaining: {formatUsd(Math.max(0, req.budgetUsd - proposedAllocatedUsd))}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="rounded-md border p-4 bg-[var(--bg-secondary)]/35">
                    <p className="text-xs text-[var(--text-secondary)]">Current Committed</p>
                    <p className="mt-1 font-mono text-xl font-medium">$0</p>
                    <p className="text-[11px] text-[var(--text-muted)]">Awaiting decision</p>
                  </div>
                  <div className="rounded-md border p-4 bg-[var(--accent-soft)]">
                    <p className="text-xs text-[var(--text-secondary)]">Proposed Spend</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-[var(--accent-dark)] tabular-nums">
                      <AnimatedNumber value={proposedAllocatedUsd} format={(n) => formatUsd(n)} />
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {dec.allocations.length > 0
                        ? `Across ${dec.allocations.length} market placement${dec.allocations.length === 1 ? "" : "s"}`
                        : "No spend recommended now"}
                    </p>
                  </div>
                  <div className="rounded-md border p-4 bg-[var(--bg-secondary)]/35">
                    <p className="text-xs text-[var(--text-secondary)]">Held Unallocated</p>
                    <p className="mt-1 font-mono text-xl font-medium text-[var(--warning)] tabular-nums">
                      <AnimatedNumber value={dec.unallocatedBudgetUsd} format={(n) => formatUsd(n)} />
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {dec.unallocatedBudgetUsd > 0 ? "Protected by caps / data limits" : "Fully allocated"}
                    </p>
                  </div>
                </div>

                {req.budgetUsd > 0 && (
                  <div className="space-y-1.5">
                    <div className="h-2.5 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                      <motion.div
                        initial={prefersReduced ? false : { scaleX: 0 }}
                        animate={{ scaleX: 1 }}
                        transition={{ duration: 0.45, ease: EASE_OUT }}
                        style={{
                          originX: 0,
                          width: `${Math.min(100, Math.round((proposedAllocatedUsd / req.budgetUsd) * 100))}%`,
                        }}
                        className="h-full bg-[var(--accent-dark)] rounded-full"
                      />
                    </div>
                    <div className="flex justify-between font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span>{Math.round((proposedAllocatedUsd / req.budgetUsd) * 100)}% deployed</span>
                      <span>{Math.round((dec.unallocatedBudgetUsd / req.budgetUsd) * 100)}% unallocated reserve</span>
                    </div>
                  </div>
                )}

                {dec.allocations.length > 0 ? (
                  <div className="divide-y border rounded-md">
                    {dec.allocations.map((alloc) => {
                      const sc = data.scopes.find((s) => s.scopeId === alloc.scopeId);
                      const cr = data.creatives.find((c) => c.adId === alloc.adId);
                      return (
                        <div
                          key={`${alloc.adId}-${alloc.scopeId}`}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                        >
                          <div>
                            <p className="font-semibold">
                              {sc?.region ?? sc?.country ?? "Market"} ·{" "}
                              {cr ? humanizeToken(cr.mediaType) : "Ad"}
                              {cr?.cta ? ` · ${cr.cta}` : ""}
                            </p>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              {sc?.platform} · {sc?.channel} · {sc?.audience}
                            </p>
                          </div>
                          <div className="text-right font-mono tabular-nums">
                            <span className="text-sm font-semibold">{formatUsd(alloc.allocationUsd)}</span>
                            {sc?.maxSpendUsd !== null && sc?.maxSpendUsd !== undefined && (
                              <span className="block text-[11px] text-[var(--text-muted)]">
                                Cap {formatUsd(sc.maxSpendUsd)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--text-secondary)] border rounded-md p-4 bg-[var(--bg-secondary)]/30">
                    Keep {formatUsd(dec.unallocatedBudgetUsd)} unallocated until unsettled reports clear or quality limits pass.
                  </p>
                )}
              </motion.section>

              <motion.section {...sectionEnter(2)} className="mm-surface rounded-lg p-6 space-y-5">
                <h2 className="text-base font-semibold">2. Why should it change &amp; do constraints hold?</h2>
                <p className="text-pretty text-sm leading-relaxed text-[var(--text-primary)]">{dec.rationale}</p>

                <div className="rounded-md border bg-[var(--bg-secondary)]/40 p-3.5 text-xs text-[var(--text-secondary)]">
                  <strong className="text-[var(--text-primary)]">Client Question:</strong> {req.question}
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-secondary)]">
                    Guardrail &amp; Risk Checks
                  </p>
                  {dec.checks.map((chk) => (
                    <div
                      key={chk.constraintName}
                      className="flex items-start justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex items-start gap-2">
                        {chk.passed === true && (
                          <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0 mt-0.5" />
                        )}
                        {chk.passed === false && (
                          <AlertTriangle className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5" />
                        )}
                        {chk.passed === null && (
                          <Clock className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" />
                        )}
                        <span>{chk.detail}</span>
                      </div>
                      <StatusBadge
                        tone={
                          chk.passed === true
                            ? "success"
                            : chk.passed === false
                              ? "danger"
                              : "warning"
                        }
                      >
                        {humanizeToken(chk.status)}
                      </StatusBadge>
                    </div>
                  ))}
                </div>
              </motion.section>

              <motion.section {...sectionEnter(3)} className="mm-surface rounded-lg p-6 space-y-5">
                <h2 className="text-base font-semibold">3. Supporting Performance Evidence</h2>

                {data.comparablePerformance.length > 0 && (
                  <div className="overflow-x-auto border rounded-md">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b bg-[var(--bg-secondary)]/60 text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                        <tr>
                          <th className="px-3.5 py-2.5 font-medium">Market &amp; Ad</th>
                          <th className="px-3.5 py-2.5 text-right font-medium">Spend</th>
                          <th className="px-3.5 py-2.5 text-right font-medium">Verified Results</th>
                          <th className="px-3.5 py-2.5 text-right font-medium">Cost / Result</th>
                          <th className="px-3.5 py-2.5 text-right font-medium">Quality Metric</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {data.comparablePerformance.map((row) => {
                          const cr = data.creatives.find((c) => c.adId === row.adId);
                          return (
                            <tr key={row.deliveryId}>
                              <td className="px-3.5 py-2.5">
                                <span className="font-medium block">
                                  {row.region ?? row.country} · {cr ? humanizeToken(cr.mediaType) : "Ad"}
                                  {row.eligible === false && (
                                    <span className="ml-1.5 text-[10px] text-[var(--danger)]">
                                      (Ineligible)
                                    </span>
                                  )}
                                </span>
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  {row.platform} · Delivered {row.deliveryDate}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                                {formatUsd(row.spendUsd)}
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                                {row.outcomesCount ?? "Pending"}
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums font-medium">
                                {formatUsd(row.costPerOutcomeUsd, 2)}
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                                {row.secondaryStatus === "confirmed" ? (
                                  <span>
                                    {formatPct(row.secondaryRatePct)} ({row.secondaryNumerator}/{row.secondaryDenominator})
                                  </span>
                                ) : (
                                  <span className="text-[var(--warning)]">
                                    {humanizeToken(row.secondaryStatus)}
                                    {row.secondarySettlesOn ? ` (${row.secondarySettlesOn})` : ""}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <MotionDisclosure
                  summary={
                    <span>
                      View supporting evidence &amp; source records ({dec.evidenceRefs.length} citations,{" "}
                      {data.auditTrail.length} audit entries)
                    </span>
                  }
                >
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {dec.evidenceRefs.map((ev, i) => (
                        <div
                          key={`${ev.sourceId}-${i}`}
                          className="rounded border bg-[var(--bg-surface)] p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="font-semibold">{ev.sourceId}</span>
                            <span className="text-[var(--text-muted)]">{ev.sourceTable}</span>
                          </div>
                          <p className="text-[var(--text-secondary)]">{ev.detail}</p>
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2 border-t pt-3">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                        Decision Audit Trail
                      </p>
                      {data.auditTrail.map((aud) => (
                        <div key={aud.auditId} className="flex items-center justify-between text-xs border-l-2 pl-3 py-0.5">
                          <div>
                            <span className="font-medium">{humanizeToken(aud.eventType)}</span>
                            <span className="text-[var(--text-secondary)]">
                              {" "}
                              — {aud.actor} ({aud.reasonText ?? humanizeToken(aud.toStatus)})
                            </span>
                          </div>
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            v{aud.versionNumber}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </MotionDisclosure>
              </motion.section>

              <motion.section {...sectionEnter(4)} className="mm-surface rounded-lg p-6 space-y-4">
                <h2 className="text-base font-semibold">4. What happens if approved &amp; next steps</h2>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Approving records this budget split (Version {dec.versionNumber}) so your media team can confirm it live. No live spend changes until confirmed.
                </p>

                {dec.creativeRecommendations.length > 0 && (
                  <div className="space-y-3">
                    {dec.creativeRecommendations.map((cr, idx) => (
                      <div key={idx} className="rounded-md border p-4 bg-[var(--accent-soft)] space-y-1.5 text-xs">
                        <div className="flex items-center justify-between font-mono">
                          <span className="font-semibold inline-flex items-center gap-1">
                            <Sparkles className="h-3.5 w-3.5" />
                            Suggested Creative Test ({humanizeToken(String(cr.element ?? "creative"))})
                          </span>
                          {cr.reference ? (
                            <span className="rounded border bg-[var(--bg-surface)] px-2 py-0.5">
                              Ref {String(cr.reference)}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-sm font-medium text-[var(--text-primary)]">
                          {String(cr.proposed_change ?? "")}
                        </p>
                        {cr.reason ? (
                          <p className="text-[var(--text-secondary)]">{String(cr.reason)}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}

                {dec.comparisons.length > 0 && (
                  <div className="space-y-3">
                    {dec.comparisons.map((cmp, idx) => (
                      <div key={idx} className="rounded-md border p-4 bg-[var(--bg-secondary)]/40 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">
                            {cmp.status === "analyzed" ? "Completed Split Comparison" : "Proposed Follow-up Test"}
                          </span>
                          <StatusBadge tone={cmp.status === "analyzed" ? "success" : "accent"}>
                            {humanizeToken(String(cmp.status ?? "proposed"))}
                          </StatusBadge>
                        </div>
                        {cmp.finding ? (
                          <p className="text-[var(--text-primary)]">{String(cmp.finding)}</p>
                        ) : null}
                        {cmp.decision_rule ? (
                          <p className="text-[var(--text-secondary)]">
                            <strong>Success rule:</strong> {String(cmp.decision_rule)}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </motion.section>
            </div>

            {/* Right Column: Actual Creative Previews */}
            <aside className="lg:col-span-4 space-y-5 lg:sticky lg:top-8">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Ads Under Review</h2>
                <span className="text-xs text-[var(--text-muted)]">
                  {data.creatives.length} creative{data.creatives.length === 1 ? "" : "s"}
                </span>
              </div>
              {data.creatives.slice(0, 4).map((cr) => {
                const delIds = new Set(
                  data.comparablePerformance.filter((p) => p.adId === cr.adId).map((p) => p.deliveryId),
                );
                const segs = data.videoSegments.filter((v) => delIds.has(v.deliveryId));
                const rec = dec.creativeRecommendations.find((r) => r.ad_variant_id === cr.adId);
                return (
                  <CreativePreview
                    key={cr.adId}
                    creative={cr}
                    compact
                    segments={segs}
                    highlightTimestamp={rec?.reference ? String(rec.reference) : null}
                  />
                );
              })}
            </aside>
          </div>
        </div>
      )}

      {/* Origin-aware Decline Modal */}
      <OriginDialog
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        ariaLabel="Decline recommendation"
        origin={rejectOrigin}
      >
        <form onSubmit={handleRejectSubmit} className="space-y-4">
          <h2 className="text-base font-semibold pr-8">Decline Recommendation</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Record why your team is holding back. Feedback is saved to History without modifying live campaign metrics.
          </p>
          <div className="space-y-1.5">
            <label htmlFor="reject-code" className="text-xs font-medium">
              Reason
            </label>
            <select
              id="reject-code"
              value={rejectReasonCode}
              onChange={(e) => setRejectReasonCode(e.target.value)}
              className="w-full min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-xs"
            >
              <option value="creative_direction_mismatch">Creative direction mismatch</option>
              <option value="market_operational_hold">Market or operational hold</option>
              <option value="awaiting_additional_evidence">Awaiting additional evidence</option>
              <option value="client_budget_freeze">Client budget freeze</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="reject-notes" className="text-xs font-medium">
              Note for your team
            </label>
            <textarea
              id="reject-notes"
              rows={3}
              required
              value={rejectReasonText}
              onChange={(e) => setRejectReasonText(e.target.value)}
              placeholder="Explain what should happen instead..."
              className="w-full rounded-md border bg-[var(--bg-surface)] p-3 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <TactileButton variant="secondary" onClick={() => setRejectOpen(false)}>
              Cancel
            </TactileButton>
            <TactileButton
              type="submit"
              variant="primary"
              busy={busyAction === "reject"}
              busyLabel="Saving..."
              className="bg-[var(--danger)] text-white"
            >
              Confirm Decline
            </TactileButton>
          </div>
        </form>
      </OriginDialog>

      {/* Origin-aware Record Outcome Modal */}
      <OriginDialog
        open={outcomeOpen}
        onClose={() => setOutcomeOpen(false)}
        ariaLabel="Record measured campaign outcome"
        origin={outcomeOrigin}
      >
        <form onSubmit={handleRecordOutcome} className="space-y-4">
          <h2 className="text-base font-semibold pr-8">Record Measured Outcome</h2>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="obs-spend" className="text-xs font-medium">
                Observed Spend (USD)
              </label>
              <input
                id="obs-spend"
                type="number"
                step="0.01"
                required
                value={obsSpend}
                onChange={(e) => setObsSpend(e.target.value)}
                className="w-full min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 font-mono text-xs tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="obs-outcomes" className="text-xs font-medium">
                Verified Outcomes
              </label>
              <input
                id="obs-outcomes"
                type="number"
                required
                value={obsOutcomes}
                onChange={(e) => setObsOutcomes(e.target.value)}
                className="w-full min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 font-mono text-xs tabular-nums"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="obs-sec" className="text-xs font-medium">
              Observed Quality Rate (%) — optional
            </label>
            <input
              id="obs-sec"
              type="number"
              step="0.01"
              value={obsSecPct}
              onChange={(e) => setObsSecPct(e.target.value)}
              className="w-full min-h-[40px] rounded-md border bg-[var(--bg-surface)] px-3 py-2 font-mono text-xs tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="obs-notes" className="text-xs font-medium">
              Notes
            </label>
            <textarea
              id="obs-notes"
              rows={2}
              value={obsNotes}
              onChange={(e) => setObsNotes(e.target.value)}
              className="w-full rounded-md border bg-[var(--bg-surface)] p-2.5 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <TactileButton variant="secondary" onClick={() => setOutcomeOpen(false)}>
              Cancel
            </TactileButton>
            <TactileButton
              type="submit"
              variant="primary"
              busy={busyAction === "outcome"}
              busyLabel="Saving..."
            >
              Save Outcome
            </TactileButton>
          </div>
        </form>
      </OriginDialog>
    </AppShell>
  );
}
