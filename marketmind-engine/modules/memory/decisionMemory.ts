import fs from 'node:fs';
import path from 'node:path';
import {
  DecisionMemoryEntry,
  PostDecisionOutcomeRecord,
  StructuredDecision,
} from '../domain/types';
import { resolveSafeWorkspacePath } from '../ingestion/evidenceLoader';
import { roundTo } from '../statistics/mathUtils';

export interface DecisionMemorySummaryStats {
  totalRecordedDecisions: number;
  acceptedCount: number;
  rejectedByUserCount: number;
  pendingOutcomeCount: number;
  evaluatedObservationalCount: number;
  evaluatedCausalCount: number;
  averageBudgetAllocatedRatio: number;
  abstainedCount: number;
}

/**
 * SECTION 11: Structured Decision Memory & Chronological Learning Ledger.
 * Records decisions, retrieved evidence, assumptions, and post-decision outcomes while strictly
 * enforcing temporal anti-leakage (never exposing outcomes settled after as_of) and never
 * conflating user acceptance or observational post-improvement with proven causality.
 */
export class DecisionMemoryStore {
  private entries = new Map<string, DecisionMemoryEntry>();
  private persistencePath: string | null = null;

  constructor(options?: { persistenceFilePath?: string; workspaceRoot?: string }) {
    if (options?.persistenceFilePath) {
      if (process.env.VERCEL) {
        this.persistencePath = path.join('/tmp', 'marketmind_data', path.basename(options.persistenceFilePath));
      } else {
        const root = options.workspaceRoot ?? process.cwd();
        this.persistencePath = resolveSafeWorkspacePath(root, options.persistenceFilePath);
      }
      this.loadFromDiskIfExists();
    }
  }

  private loadFromDiskIfExists(): void {
    if (!this.persistencePath || !fs.existsSync(this.persistencePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistencePath, 'utf-8')) as DecisionMemoryEntry[];
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item.caseId === 'string') {
            this.entries.set(item.caseId, item);
          }
        }
      }
    } catch {
      // Ignore corrupt persistence file rather than crashing initialization
    }
  }

  private persistToDisk(): void {
    if (!this.persistencePath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistencePath), { recursive: true });
      fs.writeFileSync(
        this.persistencePath,
        JSON.stringify(Array.from(this.entries.values()), null, 2),
        'utf-8',
      );
    } catch {
      // Non-fatal in read-only or ephemeral environments
    }
  }

  public recordDecision(decision: StructuredDecision): DecisionMemoryEntry {
    const existing = this.entries.get(decision.caseId);
    const modelAssumptions: string[] = [];
    for (const ev of decision.optionEvaluations) {
      modelAssumptions.push(
        `${ev.optionId}: response=${ev.spendResponse.modelType} (${ev.spendResponse.status}), posterior=${ev.outcomeRatePosterior.distribution}, fatigue=${ev.creativeFatigue.status}`,
      );
    }
    if (modelAssumptions.length === 0) {
      modelAssumptions.push(`No eligible performance evidence mounted (state=${decision.abstention.evidenceState}).`);
    }

    const entry: DecisionMemoryEntry = {
      caseId: decision.caseId,
      campaignId: decision.campaignId,
      clientId: decision.clientId,
      recordedAt: new Date().toISOString(),
      asOf: decision.asOf,
      decisionHash: decision.reproducibility.decisionHash,
      action: decision.action,
      budgetUsd: decision.budgetUsd,
      totalAllocatedUsd: decision.totalAllocatedUsd,
      unallocatedUsd: decision.unallocatedUsd,
      selectedAllocations: decision.allocations.map((a) => ({
        optionId: a.optionId,
        allocatedUsd: a.allocatedUsd,
      })),
      alternativeStrategiesCount: decision.counterfactualAnalysis?.scenarios.length ?? 0,
      retrievedEvidenceIds: Array.from(
        new Set(decision.provenanceLedger.map((p) => p.originalRecordId)),
      ),
      constraintSummary: `${decision.secondaryConstraint.metric} ${decision.secondaryConstraint.operator} ${decision.secondaryConstraint.limitPct}%`,
      modelAssumptions,
      explanationSummary: decision.explanation.summary,
      accepted: existing?.accepted ?? null,
      implementedBudgetUsd: existing?.implementedBudgetUsd ?? null,
      postDecisionOutcome: existing?.postDecisionOutcome ?? null,
      evaluationStatus: existing?.evaluationStatus ?? 'pending_implementation',
    };

    this.entries.set(entry.caseId, entry);
    this.persistToDisk();
    return entry;
  }

  public recordPostDecisionOutcome(
    caseId: string,
    outcome: PostDecisionOutcomeRecord,
  ): DecisionMemoryEntry {
    const entry = this.entries.get(caseId);
    if (!entry) {
      throw new Error(`Decision memory entry for case_id "${caseId}" not found.`);
    }
    if (!Number.isFinite(outcome.implementedBudgetUsd) || outcome.implementedBudgetUsd < 0) {
      throw new Error('implementedBudgetUsd must be a non-negative finite number.');
    }
    if (!Number.isFinite(outcome.observedOutcomes) || outcome.observedOutcomes < 0) {
      throw new Error('observedOutcomes must be a non-negative finite number.');
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(outcome.settledAt)) {
      throw new Error('settledAt must be an ISO date string (YYYY-MM-DD).');
    }

    // Never treat acceptance or post-decision improvement as causal proof unless randomizedHoldoutVerified=true
    const evaluationStatus: DecisionMemoryEntry['evaluationStatus'] = outcome.randomizedHoldoutVerified
      ? 'evaluated_causal'
      : 'evaluated_observational';

    const updated: DecisionMemoryEntry = {
      ...entry,
      accepted: outcome.accepted,
      implementedBudgetUsd: roundTo(outcome.implementedBudgetUsd, 2),
      postDecisionOutcome: {
        ...outcome,
        implementedBudgetUsd: roundTo(outcome.implementedBudgetUsd, 2),
      },
      evaluationStatus,
    };
    this.entries.set(caseId, updated);
    this.persistToDisk();
    return updated;
  }

  /**
   * Chronological retrieval with strict temporal anti-leakage:
   * Only returns prior decisions for the exact same campaignId whose decision date AND
   * settled outcome date are <= queryAsOf.
   */
  public queryPriorSettledDecisions(campaignId: string, queryAsOf: string): DecisionMemoryEntry[] {
    return Array.from(this.entries.values())
      .filter((e) => {
        if (e.campaignId !== campaignId) return false;
        if (e.asOf > queryAsOf) return false;
        if (e.postDecisionOutcome && e.postDecisionOutcome.settledAt.slice(0, 10) > queryAsOf) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.asOf.localeCompare(b.asOf));
  }

  public get(caseId: string): DecisionMemoryEntry | undefined {
    return this.entries.get(caseId);
  }

  public listAll(): DecisionMemoryEntry[] {
    return Array.from(this.entries.values()).sort((a, b) => a.caseId.localeCompare(b.caseId));
  }

  public getSummaryStats(): DecisionMemorySummaryStats {
    const all = this.listAll();
    const total = all.length;
    const acceptedCount = all.filter((e) => e.accepted === true).length;
    const rejectedByUserCount = all.filter((e) => e.accepted === false).length;
    const pendingOutcomeCount = all.filter((e) => e.postDecisionOutcome === null).length;
    const evaluatedObservationalCount = all.filter(
      (e) => e.evaluationStatus === 'evaluated_observational',
    ).length;
    const evaluatedCausalCount = all.filter((e) => e.evaluationStatus === 'evaluated_causal').length;
    const abstainedCount = all.filter((e) => e.action === 'abstain').length;

    const avgRatio =
      total > 0
        ? roundTo(
            all.reduce((s, e) => s + (e.budgetUsd > 0 ? e.totalAllocatedUsd / e.budgetUsd : 0), 0) /
              total,
            4,
          )
        : 0;

    return {
      totalRecordedDecisions: total,
      acceptedCount,
      rejectedByUserCount,
      pendingOutcomeCount,
      evaluatedObservationalCount,
      evaluatedCausalCount,
      averageBudgetAllocatedRatio: avgRatio,
      abstainedCount,
    };
  }
}
