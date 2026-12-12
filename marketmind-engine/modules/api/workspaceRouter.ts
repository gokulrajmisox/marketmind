import express, { Request, Response, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  MountedHackerrankDataset,
  hashEvidencePayload,
  loadMountedHackerrankDataset,
} from '../ingestion/hackerrankBridge';
import { loadDefaultConfig, runDecisionEngine } from '../decision/engine';
import { evaluateOptionAtSpend } from '../optimizer/budgetOptimizer';
import { DecisionMemoryStore } from '../memory/decisionMemory';
import { MarketingRequest, StructuredDecision } from '../domain/types';
import { resolveSafeWorkspacePath } from '../ingestion/evidenceLoader';
import { parseCsv, serializeCsv } from '../ingestion/csvParser';
import { SupabaseWorkspaceBridge } from '../storage/supabaseSync';

export type LifecycleStatus =
  | 'generated'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'modified'
  | 'implemented'
  | 'outcome_recorded'
  | 'evaluated';

export type DecisionCategory =
  | 'increase_budget'
  | 'reduce_budget'
  | 'reallocate_budget'
  | 'test_new_creative'
  | 'monitor_performance'
  | 'insufficient_evidence'
  | 'keep_budget_unallocated';

export interface WorkspaceAllocation {
  adId: string;
  scopeId: string;
  allocationUsd: number;
}

export interface ConstraintCheckView {
  constraintName: string;
  constraintType: 'secondary_metric' | 'budget_cap' | 'scope_cap' | 'ad_limit' | 'eligibility';
  operator: string | null;
  thresholdValue: number | null;
  observedValue: number | null;
  passed: boolean | null;
  status: 'passed' | 'failed' | 'pending' | 'unavailable';
  detail: string;
}

export interface DecisionVersionRecord {
  decisionId: string;
  caseId: string;
  campaignId: string;
  versionNumber: number;
  parentDecisionId: string | null;
  status: LifecycleStatus;
  category: DecisionCategory;
  summary: string;
  rationale: string;
  allocations: WorkspaceAllocation[];
  unallocatedBudgetUsd: number;
  decisionMetrics: Array<Record<string, unknown>>;
  creativeRecommendations: Array<Record<string, unknown>>;
  comparisons: Array<Record<string, unknown>>;
  evidenceRefs: Array<{ sourceId: string; sourceTable: string; detail: string; reportingPeriod: string | null }>;
  snapshotHash: string;
  checks: ConstraintCheckView[];
  createdAt: string;
}

export interface AuditEventRecord {
  auditId: string;
  decisionId: string;
  caseId: string;
  campaignId: string;
  brand: string;
  versionNumber: number;
  fromStatus: string | null;
  toStatus: LifecycleStatus;
  actor: string;
  eventType:
    | 'recommendation_created'
    | 'evidence_reviewed'
    | 'decision_approved'
    | 'decision_rejected'
    | 'decision_modified'
    | 'budget_change_confirmed'
    | 'outcome_recorded'
    | 'decision_evaluated';
  reasonCode: string | null;
  reasonText: string | null;
  createdAt: string;
}

export interface ActualOutcomeView {
  outcomeId: string;
  decisionId: string;
  caseId: string;
  observedSpendUsd: number;
  qualifyingOutcomes: number;
  observedPrimaryValue: number | null;
  observedSecondaryPct: number | null;
  metSecondaryLimit: boolean | null;
  windowStart: string;
  windowEnd: string;
  notes: string | null;
  recordedAt: string;
}

export interface BudgetScenarioView {
  scenarioId: string;
  caseId: string;
  name: string;
  scenarioKind: 'current' | 'recommended' | 'hypothetical';
  allocations: WorkspaceAllocation[];
  unallocatedBudgetUsd: number;
  notes: string | null;
  createdAt: string;
}

const VALID_TRANSITIONS: Record<LifecycleStatus, LifecycleStatus[]> = {
  generated: ['pending_review', 'approved', 'rejected', 'modified'],
  pending_review: ['approved', 'rejected', 'modified'],
  approved: ['implemented', 'modified'],
  modified: ['approved', 'implemented', 'modified'],
  rejected: ['pending_review', 'modified'],
  implemented: ['outcome_recorded'],
  outcome_recorded: ['evaluated'],
  evaluated: [],
};

export async function createWorkspaceRouter(
  workspaceRoot: string,
  memoryStore: DecisionMemoryStore,
): Promise<Router> {
  const router = express.Router();
  const dataset = await loadMountedHackerrankDataset(workspaceRoot);
  const sqliteMod = await import('node:sqlite');
  const dbDir = process.env.VERCEL
    ? path.join('/tmp', 'marketmind_data')
    : path.resolve(workspaceRoot, 'data');
  fs.mkdirSync(dbDir, { recursive: true });
  const db = new sqliteMod.DatabaseSync(path.join(dbDir, 'marketmind_workspace.db'));
  const supabaseBridge = new SupabaseWorkspaceBridge();

  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS ws_decisions (
      decision_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      parent_decision_id TEXT,
      status TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL,
      rationale TEXT NOT NULL,
      allocations_json TEXT NOT NULL,
      unallocated_budget_usd REAL NOT NULL,
      decision_metrics_json TEXT NOT NULL,
      creative_recommendations_json TEXT NOT NULL,
      comparisons_json TEXT NOT NULL,
      evidence_refs_json TEXT NOT NULL,
      snapshot_hash TEXT NOT NULL,
      checks_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (case_id, version_number)
    );
    CREATE TABLE IF NOT EXISTS ws_audit (
      audit_id TEXT PRIMARY KEY,
      decision_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      brand TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      from_status TEXT,
      to_status TEXT NOT NULL,
      actor TEXT NOT NULL,
      event_type TEXT NOT NULL,
      reason_code TEXT,
      reason_text TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ws_outcomes (
      outcome_id TEXT PRIMARY KEY,
      decision_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      observed_spend_usd REAL NOT NULL,
      qualifying_outcomes INTEGER NOT NULL,
      observed_primary_value REAL,
      observed_secondary_pct REAL,
      met_secondary_limit INTEGER,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      notes TEXT,
      recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ws_scenarios (
      scenario_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      name TEXT NOT NULL,
      scenario_kind TEXT NOT NULL,
      allocations_json TEXT NOT NULL,
      unallocated_budget_usd REAL NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL
    );
  `);

  const engineCache = new Map<string, StructuredDecision>();

  function inferSourceTable(sourceId: string): string {
    if (sourceId.startsWith('outcome-report')) return 'outcome_reports';
    if (sourceId.startsWith('secondary-report')) return 'secondary_reports';
    if (sourceId.startsWith('delivery')) return 'delivery_report';
    if (sourceId.startsWith('ab-test')) return 'ab_tests';
    if (sourceId.startsWith('ad-limit')) return 'ad_limits';
    if (sourceId.startsWith('scope')) return 'case_scopes';
    if (sourceId.startsWith('video-segment')) return 'video_segment_metrics';
    return 'marketing_requests';
  }

  function validateAllocations(
    req: MarketingRequest,
    allocs: WorkspaceAllocation[],
    ds: MountedHackerrankDataset,
  ): { valid: boolean; totalAllocatedUsd: number; unallocatedBudgetUsd: number; checks: ConstraintCheckView[] } {
    const checks: ConstraintCheckView[] = [];
    let valid = true;
    let totalAllocated = 0;
    const scopeMap = new Map(ds.scopes.map((s) => [s.scopeId, s]));
    const adSet = new Set(ds.creatives.map((c) => c.adId));
    const scopeTotals = new Map<string, number>();

    const delByScopeAd = new Map<string, typeof ds.deliveries>();
    for (const d of ds.deliveries) {
      if (d.deliveryDate <= req.asOf) {
        const key = `${d.scopeId}__${d.adId}`;
        const list = delByScopeAd.get(key) ?? [];
        list.push(d);
        delByScopeAd.set(key, list);
      }
    }
    const secByDelivery = new Map<string, typeof ds.secondaries>();
    for (const s of ds.secondaries) {
      const list = secByDelivery.get(s.deliveryId) ?? [];
      list.push(s);
      secByDelivery.set(s.deliveryId, list);
    }

    for (const a of allocs) {
      if (!Number.isFinite(a.allocationUsd) || a.allocationUsd < 0) {
        valid = false;
        checks.push({
          constraintName: `non_negative_${a.adId}`,
          constraintType: 'budget_cap',
          operator: '>=',
          thresholdValue: 0,
          observedValue: a.allocationUsd,
          passed: false,
          status: 'failed',
          detail: `Allocation for ${a.adId} cannot be negative.`,
        });
        continue;
      }
      totalAllocated += a.allocationUsd;
      scopeTotals.set(a.scopeId, (scopeTotals.get(a.scopeId) ?? 0) + a.allocationUsd);

      if (!adSet.has(a.adId)) {
        valid = false;
        checks.push({
          constraintName: `ad_known_${a.adId}`,
          constraintType: 'eligibility',
          operator: null,
          thresholdValue: null,
          observedValue: null,
          passed: false,
          status: 'failed',
          detail: `Ad ${a.adId} is not present in the catalog.`,
        });
      }

      const scope = scopeMap.get(a.scopeId);
      if (!scope) {
        valid = false;
        checks.push({
          constraintName: `scope_known_${a.scopeId}`,
          constraintType: 'eligibility',
          operator: null,
          thresholdValue: null,
          observedValue: null,
          passed: false,
          status: 'failed',
          detail: `Placement ${a.scopeId} does not exist.`,
        });
      } else {
        if (scope.caseId && scope.caseId !== req.caseId) {
          valid = false;
          checks.push({
            constraintName: `scope_case_${a.scopeId}`,
            constraintType: 'eligibility',
            operator: null,
            thresholdValue: null,
            observedValue: null,
            passed: false,
            status: 'failed',
            detail: `Placement ${a.scopeId} belongs to ${scope.caseId}, not ${req.caseId}.`,
          });
        }
        if (scope.eligible === false && a.allocationUsd > 0) {
          valid = false;
          checks.push({
            constraintName: `scope_eligible_${a.scopeId}`,
            constraintType: 'eligibility',
            operator: '==',
            thresholdValue: 1,
            observedValue: 0,
            passed: false,
            status: 'failed',
            detail: `Placement ${a.scopeId} (${scope.region ?? scope.country}) is marked ineligible.`,
          });
        }
      }

      const adCap = ds.adLimits
        .filter((l) => l.scopeId === a.scopeId && l.adId === a.adId && l.effectiveOn <= req.asOf)
        .sort((x, y) => y.reportedOn.localeCompare(x.reportedOn))[0];
      if (adCap && adCap.maxSpendUsd !== null) {
        const passed = a.allocationUsd <= adCap.maxSpendUsd + 0.01;
        if (!passed) valid = false;
        checks.push({
          constraintName: `ad_cap_${a.adId}_${a.scopeId}`,
          constraintType: 'ad_limit',
          operator: '<=',
          thresholdValue: adCap.maxSpendUsd,
          observedValue: a.allocationUsd,
          passed,
          status: passed ? 'passed' : 'failed',
          detail: passed
            ? `Within creative spend cap ($${adCap.maxSpendUsd}): ${adCap.reason}`
            : `Exceeds creative spend cap ($${adCap.maxSpendUsd}): ${adCap.reason}`,
        });
      }

      if (a.allocationUsd > 0) {
        const dels = delByScopeAd.get(`${a.scopeId}__${a.adId}`) ?? [];
        const settledSecs = dels
          .flatMap((d) => secByDelivery.get(d.deliveryId) ?? [])
          .filter((s) => s.reportedOn <= req.asOf)
          .sort((x, y) => y.reportedOn.localeCompare(x.reportedOn));

        if (settledSecs.length > 0) {
          const latest = settledSecs[0];
          if (latest.numerator !== null && latest.denominator !== null && latest.denominator > 0 && !latest.settlesOn) {
            const pct = Math.round((latest.numerator / latest.denominator) * 10000) / 100;
            const passed =
              req.secondaryOperator === '<='
                ? pct <= req.secondaryLimitPct + 1e-6
                : req.secondaryOperator === '>='
                  ? pct >= req.secondaryLimitPct - 1e-6
                  : pct <= req.secondaryLimitPct;
            if (!passed) valid = false;
            checks.push({
              constraintName: `${req.secondaryMetric}_${a.adId}_${a.scopeId}`,
              constraintType: 'secondary_metric',
              operator: req.secondaryOperator,
              thresholdValue: req.secondaryLimitPct,
              observedValue: pct,
              passed,
              status: passed ? 'passed' : 'failed',
              detail: `${req.secondaryMetric} for ${a.adId} in ${scope?.region ?? a.scopeId}: ${pct}% (${latest.numerator}/${latest.denominator}) vs ${req.secondaryOperator} ${req.secondaryLimitPct}%`,
            });
          } else {
            valid = false;
            checks.push({
              constraintName: `${req.secondaryMetric}_${a.adId}_${a.scopeId}`,
              constraintType: 'secondary_metric',
              operator: req.secondaryOperator,
              thresholdValue: req.secondaryLimitPct,
              observedValue: null,
              passed: null,
              status: 'pending',
              detail: `${req.secondaryMetric} for ${a.adId} in ${scope?.region ?? a.scopeId} is pending${latest.settlesOn ? ` (expected ${latest.settlesOn})` : ''}.`,
            });
          }
        }
      }
    }

    for (const [scopeId, sum] of scopeTotals.entries()) {
      const scope = scopeMap.get(scopeId);
      if (scope && scope.maxSpendUsd !== null) {
        const passed = sum <= scope.maxSpendUsd + 0.01;
        if (!passed) valid = false;
        checks.push({
          constraintName: `scope_cap_${scopeId}`,
          constraintType: 'scope_cap',
          operator: '<=',
          thresholdValue: scope.maxSpendUsd,
          observedValue: sum,
          passed,
          status: passed ? 'passed' : 'failed',
          detail: `${scope.region ?? scope.country} placement ($${sum.toFixed(0)}) vs cap $${scope.maxSpendUsd.toFixed(0)}`,
        });
      }
    }

    const budgetPassed = totalAllocated <= req.budgetUsd + 0.01;
    if (!budgetPassed) valid = false;
    checks.push({
      constraintName: 'total_request_budget',
      constraintType: 'budget_cap',
      operator: '<=',
      thresholdValue: req.budgetUsd,
      observedValue: Math.round(totalAllocated * 100) / 100,
      passed: budgetPassed,
      status: budgetPassed ? 'passed' : 'failed',
      detail: `Allocated $${totalAllocated.toFixed(2)} of $${req.budgetUsd.toFixed(2)} budget`,
    });

    return {
      valid,
      totalAllocatedUsd: Math.round(totalAllocated * 100) / 100,
      unallocatedBudgetUsd: Math.round(Math.max(0, req.budgetUsd - totalAllocated) * 100) / 100,
      checks,
    };
  }

  function classifyCategory(
    allocs: WorkspaceAllocation[],
    unallocUsd: number,
    budgetUsd: number,
    creativeRecs: Array<Record<string, unknown>>,
    comparisons: Array<Record<string, unknown>>,
    rationale: string,
  ): DecisionCategory {
    const rLow = rationale.toLowerCase();
    if (allocs.length === 0 && unallocUsd >= budgetUsd - 0.01) {
      if (creativeRecs.length > 0 || comparisons.some((c) => c.status === 'proposed')) return 'test_new_creative';
      if (rLow.includes('pending') || rLow.includes('insufficient') || rLow.includes('no settled')) {
        return 'insufficient_evidence';
      }
      return 'keep_budget_unallocated';
    }
    if (creativeRecs.length > 0 || comparisons.some((c) => c.status === 'proposed')) return 'test_new_creative';
    if (allocs.length > 1) return 'reallocate_budget';
    if (unallocUsd > 0 && allocs.length === 1) return 'monitor_performance';
    return 'increase_budget';
  }

  function buildInitialDecisionForRequest(
    req: MarketingRequest,
    ds: MountedHackerrankDataset,
  ): DecisionVersionRecord {
    const worked = ds.workedPlans.get(req.caseId);
    let allocs: WorkspaceAllocation[] = [];
    let unallocUsd = req.budgetUsd;
    let decisionMetrics: Array<Record<string, unknown>> = [];
    let creativeRecs: Array<Record<string, unknown>> = [];
    let comparisons: Array<Record<string, unknown>> = [];
    let evidenceRefs: Array<{ sourceId: string; sourceTable: string; detail: string; reportingPeriod: string | null }> = [];
    let rationale = '';

    const workedAllocs: WorkspaceAllocation[] = worked
      ? worked.allocations.map((a) => ({
          adId: a.adVariantId,
          scopeId: a.scopeId,
          allocationUsd: a.allocationUsd,
        }))
      : [];
    const workedCheck = worked ? validateAllocations(req, workedAllocs, ds) : null;

    if (worked && workedCheck?.valid) {
      allocs = workedAllocs;
      unallocUsd = worked.unallocatedBudgetUsd;
      decisionMetrics = worked.decisionMetrics;
      creativeRecs = worked.creativeRecommendations;
      comparisons = worked.comparisons;
      evidenceRefs = worked.evidenceRefs.map((e) => ({
        sourceId: e.source_id,
        sourceTable: inferSourceTable(e.source_id),
        detail: e.detail,
        reportingPeriod: `<= ${req.asOf}`,
      }));
      rationale = worked.rationale;
    } else {
      let engineDecision = engineCache.get(req.caseId);
      if (!engineDecision) {
        engineDecision = runDecisionEngine(req, ds.evidenceStore);
        engineCache.set(req.caseId, engineDecision);
      }
      allocs = engineDecision.allocations.map((a) => {
        const match = a.market.match(/\((scope_\d+)\)/);
        const scopeId = match ? match[1] : a.optionId.split('__')[1] ?? 'scope_unknown';
        return {
          adId: a.adId,
          scopeId,
          allocationUsd: a.allocatedUsd,
        };
      });
      unallocUsd = engineDecision.unallocatedUsd;
      decisionMetrics = engineDecision.optionEvaluations.map((ev) => ({
        ad_variant_id: ev.adId,
        scope: { scope_id: ev.market },
        spend_usd: ev.totalSpendUsd,
        qualifying_outcomes: ev.totalConfirmedOutcomes,
        primary: {
          name: ev.primaryMetric.name,
          value: ev.primaryMetric.value,
          unit: ev.primaryMetric.unit,
          status: ev.primaryMetric.value !== null ? 'confirmed' : 'unavailable',
        },
        secondary: {
          name: ev.secondaryMetric.name,
          value: ev.secondaryMetric.value,
          unit: '%',
          status: ev.constraintCheck.verdict === 'unresolved_insufficient_evidence' ? 'pending' : 'confirmed',
          operator: ev.constraintCheck.operator,
          limit: ev.constraintCheck.thresholdPct,
          meets_limit:
            ev.constraintCheck.verdict === 'compliant'
              ? true
              : ev.constraintCheck.verdict === 'unresolved_insufficient_evidence'
                ? null
                : false,
        },
      }));
      if (engineDecision.experimentRecommendation.recommended) {
        comparisons.push({
          status: 'proposed',
          comparison_id: null,
          arms: engineDecision.experimentRecommendation.alternatives,
          varied: [engineDecision.experimentRecommendation.whatToTest],
          held_fixed: ['campaign objective', 'secondary limit'],
          decision_rule: engineDecision.experimentRecommendation.evidenceThatWouldChangeDecision,
        });
      }
      evidenceRefs = engineDecision.provenanceLedger.slice(0, 12).map((p) => ({
        sourceId: p.originalRecordId,
        sourceTable: p.sourceDataset,
        detail: `${p.metric}: ${p.rawValue ?? 'n/a'}`,
        reportingPeriod: p.reportingPeriod,
      }));
      rationale = engineDecision.explanation.summary;
    }

    const val = validateAllocations(req, allocs, ds);
    const category = classifyCategory(allocs, unallocUsd, req.budgetUsd, creativeRecs, comparisons, rationale);
    const allocated = Math.round(Math.max(0, req.budgetUsd - unallocUsd) * 100) / 100;
    const summary =
      allocs.length === 0
        ? `Keep $${unallocUsd.toFixed(0)} unallocated`
        : `Allocate $${allocated.toFixed(0)} across ${allocs.length} placement${allocs.length === 1 ? '' : 's'}${unallocUsd > 0 ? ` ($${unallocUsd.toFixed(0)} unallocated)` : ''}`;

    return {
      decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      caseId: req.caseId,
      campaignId: req.campaignId,
      versionNumber: 1,
      parentDecisionId: null,
      status: 'pending_review',
      category,
      summary,
      rationale,
      allocations: allocs,
      unallocatedBudgetUsd: unallocUsd,
      decisionMetrics,
      creativeRecommendations: creativeRecs,
      comparisons,
      evidenceRefs,
      snapshotHash: hashEvidencePayload({ caseId: req.caseId, asOf: req.asOf, evidenceRefs }),
      checks: val.checks,
      createdAt: `${req.asOf}T09:00:00Z`,
    };
  }

  function rowToDecision(row: Record<string, unknown>): DecisionVersionRecord {
    return {
      decisionId: String(row.decision_id),
      caseId: String(row.case_id),
      campaignId: String(row.campaign_id),
      versionNumber: Number(row.version_number),
      parentDecisionId: row.parent_decision_id ? String(row.parent_decision_id) : null,
      status: String(row.status) as LifecycleStatus,
      category: String(row.category) as DecisionCategory,
      summary: String(row.summary),
      rationale: String(row.rationale),
      allocations: JSON.parse(String(row.allocations_json)) as WorkspaceAllocation[],
      unallocatedBudgetUsd: Number(row.unallocated_budget_usd),
      decisionMetrics: JSON.parse(String(row.decision_metrics_json)) as Array<Record<string, unknown>>,
      creativeRecommendations: JSON.parse(String(row.creative_recommendations_json)) as Array<Record<string, unknown>>,
      comparisons: JSON.parse(String(row.comparisons_json)) as Array<Record<string, unknown>>,
      evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as DecisionVersionRecord['evidenceRefs'],
      snapshotHash: String(row.snapshot_hash),
      checks: JSON.parse(String(row.checks_json)) as ConstraintCheckView[],
      createdAt: String(row.created_at),
    };
  }

  function persistDecisionAndAudit(
    rec: DecisionVersionRecord,
    brand: string,
    audit: Omit<AuditEventRecord, 'auditId' | 'decisionId' | 'caseId' | 'campaignId' | 'brand' | 'versionNumber' | 'createdAt'> & { createdAt?: string },
  ): void {
    db.prepare(
      `INSERT INTO ws_decisions (
        decision_id, case_id, campaign_id, version_number, parent_decision_id, status, category,
        summary, rationale, allocations_json, unallocated_budget_usd, decision_metrics_json,
        creative_recommendations_json, comparisons_json, evidence_refs_json, snapshot_hash, checks_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      rec.decisionId,
      rec.caseId,
      rec.campaignId,
      rec.versionNumber,
      rec.parentDecisionId,
      rec.status,
      rec.category,
      rec.summary,
      rec.rationale,
      JSON.stringify(rec.allocations),
      rec.unallocatedBudgetUsd,
      JSON.stringify(rec.decisionMetrics),
      JSON.stringify(rec.creativeRecommendations),
      JSON.stringify(rec.comparisons),
      JSON.stringify(rec.evidenceRefs),
      rec.snapshotHash,
      JSON.stringify(rec.checks),
      rec.createdAt,
    );

    const auditId = `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const auditCreatedAt = audit.createdAt ?? rec.createdAt;
    db.prepare(
      `INSERT INTO ws_audit (
        audit_id, decision_id, case_id, campaign_id, brand, version_number,
        from_status, to_status, actor, event_type, reason_code, reason_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      auditId,
      rec.decisionId,
      rec.caseId,
      rec.campaignId,
      brand,
      rec.versionNumber,
      audit.fromStatus,
      audit.toStatus,
      audit.actor,
      audit.eventType,
      audit.reasonCode,
      audit.reasonText,
      auditCreatedAt,
    );

    void supabaseBridge.syncDecisionAndAudit(rec, {
      auditId,
      decisionId: rec.decisionId,
      caseId: rec.caseId,
      campaignId: rec.campaignId,
      brand,
      versionNumber: rec.versionNumber,
      fromStatus: audit.fromStatus,
      toStatus: audit.toStatus,
      actor: audit.actor,
      eventType: audit.eventType,
      reasonCode: audit.reasonCode,
      reasonText: audit.reasonText,
      createdAt: auditCreatedAt,
    });
  }

  // Seed initial worked decisions (37 sample cases + first 25 scored cases) on first boot if empty
  if (dataset) {
    const existingCountRow = db.prepare('SELECT COUNT(*) as cnt FROM ws_decisions').get() as { cnt: number };
    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    if (existingCountRow.cnt === 0) {
      const seedRequests = [
        ...dataset.sampleRequests,
        ...dataset.scoredRequests.slice(0, 30),
      ];
      for (const req of seedRequests) {
        const rec = buildInitialDecisionForRequest(req, dataset);
        const brand = campById.get(req.campaignId)?.brand ?? req.clientId;
        persistDecisionAndAudit(rec, brand, {
          fromStatus: 'generated',
          toStatus: 'pending_review',
          actor: 'MarketMind Planner',
          eventType: 'recommendation_created',
          reasonCode: null,
          reasonText: rec.summary,
        });
      }
    }

    if (supabaseBridge.isConfigured) {
      const allSeededRows = db.prepare('SELECT * FROM ws_decisions').all() as Array<Record<string, unknown>>;
      const allSeededAudits = db.prepare('SELECT * FROM ws_audit').all() as Array<Record<string, unknown>>;
      void supabaseBridge
        .seedCatalogSnapshot(dataset)
        .then(() =>
          supabaseBridge.syncInitialSeedBatch(
            allSeededRows.map((r) => rowToDecision(r)),
            allSeededAudits.map((a) => ({
              auditId: String(a.audit_id),
              decisionId: String(a.decision_id),
              caseId: String(a.case_id),
              campaignId: String(a.campaign_id),
              brand: String(a.brand),
              versionNumber: Number(a.version_number),
              fromStatus: a.from_status ? String(a.from_status) : null,
              toStatus: String(a.to_status),
              actor: String(a.actor),
              eventType: String(a.event_type),
              reasonCode: a.reason_code ? String(a.reason_code) : null,
              reasonText: a.reason_text ? String(a.reason_text) : null,
              createdAt: String(a.created_at),
            })),
          ),
        );
    }
  }

  function getOrBuildLatestDecision(caseId: string): { request: MarketingRequest; decision: DecisionVersionRecord } | null {
    if (!dataset) return null;
    const req =
      dataset.sampleRequests.find((r) => r.caseId === caseId) ??
      dataset.scoredRequests.find((r) => r.caseId === caseId);
    if (!req) return null;

    const existingRow = db
      .prepare('SELECT * FROM ws_decisions WHERE case_id = ? ORDER BY version_number DESC LIMIT 1')
      .get(caseId) as Record<string, unknown> | undefined;

    if (existingRow) {
      return { request: req, decision: rowToDecision(existingRow) };
    }

    const fresh = buildInitialDecisionForRequest(req, dataset);
    const brand = dataset.campaigns.find((c) => c.campaignId === req.campaignId)?.brand ?? req.clientId;
    persistDecisionAndAudit(fresh, brand, {
      fromStatus: 'generated',
      toStatus: 'pending_review',
      actor: 'MarketMind Planner',
      eventType: 'recommendation_created',
      reasonCode: null,
      reasonText: fresh.summary,
    });
    return { request: req, decision: fresh };
  }

  const initialDecisionCache = new Map<string, DecisionVersionRecord>();
  let lastEvaluatedAt: string | null = null;

  function getLatestPersistedMap(): Map<string, DecisionVersionRecord> {
    const latestRows = db
      .prepare(
        `SELECT d.* FROM ws_decisions d
         JOIN (SELECT case_id, MAX(version_number) AS max_ver FROM ws_decisions GROUP BY case_id) m
         ON d.case_id = m.case_id AND d.version_number = m.max_ver
         ORDER BY d.case_id ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return new Map(latestRows.map((r) => [String(r.case_id), rowToDecision(r)]));
  }

  function resolveDecisionForRequest(
    req: MarketingRequest,
    persistedMap: Map<string, DecisionVersionRecord>,
  ): DecisionVersionRecord {
    const persisted = persistedMap.get(req.caseId);
    if (persisted) return persisted;
    const cached = initialDecisionCache.get(req.caseId);
    if (cached) return cached;
    if (!dataset) {
      throw new Error('Dataset not mounted');
    }
    const built = buildInitialDecisionForRequest(req, dataset);
    initialDecisionCache.set(req.caseId, built);
    return built;
  }

  function deriveCampaignMetrics(
    persistedMap: Map<string, DecisionVersionRecord>,
    filterCampaignId?: string,
  ) {
    if (!dataset) return [];
    const allReqs = [...dataset.sampleRequests, ...dataset.scoredRequests];
    const scopeMap = new Map(dataset.scopes.map((s) => [s.scopeId, s]));
    const targetCampaigns =
      filterCampaignId && filterCampaignId !== 'all'
        ? dataset.campaigns.filter((c) => c.campaignId === filterCampaignId)
        : dataset.campaigns;

    return targetCampaigns.map((c) => {
      const cReqs = allReqs.filter((r) => r.campaignId === c.campaignId);
      const cAds = dataset.creatives.filter((cr) => cr.campaignId === c.campaignId);
      const campAdIds = new Set(cAds.filter((a) => a.adSource === 'campaign').map((a) => a.adId));
      const allAdIds = new Set(cAds.map((a) => a.adId));
      const deliveries = dataset.deliveries.filter((d) => campAdIds.has(d.adId));
      const delIds = new Set(deliveries.map((d) => d.deliveryId));

      let actualSpendUsd = 0;
      let impressions = 0;
      let clicks = 0;
      for (const d of deliveries) {
        actualSpendUsd += d.spendUsd;
        impressions += d.impressions;
        clicks += d.clicks;
      }

      const outcomesByDelivery = new Map<string, number>();
      for (const o of dataset.outcomes) {
        if (delIds.has(o.deliveryId) && o.stage === 'outcome' && o.count !== null) {
          outcomesByDelivery.set(
            o.deliveryId,
            Math.max(outcomesByDelivery.get(o.deliveryId) ?? 0, o.count),
          );
        }
      }
      let confirmedOutcomes = 0;
      for (const val of outcomesByDelivery.values()) {
        confirmedOutcomes += val;
      }

      const costPerOutcomeUsd =
        confirmedOutcomes > 0 ? Math.round((actualSpendUsd / confirmedOutcomes) * 100) / 100 : null;
      const conversionRatePct =
        clicks > 0 && confirmedOutcomes > 0
          ? Math.round((confirmedOutcomes / clicks) * 10000) / 100
          : null;

      const valueReq = cReqs.find((r) => r.outcomeValueUsd !== null && r.outcomeValueUsd !== undefined);
      const unitValue = valueReq?.outcomeValueUsd ?? null;
      const roas =
        unitValue !== null && actualSpendUsd > 0 && confirmedOutcomes > 0
          ? Math.round(((confirmedOutcomes * unitValue) / actualSpendUsd) * 100) / 100
          : null;
      const netValueUsd =
        unitValue !== null
          ? Math.round((confirmedOutcomes * unitValue - actualSpendUsd) * 100) / 100
          : null;

      let requestedBudgetUsd = 0;
      let recommendedAllocatedUsd = 0;
      let unallocatedBudgetUsd = 0;
      let failedChecksCount = 0;
      let pendingChecksCount = 0;
      let insufficientCount = 0;
      let scaleCount = 0;
      let reduceCount = 0;
      let needsReviewCount = 0;

      const resolvedDecs = cReqs.map((r) => {
        const dec = resolveDecisionForRequest(r, persistedMap);
        requestedBudgetUsd += r.budgetUsd;
        recommendedAllocatedUsd += Math.max(0, r.budgetUsd - dec.unallocatedBudgetUsd);
        unallocatedBudgetUsd += dec.unallocatedBudgetUsd;
        if (dec.status === 'pending_review' || dec.status === 'generated') needsReviewCount++;
        if (dec.checks.some((ck) => ck.passed === false)) failedChecksCount++;
        if (dec.checks.some((ck) => ck.status === 'pending')) pendingChecksCount++;
        if (dec.category === 'insufficient_evidence') insufficientCount++;
        if (dec.category === 'increase_budget') scaleCount++;
        if (dec.category === 'reduce_budget' || dec.category === 'keep_budget_unallocated') reduceCount++;
        return dec;
      });

      const allocRatio = requestedBudgetUsd > 0 ? recommendedAllocatedUsd / requestedBudgetUsd : 0;
      let performanceStatus: 'Scale' | 'Watch' | 'Reduce' | 'Insufficient Data' = 'Watch';
      if (
        resolvedDecs.length === 0 ||
        confirmedOutcomes === 0 ||
        insufficientCount >= Math.ceil(resolvedDecs.length / 2)
      ) {
        performanceStatus = 'Insufficient Data';
      } else if (
        (failedChecksCount > 0 && allocRatio < 0.5) ||
        reduceCount > scaleCount ||
        allocRatio === 0
      ) {
        performanceStatus = 'Reduce';
      } else if (scaleCount > 0 || (allocRatio >= 0.72 && failedChecksCount === 0 && pendingChecksCount === 0)) {
        performanceStatus = 'Scale';
      }

      const marketsSet = new Set<string>();
      for (const s of dataset.scopes) {
        const reqMatch = cReqs.some((r) => r.caseId === s.caseId);
        if (reqMatch) marketsSet.add(s.region ?? s.country);
      }
      if (marketsSet.size === 0) {
        for (const d of dataset.deliveries) {
          if (allAdIds.has(d.adId)) {
            const sc = scopeMap.get(d.scopeId);
            if (sc) marketsSet.add(sc.region ?? sc.country);
          }
        }
      }

      const preview =
        cAds.find((cr) => cr.adSource === 'campaign' && cr.mediaType === 'image')?.mediaPaths[0] ?? null;
      const sampleReq = cReqs[0];
      const dates = cReqs.map((r) => r.asOf).sort();

      return {
        ...c,
        markets: Array.from(marketsSet).slice(0, 4),
        campaignAdsCount: cAds.filter((a) => a.adSource === 'campaign').length,
        peerAdsCount: cAds.filter((a) => a.adSource === 'peer').length,
        requestCount: cReqs.length,
        needsReviewCount,
        primaryObjective: sampleReq?.objective ?? 'cost_per_outcome',
        primarySuccessEvent: sampleReq?.successEvent ?? '',
        secondaryConstraint: sampleReq
          ? `${sampleReq.secondaryMetric} ${sampleReq.secondaryOperator} ${sampleReq.secondaryLimitPct}%`
          : '',
        reportingPeriod: dates.length > 0 ? `${dates[0]} — ${dates[dates.length - 1]}` : '2026',
        previewImage: preview ? `/api/v1/${preview}` : null,
        actualSpendUsd: Math.round(actualSpendUsd * 100) / 100,
        impressions,
        clicks,
        confirmedOutcomes,
        costPerOutcomeUsd,
        conversionRatePct,
        roas,
        netValueUsd,
        requestedBudgetUsd: Math.round(requestedBudgetUsd * 100) / 100,
        recommendedAllocatedUsd: Math.round(recommendedAllocatedUsd * 100) / 100,
        unallocatedBudgetUsd: Math.round(unallocatedBudgetUsd * 100) / 100,
        performanceStatus,
        status: performanceStatus.toLowerCase().replace(/\s+/g, '_'),
      };
    });
  }

  function runRealEvaluation(scopeParam: string) {
    if (!dataset) return null;
    const targetReqs =
      scopeParam === 'sample'
        ? dataset.sampleRequests
        : scopeParam === 'all'
          ? [...dataset.sampleRequests, ...dataset.scoredRequests]
          : dataset.scoredRequests;
    const persistedMap = getLatestPersistedMap();
    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const cfg = loadDefaultConfig();

    let passedCases = 0;
    let failedCases = 0;
    let constraintViolations = 0;
    let budgetReconciliationErrors = 0;
    let casesWithEvidence = 0;
    let unsupportedRecommendations = 0;
    let abstentionOpportunities = 0;
    let abstentionsAppropriate = 0;

    const evaluatedCases = targetReqs.map((req) => {
      const dec = resolveDecisionForRequest(req, persistedMap);
      const val = validateAllocations(req, dec.allocations, dataset);
      const failures: string[] = [];

      const totalAlloc = dec.allocations.reduce((s, a) => s + a.allocationUsd, 0);
      const reconciled = Math.abs(totalAlloc + dec.unallocatedBudgetUsd - req.budgetUsd) <= 0.02;
      if (!reconciled) {
        budgetReconciliationErrors++;
        failures.push(
          `Budget reconciliation mismatch: allocated ($${totalAlloc.toFixed(2)}) + unallocated ($${dec.unallocatedBudgetUsd.toFixed(2)}) != budget ($${req.budgetUsd.toFixed(2)})`,
        );
      }

      if (!val.valid) {
        constraintViolations++;
        const failedDetail = val.checks.filter((c) => c.passed === false).map((c) => c.detail);
        failures.push(...(failedDetail.length > 0 ? failedDetail : ['Hard constraint violation detected']));
      }

      const hasEvidence = dec.evidenceRefs.length > 0;
      if (hasEvidence) casesWithEvidence++;
      else failures.push('No settled evidence references recorded');

      const hasUnsupportedAlloc =
        totalAlloc > 0 &&
        (dec.category === 'insufficient_evidence' ||
          (!hasEvidence && dec.allocations.length > 0));
      if (hasUnsupportedAlloc) {
        unsupportedRecommendations++;
        failures.push('Allocated spend despite insufficient settled evidence');
      }

      const isAbstentionNeeded =
        dec.category === 'insufficient_evidence' || dec.category === 'keep_budget_unallocated';
      if (isAbstentionNeeded) {
        abstentionOpportunities++;
        if (totalAlloc === 0) abstentionsAppropriate++;
        else failures.push('Failed to abstain with $0 allocation when evidence/limits required holding');
      }

      const passed = failures.length === 0;
      if (passed) passedCases++;
      else failedCases++;

      const camp = campById.get(req.campaignId);
      return {
        caseId: req.caseId,
        campaignId: req.campaignId,
        brand: camp?.brand ?? req.clientId,
        campaignTitle: camp?.title ?? req.campaignId,
        category: dec.category,
        status: dec.status,
        asOf: req.asOf,
        budgetUsd: req.budgetUsd,
        allocatedUsd: Math.round(totalAlloc * 100) / 100,
        unallocatedUsd: dec.unallocatedBudgetUsd,
        evidenceCount: dec.evidenceRefs.length,
        passed,
        failures,
      };
    });

    // Read real token/cost telemetry from evaluation/usage_report.md if present
    let usageStats: {
      provider: string;
      modelName: string;
      requestsProcessed: number;
      totalTokens: number;
      estimatedCostUsd: number;
    } = {
      provider: 'local_deterministic_planner',
      modelName: cfg.modelVersion,
      requestsProcessed: targetReqs.length,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
    const usageReportPath = path.resolve(dataset.datasetDir, '../code/evaluation/usage_report.md');
    if (fs.existsSync(usageReportPath)) {
      const md = fs.readFileSync(usageReportPath, 'utf-8');
      const tokMatch = md.match(/\*\*Total tokens:\*\*\s*(\d+)/);
      const costMatch = md.match(/\*\*Estimated total cost:\*\*\s*\$([\d.]+)/);
      const reqMatch = md.match(/\*\*Requests processed:\*\*\s*(\d+)/);
      const provMatch = md.match(/\|\s*([^|\s]+)\s*\|\s*([^|]+?)\s*\|\s*\d+\s*\|/);
      if (tokMatch) usageStats.totalTokens = Number(tokMatch[1]);
      if (costMatch) usageStats.estimatedCostUsd = Number(costMatch[1]);
      if (reqMatch) usageStats.requestsProcessed = Number(reqMatch[1]);
      if (provMatch) {
        usageStats.provider = provMatch[1].trim();
        usageStats.modelName = provMatch[2].trim();
      }
    }

    const dates = targetReqs.map((r) => r.asOf).sort();
    const deadlines = targetReqs.map((r) => r.decisionDeadline).sort();
    const total = targetReqs.length;
    lastEvaluatedAt = new Date().toISOString();

    return {
      totalCasesEvaluated: total,
      passedCases,
      failedCases,
      passRatePct: total > 0 ? Math.round((passedCases / total) * 10000) / 100 : 0,
      constraintViolationRatePct:
        total > 0 ? Math.round((constraintViolations / total) * 10000) / 100 : 0,
      budgetReconciliationErrors,
      evidenceCoveragePct:
        total > 0 ? Math.round((casesWithEvidence / total) * 10000) / 100 : 0,
      unsupportedRecommendationRatePct:
        total > 0 ? Math.round((unsupportedRecommendations / total) * 10000) / 100 : 0,
      abstentionQualityPct:
        abstentionOpportunities > 0
          ? Math.round((abstentionsAppropriate / abstentionOpportunities) * 10000) / 100
          : null,
      evaluationPeriod:
        dates.length > 0 ? `${dates[0]} — ${deadlines[deadlines.length - 1]}` : 'N/A',
      datasetVersion: path.basename(path.dirname(dataset.datasetDir)),
      modelVersion: `${cfg.modelVersion} (${cfg.optimizerVersion})`,
      lastEvaluatedAt,
      usageStats,
      cases: evaluatedCases,
    };
  }

  function buildOfficialOutputCsvAndValidate(scopeParam: string) {
    if (!dataset) return null;
    const requests =
      scopeParam === 'sample' ? dataset.sampleRequests : dataset.scoredRequests;
    const persistedMap = getLatestPersistedMap();

    // Load original scored CSV rows so existing challenge decision_metrics/creative_recs/comparisons stay 100% aligned
    const csvRowsByCase = new Map<string, Record<string, string>>();
    for (const candidatePath of [
      path.resolve(dataset.datasetDir, '../output.csv'),
      path.join(dataset.datasetDir, 'output.csv'),
      path.join(dataset.datasetDir, 'sample_output.csv'),
    ]) {
      if (!fs.existsSync(candidatePath)) continue;
      const parsed = parseCsv(fs.readFileSync(candidatePath, 'utf-8'));
      for (const r of parsed.rows) {
        const cid = (r.case_id ?? '').trim();
        if (cid && !csvRowsByCase.has(cid)) csvRowsByCase.set(cid, r);
      }
    }

    const headers = [
      'case_id',
      'allocations_json',
      'unallocated_budget_usd',
      'decision_metrics_json',
      'creative_recommendations_json',
      'comparisons_json',
      'evidence_refs_json',
      'rationale',
    ];

    const missingCaseIds: string[] = [];
    const duplicateCaseIds: string[] = [];
    const schemaErrors: string[] = [];
    const budgetReconciliationErrors: string[] = [];
    const constraintViolations: string[] = [];
    const seenCases = new Set<string>();

    const rows = requests.map((req) => {
      if (seenCases.has(req.caseId)) duplicateCaseIds.push(req.caseId);
      seenCases.add(req.caseId);

      const dec = resolveDecisionForRequest(req, persistedMap);
      const origCsv = csvRowsByCase.get(req.caseId);
      const val = validateAllocations(req, dec.allocations, dataset);
      const canReuseOrigCsv =
        dec.versionNumber === 1 &&
        Boolean(origCsv?.allocations_json) &&
        (() => {
          try {
            const parsedOrig = JSON.parse(origCsv!.allocations_json) as Array<{
              ad_variant_id?: string;
              scope?: { scope_id?: string };
              allocation_usd?: number;
            }>;
            const mappedOrig: WorkspaceAllocation[] = Array.isArray(parsedOrig)
              ? parsedOrig.map((a) => ({
                  adId: String(a.ad_variant_id ?? ''),
                  scopeId: String(a.scope?.scope_id ?? ''),
                  allocationUsd: Number(a.allocation_usd ?? 0),
                }))
              : [];
            return validateAllocations(req, mappedOrig, dataset).valid;
          } catch {
            return false;
          }
        })();

      const allocsFormatted = dec.allocations.map((a) => ({
        ad_variant_id: a.adId,
        scope: { scope_id: a.scopeId },
        allocation_usd: a.allocationUsd,
      }));
      const allocsJson = canReuseOrigCsv
        ? origCsv!.allocations_json
        : JSON.stringify(allocsFormatted);
      const decMetricsJson =
        (canReuseOrigCsv ? origCsv?.decision_metrics_json : null) ||
        JSON.stringify(dec.decisionMetrics ?? []);
      const creativeJson =
        (canReuseOrigCsv ? origCsv?.creative_recommendations_json : null) ||
        JSON.stringify(dec.creativeRecommendations ?? []);
      const compsJson =
        (canReuseOrigCsv ? origCsv?.comparisons_json : null) ||
        JSON.stringify(dec.comparisons ?? []);
      const evJson =
        (canReuseOrigCsv ? origCsv?.evidence_refs_json : null) ||
        JSON.stringify(dec.evidenceRefs.map((e) => ({ source_id: e.sourceId, detail: e.detail })));

      for (const [col, rawVal] of [
        ['allocations_json', allocsJson],
        ['decision_metrics_json', decMetricsJson],
        ['creative_recommendations_json', creativeJson],
        ['comparisons_json', compsJson],
        ['evidence_refs_json', evJson],
      ]) {
        try {
          const parsed = JSON.parse(rawVal);
          if (!Array.isArray(parsed)) schemaErrors.push(`${req.caseId}: ${col} is not a JSON array`);
        } catch {
          schemaErrors.push(`${req.caseId}: ${col} invalid JSON`);
        }
      }

      const sumAlloc = dec.allocations.reduce((s, a) => s + a.allocationUsd, 0);
      if (Math.abs(sumAlloc + dec.unallocatedBudgetUsd - req.budgetUsd) > 0.02) {
        budgetReconciliationErrors.push(
          `${req.caseId}: allocated ${sumAlloc} + unallocated ${dec.unallocatedBudgetUsd} != ${req.budgetUsd}`,
        );
      }

      if (!val.valid) {
        constraintViolations.push(`${req.caseId}: constraint check failed`);
      }

      return {
        case_id: req.caseId,
        allocations_json: allocsJson,
        unallocated_budget_usd: canReuseOrigCsv
          ? origCsv!.unallocated_budget_usd
          : String(dec.unallocatedBudgetUsd),
        decision_metrics_json: decMetricsJson,
        creative_recommendations_json: creativeJson,
        comparisons_json: compsJson,
        evidence_refs_json: evJson,
        rationale: dec.rationale,
      };
    });

    for (const req of requests) {
      if (!seenCases.has(req.caseId)) missingCaseIds.push(req.caseId);
    }

    const csvContent = serializeCsv(headers, rows);
    const valid =
      missingCaseIds.length === 0 &&
      duplicateCaseIds.length === 0 &&
      schemaErrors.length === 0 &&
      budgetReconciliationErrors.length === 0 &&
      constraintViolations.length === 0;

    return {
      validation: {
        valid,
        scope: scopeParam,
        rowCount: rows.length,
        expectedRowCount: requests.length,
        schemaColumns: headers,
        missingCaseIds,
        duplicateCaseIds,
        schemaErrors,
        budgetReconciliationErrors,
        constraintViolations,
      },
      csvContent,
      previewRows: rows.slice(0, 6),
    };
  }

  router.get('/health', async (_req: Request, res: Response) => {
    const cfg = loadDefaultConfig();
    const persistedCountRow = db
      .prepare('SELECT COUNT(*) as cnt FROM ws_decisions')
      .get() as { cnt: number };
    const supabase = await supabaseBridge.ping();
    res.json({
      status: dataset ? 'ok' : 'degraded',
      service: 'MarketMind Workspace API',
      engineVersion: cfg.engineVersion,
      modelVersion: cfg.modelVersion,
      datasetMounted: Boolean(dataset),
      totalCampaigns: dataset?.campaigns.length ?? 0,
      totalRequests: dataset ? dataset.sampleRequests.length + dataset.scoredRequests.length : 0,
      persistedDecisionsCount: persistedCountRow.cnt,
      sqliteReady: true,
      supabase,
      serverTime: new Date().toISOString(),
    });
  });

  // Safe static serving for creative images & videos (Express 4 & 5 compatible)
  if (dataset) {
    const mediaRoot = path.join(dataset.datasetDir, 'media');
    router.use('/media', (req: Request, res: Response, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      try {
        const cleanRel = decodeURIComponent(req.path)
          .replace(/^\/+/, '')
          .replace(/^media\//, '');
        if (!cleanRel) {
          res.status(404).json({ error: 'Creative asset not found' });
          return;
        }
        const safePath = resolveSafeWorkspacePath(mediaRoot, cleanRel);
        if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
          res.status(404).json({ error: 'Creative asset not found' });
          return;
        }
        res.sendFile(safePath);
      } catch {
        res.status(400).json({ error: 'Invalid media asset path' });
      }
    });
  }

  router.get('/overview', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Campaign dataset directory not mounted' });
      return;
    }
    const clientCampaignFilter =
      typeof req.query.campaignId === 'string' && req.query.campaignId !== 'all'
        ? req.query.campaignId
        : null;
    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const persistedMap = getLatestPersistedMap();
    const allReqs = [...dataset.sampleRequests, ...dataset.scoredRequests].filter(
      (r) => !clientCampaignFilter || r.campaignId === clientCampaignFilter,
    );

    const matchingCampaigns = clientCampaignFilter
      ? dataset.campaigns.filter((c) => c.campaignId === clientCampaignFilter)
      : dataset.campaigns;

    const totalCampaignBudgetUsd = matchingCampaigns.reduce(
      (sum, c) => sum + (c.totalBudgetUsd ?? 0),
      0,
    );
    let activeBudgetUsd = 0;
    let allocatedUsd = 0;
    let unallocatedUsd = 0;
    let pendingCount = 0;
    let approvedCount = 0;
    let rejectedCount = 0;
    const warnings: Array<Record<string, unknown>> = [];
    const pendingItems: Array<Record<string, unknown>> = [];

    for (const mReq of allReqs) {
      const d = resolveDecisionForRequest(mReq, persistedMap);
      const budget = mReq.budgetUsd;
      activeBudgetUsd += budget;
      allocatedUsd += Math.max(0, budget - d.unallocatedBudgetUsd);
      unallocatedUsd += d.unallocatedBudgetUsd;
      if (d.status === 'pending_review' || d.status === 'generated') pendingCount++;
      if (['approved', 'implemented', 'outcome_recorded', 'evaluated'].includes(d.status)) approvedCount++;
      if (d.status === 'rejected') rejectedCount++;

      const camp = campById.get(d.campaignId);
      const failedChecks = d.checks.filter((c) => c.passed === false);
      const pendingChecks = d.checks.filter((c) => c.status === 'pending');

      if (pendingItems.length < 8 && (d.status === 'pending_review' || d.status === 'generated')) {
        pendingItems.push({
          caseId: d.caseId,
          campaignId: d.campaignId,
          brand: camp?.brand ?? d.campaignId,
          category: d.category,
          status: d.status,
          summary: d.summary,
          budgetUsd: budget,
          allocatedUsd: Math.max(0, budget - d.unallocatedBudgetUsd),
          unallocatedBudgetUsd: d.unallocatedBudgetUsd,
          asOfDate: mReq.asOf,
          decisionDeadline: mReq.decisionDeadline,
          hasWarnings: failedChecks.length > 0 || pendingChecks.length > 0,
        });
      }

      if (
        warnings.length < 8 &&
        (failedChecks.length > 0 || pendingChecks.length > 0 || d.unallocatedBudgetUsd > 0)
      ) {
        warnings.push({
          caseId: d.caseId,
          campaignId: d.campaignId,
          brand: camp?.brand ?? d.campaignId,
          kind:
            failedChecks.length > 0
              ? 'constraint_guardrail'
              : pendingChecks.length > 0
                ? 'pending_evidence'
                : 'unallocated_reserve',
          message:
            failedChecks[0]?.detail ??
            pendingChecks[0]?.detail ??
            `${camp?.brand ?? d.campaignId}: $${d.unallocatedBudgetUsd.toFixed(0)} kept unallocated under ${mReq.secondaryMetric}`,
          unallocatedBudgetUsd: d.unallocatedBudgetUsd,
        });
      }
    }

    const recentAudit = db
      .prepare('SELECT * FROM ws_audit ORDER BY created_at DESC, rowid DESC LIMIT 20')
      .all() as Array<Record<string, unknown>>;
    const filteredAudit = clientCampaignFilter
      ? recentAudit.filter((a) => String(a.campaign_id) === clientCampaignFilter)
      : recentAudit;

    const allCampaignHealth = deriveCampaignMetrics(
      persistedMap,
      clientCampaignFilter ?? 'all',
    );
    const campaignsNeedingAttention = allCampaignHealth.filter(
      (c) => c.performanceStatus === 'Reduce' || c.performanceStatus === 'Insufficient Data' || c.needsReviewCount > 0,
    ).length;

    const campaignHealth = allCampaignHealth.slice(0, 12).map((c) => ({
      campaignId: c.campaignId,
      brand: c.brand,
      title: c.title,
      totalBudgetUsd: c.totalBudgetUsd ?? 0,
      actualSpendUsd: c.actualSpendUsd,
      requestCount: c.requestCount,
      creativeCount: c.campaignAdsCount,
      primaryObjective: c.primaryObjective,
      secondaryRule: c.secondaryConstraint,
      performanceStatus: c.performanceStatus,
      healthStatus:
        c.performanceStatus === 'Reduce' || c.performanceStatus === 'Insufficient Data' || c.needsReviewCount > 0
          ? 'needs_review'
          : 'healthy',
    }));

    const dates = allReqs.map((r) => r.asOf).sort();
    const deadlines = allReqs.map((r) => r.decisionDeadline).sort();

    // Featured showcase data for landing page storytelling (real campaign & A/B case)
    const featuredShowcase = dataset.workedPlans.get('case_01') ?? null;

    res.json({
      reportingPeriod: {
        earliestAsOf: dates[0] ?? 'N/A',
        latestDeadline: deadlines[deadlines.length - 1] ?? 'N/A',
        distinctCutoffDates: new Set(dates).size,
      },
      clients: dataset.campaigns.map((c) => ({
        campaignId: c.campaignId,
        brand: c.brand,
        title: c.title,
      })),
      metrics: {
        totalCampaigns: matchingCampaigns.length,
        totalCampaignBudgetUsd: Math.round(totalCampaignBudgetUsd * 100) / 100,
        activeReviewBudgetUsd: Math.round(activeBudgetUsd * 100) / 100,
        recommendedAllocatedUsd: Math.round(allocatedUsd * 100) / 100,
        unallocatedBudgetUsd: Math.round(unallocatedUsd * 100) / 100,
        campaignsNeedingAttention,
        pendingDecisions: pendingCount,
        approvedDecisions: approvedCount,
        rejectedDecisions: rejectedCount,
        totalRequests: allReqs.length,
        warningCount: warnings.length,
      },
      pendingDecisions: pendingItems,
      warnings,
      campaignHealth,
      recentActivity: filteredAudit.slice(0, 8).map((r) => ({
        auditId: r.audit_id,
        caseId: r.case_id,
        campaignId: r.campaign_id,
        brand: r.brand,
        fromStatus: r.from_status,
        toStatus: r.to_status,
        eventType: r.event_type,
        notes: r.reason_text ?? r.reason_code,
        createdAt: r.created_at,
      })),
      featuredShowcase,
    });
  });

  router.get('/campaigns', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const filterCid = typeof req.query.campaignId === 'string' ? req.query.campaignId : 'all';
    const persistedMap = getLatestPersistedMap();
    const items = deriveCampaignMetrics(persistedMap, filterCid);
    res.json({ campaigns: items });
  });

  router.get('/budget-intelligence', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const clientFilter =
      typeof req.query.campaignId === 'string' && req.query.campaignId !== 'all'
        ? req.query.campaignId
        : 'all';
    const persistedMap = getLatestPersistedMap();
    const targetReqs = [...dataset.sampleRequests, ...dataset.scoredRequests].filter(
      (r) => clientFilter === 'all' || r.campaignId === clientFilter,
    );

    let totalRequestedUsd = 0;
    let recommendedSpendUsd = 0;
    let unallocatedReserveUsd = 0;
    let constrainedOrUnsupportedUsd = 0;
    let capLimitedReserveUsd = 0;

    const byObjectiveMap = new Map<
      string,
      { objective: string; requestCount: number; requestedUsd: number; allocatedUsd: number; unallocatedUsd: number }
    >();
    const byAsOfMap = new Map<
      string,
      { asOfDate: string; requestedUsd: number; allocatedUsd: number; unallocatedUsd: number; caseCount: number }
    >();

    for (const mReq of targetReqs) {
      const dec = resolveDecisionForRequest(mReq, persistedMap);
      const allocated = Math.max(0, mReq.budgetUsd - dec.unallocatedBudgetUsd);
      totalRequestedUsd += mReq.budgetUsd;
      recommendedSpendUsd += allocated;
      unallocatedReserveUsd += dec.unallocatedBudgetUsd;

      const hasConstraintIssue =
        dec.checks.some((ck) => ck.passed === false || ck.status === 'pending') ||
        dec.category === 'insufficient_evidence' ||
        dec.category === 'keep_budget_unallocated';
      if (hasConstraintIssue) constrainedOrUnsupportedUsd += dec.unallocatedBudgetUsd;
      else capLimitedReserveUsd += dec.unallocatedBudgetUsd;

      const objEntry = byObjectiveMap.get(mReq.objective) ?? {
        objective: mReq.objective,
        requestCount: 0,
        requestedUsd: 0,
        allocatedUsd: 0,
        unallocatedUsd: 0,
      };
      objEntry.requestCount += 1;
      objEntry.requestedUsd += mReq.budgetUsd;
      objEntry.allocatedUsd += allocated;
      objEntry.unallocatedUsd += dec.unallocatedBudgetUsd;
      byObjectiveMap.set(mReq.objective, objEntry);

      const trendEntry = byAsOfMap.get(mReq.asOf) ?? {
        asOfDate: mReq.asOf,
        requestedUsd: 0,
        allocatedUsd: 0,
        unallocatedUsd: 0,
        caseCount: 0,
      };
      trendEntry.requestedUsd += mReq.budgetUsd;
      trendEntry.allocatedUsd += allocated;
      trendEntry.unallocatedUsd += dec.unallocatedBudgetUsd;
      trendEntry.caseCount += 1;
      byAsOfMap.set(mReq.asOf, trendEntry);
    }

    const budgetTrend = Array.from(byAsOfMap.values())
      .sort((a, b) => a.asOfDate.localeCompare(b.asOfDate))
      .map((t) => ({
        ...t,
        requestedUsd: Math.round(t.requestedUsd * 100) / 100,
        allocatedUsd: Math.round(t.allocatedUsd * 100) / 100,
        unallocatedUsd: Math.round(t.unallocatedUsd * 100) / 100,
      }));

    const campaignRanking = deriveCampaignMetrics(persistedMap, clientFilter);

    res.json({
      requestedVsAllocated: {
        totalRequestedUsd: Math.round(totalRequestedUsd * 100) / 100,
        recommendedSpendUsd: Math.round(recommendedSpendUsd * 100) / 100,
        unallocatedReserveUsd: Math.round(unallocatedReserveUsd * 100) / 100,
        constrainedOrUnsupportedUsd: Math.round(constrainedOrUnsupportedUsd * 100) / 100,
        capLimitedReserveUsd: Math.round(capLimitedReserveUsd * 100) / 100,
      },
      byObjective: Array.from(byObjectiveMap.values()).map((o) => ({
        ...o,
        requestedUsd: Math.round(o.requestedUsd * 100) / 100,
        allocatedUsd: Math.round(o.allocatedUsd * 100) / 100,
        unallocatedUsd: Math.round(o.unallocatedUsd * 100) / 100,
      })),
      hasValidTrend: budgetTrend.length >= 2,
      budgetTrend,
      campaignRanking,
    });
  });

  router.get('/evaluation', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';
    const verdictFilter = typeof req.query.verdict === 'string' ? req.query.verdict : 'all';
    const report = runRealEvaluation(scopeParam);
    if (!report) {
      res.status(503).json({ error: 'Evaluation unavailable' });
      return;
    }
    const filteredCases = report.cases.filter((c) => {
      if (verdictFilter === 'passed') return c.passed;
      if (verdictFilter === 'failed') return !c.passed;
      return true;
    });
    res.json({
      ...report,
      cases: filteredCases,
    });
  });

  router.post('/evaluation/run', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { scope?: string };
    const scopeParam = body.scope ?? 'scored';
    const report = runRealEvaluation(scopeParam);
    res.json(report);
  });

  router.get('/export/validate', (req: Request, res: Response) => {
    const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';
    const built = buildOfficialOutputCsvAndValidate(scopeParam);
    if (!built) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    res.json({
      validation: built.validation,
      previewRows: built.previewRows,
    });
  });

  router.get('/export/download', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'results_csv';
    const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';

    if (kind === 'results_csv') {
      const built = buildOfficialOutputCsvAndValidate(scopeParam);
      if (!built) {
        res.status(503).json({ error: 'Export unavailable' });
        return;
      }
      if (!built.validation.valid) {
        res.status(422).json({
          error: 'Export validation failed. Resolve flagged cases before exporting.',
          validation: built.validation,
        });
        return;
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="marketmind_${scopeParam}_output.csv"`);
      res.send(built.csvContent);
      return;
    }

    if (kind === 'evaluation_report') {
      const report = runRealEvaluation(scopeParam);
      if (!report) {
        res.status(503).json({ error: 'Evaluation unavailable' });
        return;
      }
      const mdLines = [
        `# MarketMind Independent Evaluation Report (${scopeParam})`,
        ``,
        `- **Evaluation Period:** ${report.evaluationPeriod}`,
        `- **Dataset Version:** ${report.datasetVersion}`,
        `- **Model Version:** ${report.modelVersion}`,
        `- **Evaluated At:** ${report.lastEvaluatedAt}`,
        `- **Total Cases Evaluated:** ${report.totalCasesEvaluated}`,
        `- **Passed:** ${report.passedCases} (${report.passRatePct}%)`,
        `- **Failed:** ${report.failedCases}`,
        `- **Constraint Violation Rate:** ${report.constraintViolationRatePct}%`,
        `- **Budget Reconciliation Errors:** ${report.budgetReconciliationErrors}`,
        `- **Evidence Coverage:** ${report.evidenceCoveragePct}%`,
        `- **Unsupported Recommendation Rate:** ${report.unsupportedRecommendationRatePct}%`,
        `- **Abstention Quality:** ${report.abstentionQualityPct ?? 'N/A'}%`,
        ``,
        `## Per-Case Summary (First 100 Rows)`,
        ``,
        `| Case ID | Client | Status | Allocated | Unallocated | Verdict |`,
        `| --- | --- | --- | ---: | ---: | --- |`,
        ...report.cases
          .slice(0, 100)
          .map(
            (c) =>
              `| ${c.caseId} | ${c.brand} | ${c.status} | $${c.allocatedUsd} | $${c.unallocatedUsd} | ${c.passed ? 'PASS' : 'FAIL'} |`,
          ),
      ];
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="marketmind_evaluation_report.md"`);
      res.send(mdLines.join('\n') + '\n');
      return;
    }

    if (kind === 'decision_audit') {
      const auditRows = db
        .prepare('SELECT * FROM ws_audit ORDER BY created_at DESC, rowid DESC')
        .all();
      const outcomeRows = db.prepare('SELECT * FROM ws_outcomes').all();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="marketmind_decision_audit.json"`);
      res.send(
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            auditEntriesCount: auditRows.length,
            measuredOutcomesCount: outcomeRows.length,
            auditEntries: auditRows,
            measuredOutcomes: outcomeRows,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (kind === 'usage_report') {
      const usagePath = path.resolve(dataset.datasetDir, '../code/evaluation/usage_report.md');
      const content = fs.existsSync(usagePath)
        ? fs.readFileSync(usagePath, 'utf-8')
        : `# MarketMind Model Usage Report\n\nNo LLM token usage log file recorded; deterministic planning ran with 0 remote tokens.\n`;
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="marketmind_usage_report.md"`);
      res.send(content);
      return;
    }

    res.status(400).json({ error: `Unsupported export kind: ${kind}` });
  });

  router.get('/campaigns/:id', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const campaign = dataset.campaigns.find((c) => c.campaignId === req.params.id);
    if (!campaign) {
      res.status(404).json({ error: 'Campaign not found' });
      return;
    }
    const creatives = dataset.creatives
      .filter((c) => c.campaignId === campaign.campaignId)
      .map((c) => ({
        ...c,
        mediaUrls: c.mediaPaths.map((p) => `/api/v1/${p}`),
      }));
    const adIds = new Set(creatives.map((c) => c.adId));
    const deliveries = dataset.deliveries.filter((d) => adIds.has(d.adId));
    const delIds = new Set(deliveries.map((d) => d.deliveryId));
    const scopeMap = new Map(dataset.scopes.map((s) => [s.scopeId, s]));
    const outcomes = dataset.outcomes.filter((o) => delIds.has(o.deliveryId));
    const secondaries = dataset.secondaries.filter((s) => delIds.has(s.deliveryId));
    const abTests = dataset.abTests.filter((t) => delIds.has(t.deliveryId));
    const videoSegments = dataset.videoSegments.filter((v) => delIds.has(v.deliveryId));
    const adLimits = dataset.adLimits.filter((l) => adIds.has(l.adId));

    const requests = [
      ...dataset.sampleRequests.map((r) => ({ ...r, split: 'sample' as const })),
      ...dataset.scoredRequests.map((r) => ({ ...r, split: 'scored' as const })),
    ]
      .filter((r) => r.campaignId === campaign.campaignId)
      .map((r) => {
        const row = db
          .prepare('SELECT status, category, summary, unallocated_budget_usd FROM ws_decisions WHERE case_id = ? ORDER BY version_number DESC LIMIT 1')
          .get(r.caseId) as Record<string, unknown> | undefined;
        return {
          ...r,
          decisionStatus: row ? String(row.status) : 'pending_review',
          category: row ? String(row.category) : null,
          summary: row ? String(row.summary) : null,
          unallocatedBudgetUsd: row ? Number(row.unallocated_budget_usd) : null,
        };
      });

    const marketPerformance = deliveries.map((d) => {
      const s = scopeMap.get(d.scopeId);
      const dOuts = outcomes.filter((o) => o.deliveryId === d.deliveryId && o.stage === 'outcome');
      const dSec = secondaries.find((sec) => sec.deliveryId === d.deliveryId);
      const mainOut = dOuts[0];
      const secPct =
        dSec && dSec.numerator !== null && dSec.denominator !== null && dSec.denominator > 0
          ? Math.round((dSec.numerator / dSec.denominator) * 10000) / 100
          : null;
      return {
        ...d,
        country: s?.country ?? '',
        region: s?.region ?? null,
        platform: s?.platform ?? '',
        channel: s?.channel ?? '',
        audience: s?.audience ?? '',
        eligible: s?.eligible ?? null,
        maxSpendUsd: s?.maxSpendUsd ?? null,
        outcomeEvent: mainOut?.event ?? null,
        outcomeCount: mainOut?.count ?? null,
        costPerOutcomeUsd:
          mainOut?.count && mainOut.count > 0 ? Math.round((d.spendUsd / mainOut.count) * 100) / 100 : null,
        secondaryMetric: dSec?.metric ?? null,
        secondaryRatePct: secPct,
        secondaryStatus: dSec?.settlesOn ? 'pending' : secPct !== null ? 'confirmed' : 'unavailable',
      };
    });

    res.json({
      campaign,
      creatives,
      marketPerformance,
      abTests,
      videoSegments,
      adLimits,
      requests,
    });
  });

  router.get('/decisions', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const categoryFilter = typeof req.query.category === 'string' ? req.query.category : 'all';
    const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId : 'all';
    const splitFilter = typeof req.query.split === 'string' ? req.query.split : 'all';
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const limit = Math.min(Number(req.query.limit ?? 120), 550);

    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const latestRows = db
      .prepare(
        `SELECT d.* FROM ws_decisions d
         JOIN (SELECT case_id, MAX(version_number) AS max_ver FROM ws_decisions GROUP BY case_id) m
         ON d.case_id = m.case_id AND d.version_number = m.max_ver`,
      )
      .all() as Array<Record<string, unknown>>;
    const decByCase = new Map(latestRows.map((r) => [String(r.case_id), rowToDecision(r)]));

    const combined = [
      ...dataset.sampleRequests.map((r) => ({ req: r, split: 'sample' })),
      ...dataset.scoredRequests.map((r) => ({ req: r, split: 'scored' })),
    ];

    const items: Array<Record<string, unknown>> = [];
    for (const { req: r, split } of combined) {
      if (campaignFilter !== 'all' && r.campaignId !== campaignFilter) continue;
      if (splitFilter !== 'all' && split !== splitFilter) continue;

      const dec = decByCase.get(r.caseId);
      const status = dec?.status ?? 'pending_review';
      const category = dec?.category ?? (dataset.workedPlans.has(r.caseId) ? 'reallocate_budget' : 'monitor_performance');
      if (statusFilter !== 'all' && status !== statusFilter) continue;
      if (categoryFilter !== 'all' && category !== categoryFilter) continue;

      const camp = campById.get(r.campaignId);
      const summary = dec?.summary ?? r.question.slice(0, 110);
      if (search) {
        const hay = `${r.caseId} ${r.campaignId} ${camp?.brand ?? ''} ${summary} ${r.question}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      const failedChecks = dec?.checks.filter((c) => c.passed === false).length ?? 0;
      const pendingChecks = dec?.checks.filter((c) => c.status === 'pending').length ?? 0;

      items.push({
        caseId: r.caseId,
        campaignId: r.campaignId,
        brand: camp?.brand ?? r.clientId,
        campaignTitle: camp?.title ?? r.campaignId,
        datasetSplit: split,
        question: r.question,
        asOfDate: r.asOf,
        decisionDeadline: r.decisionDeadline,
        budgetUsd: r.budgetUsd,
        objective: r.objective,
        successEvent: r.successEvent,
        secondaryMetric: r.secondaryMetric,
        secondaryOperator: r.secondaryOperator,
        secondaryLimitPct: r.secondaryLimitPct,
        decisionId: dec?.decisionId ?? null,
        versionNumber: dec?.versionNumber ?? 1,
        status,
        category,
        summary,
        unallocatedBudgetUsd: dec?.unallocatedBudgetUsd ?? r.budgetUsd,
        evidenceCount: dec?.evidenceRefs.length ?? 0,
        constraintStatus: failedChecks > 0 ? 'violation' : pendingChecks > 0 ? 'pending' : 'compliant',
      });
      if (items.length >= limit) break;
    }

    res.json({ decisions: items });
  });

  router.get('/decisions/:caseId', (req: Request, res: Response) => {
    const built = getOrBuildLatestDecision(req.params.caseId);
    if (!built || !dataset) {
      res.status(404).json({ error: 'Decision case not found' });
      return;
    }
    const { request, decision } = built;
    const campaign = dataset.campaigns.find((c) => c.campaignId === request.campaignId);
    const scopes = dataset.scopes.filter((s) => s.caseId === request.caseId);
    const scopeIds = new Set(scopes.map((s) => s.scopeId));
    const creatives = dataset.creatives
      .filter((c) => c.campaignId === request.campaignId)
      .map((c) => ({ ...c, mediaUrls: c.mediaPaths.map((p) => `/api/v1/${p}`) }));

    const deliveries = dataset.deliveries.filter(
      (d) => scopeIds.has(d.scopeId) && d.deliveryDate <= request.asOf,
    );
    const comparablePerformance = deliveries.map((d) => {
      const s = scopes.find((sc) => sc.scopeId === d.scopeId);
      const out = dataset.outcomes.find(
        (o) =>
          o.deliveryId === d.deliveryId &&
          o.stage === 'outcome' &&
          o.reportedOn <= request.asOf &&
          o.event === request.successEvent,
      ) ?? dataset.outcomes.find((o) => o.deliveryId === d.deliveryId && o.stage === 'outcome' && o.reportedOn <= request.asOf);
      const sec = dataset.secondaries.find(
        (sr) => sr.deliveryId === d.deliveryId && sr.reportedOn <= request.asOf,
      );
      const adLim = dataset.adLimits.find(
        (l) => l.adId === d.adId && l.scopeId === d.scopeId && l.effectiveOn <= request.asOf,
      );
      const secRate =
        sec && sec.numerator !== null && sec.denominator !== null && sec.denominator > 0 && !sec.settlesOn
          ? Math.round((sec.numerator / sec.denominator) * 10000) / 100
          : null;
      return {
        deliveryId: d.deliveryId,
        adId: d.adId,
        scopeId: d.scopeId,
        country: s?.country ?? '',
        region: s?.region ?? null,
        platform: s?.platform ?? '',
        channel: s?.channel ?? '',
        eligible: s?.eligible ?? null,
        scopeMaxSpendUsd: s?.maxSpendUsd ?? null,
        adMaxSpendUsd: adLim?.maxSpendUsd ?? null,
        deliveryDate: d.deliveryDate,
        impressions: d.impressions,
        clicks: d.clicks,
        spendUsd: d.spendUsd,
        outcomesCount: out?.count ?? null,
        costPerOutcomeUsd: out?.count && out.count > 0 ? Math.round((d.spendUsd / out.count) * 100) / 100 : null,
        secondaryRatePct: secRate,
        secondaryNumerator: sec?.numerator ?? null,
        secondaryDenominator: sec?.denominator ?? null,
        secondaryStatus: sec?.settlesOn ? 'pending' : secRate !== null ? 'confirmed' : 'unavailable',
        secondarySettlesOn: sec?.settlesOn ?? null,
      };
    });

    const delIds = new Set(deliveries.map((d) => d.deliveryId));
    const videoSegments = dataset.videoSegments.filter((v) => delIds.has(v.deliveryId));
    const abTests = dataset.abTests.filter((t) => delIds.has(t.deliveryId));

    const auditTrail = db
      .prepare('SELECT * FROM ws_audit WHERE case_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(request.caseId) as Array<Record<string, unknown>>;
    const versions = db
      .prepare('SELECT * FROM ws_decisions WHERE case_id = ? ORDER BY version_number DESC')
      .all(request.caseId) as Array<Record<string, unknown>>;
    const outcomes = db
      .prepare('SELECT * FROM ws_outcomes WHERE case_id = ? ORDER BY recorded_at DESC')
      .all(request.caseId) as Array<Record<string, unknown>>;

    res.json({
      request: {
        ...request,
        brand: campaign?.brand ?? request.clientId,
        campaignTitle: campaign?.title ?? request.campaignId,
        qualifyingOutcomeDefinition: campaign?.qualifyingOutcomeDefinition ?? '',
      },
      decision,
      scopes,
      creatives,
      comparablePerformance,
      videoSegments,
      abTests,
      versions: versions.map(rowToDecision),
      auditTrail: auditTrail.map((a) => ({
        auditId: a.audit_id,
        decisionId: a.decision_id,
        versionNumber: a.version_number,
        fromStatus: a.from_status,
        toStatus: a.to_status,
        actor: a.actor,
        eventType: a.event_type,
        reasonCode: a.reason_code,
        reasonText: a.reason_text,
        createdAt: a.created_at,
      })),
      actualOutcomes: outcomes.map((o) => ({
        outcomeId: o.outcome_id,
        decisionId: o.decision_id,
        observedSpendUsd: o.observed_spend_usd,
        qualifyingOutcomes: o.qualifying_outcomes,
        observedPrimaryValue: o.observed_primary_value,
        observedSecondaryPct: o.observed_secondary_pct,
        metSecondaryLimit: o.met_secondary_limit === null ? null : Number(o.met_secondary_limit) === 1,
        windowStart: o.window_start,
        windowEnd: o.window_end,
        notes: o.notes,
        recordedAt: o.recorded_at,
      })),
    });
  });

  router.post('/decisions/:caseId/review', (req: Request, res: Response) => {
    const built = getOrBuildLatestDecision(req.params.caseId);
    if (!built || !dataset) {
      res.status(404).json({ error: 'Decision case not found' });
      return;
    }
    const { request, decision } = built;
    const body = (req.body ?? {}) as {
      action?: LifecycleStatus;
      reasonCode?: string;
      reasonText?: string;
      reviewer?: string;
      allocations?: WorkspaceAllocation[];
    };
    const action = body.action;
    if (!action || !['approved', 'rejected', 'modified'].includes(action)) {
      res.status(400).json({ error: 'action must be approved, rejected, or modified' });
      return;
    }
    if (!VALID_TRANSITIONS[decision.status].includes(action)) {
      res.status(400).json({ error: `Cannot transition decision from ${decision.status} to ${action}` });
      return;
    }
    if (action === 'rejected' && !body.reasonText?.trim() && !body.reasonCode?.trim()) {
      res.status(400).json({ error: 'Please provide a rejection reason before rejecting a recommendation.' });
      return;
    }

    const nextAllocs = body.allocations ?? decision.allocations;
    const validation = validateAllocations(request, nextAllocs, dataset);
    if (body.allocations && !validation.valid) {
      const msg = validation.checks
        .filter((c) => c.passed !== true)
        .map((c) => c.detail)
        .join('; ');
      res.status(400).json({ error: `Hard constraint violation: ${msg}`, checks: validation.checks });
      return;
    }

    const brand = dataset.campaigns.find((c) => c.campaignId === request.campaignId)?.brand ?? request.clientId;
    const now = new Date().toISOString();
    const nextRec: DecisionVersionRecord = {
      ...decision,
      decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      versionNumber: decision.versionNumber + 1,
      parentDecisionId: decision.decisionId,
      status: action,
      allocations: nextAllocs,
      unallocatedBudgetUsd: body.allocations ? validation.unallocatedBudgetUsd : decision.unallocatedBudgetUsd,
      checks: body.allocations ? validation.checks : decision.checks,
      createdAt: now,
    };

    const eventType =
      action === 'approved'
        ? 'decision_approved'
        : action === 'rejected'
          ? 'decision_rejected'
          : 'decision_modified';

    persistDecisionAndAudit(nextRec, brand, {
      fromStatus: decision.status,
      toStatus: action,
      actor: body.reviewer?.trim() || 'Marketing Lead',
      eventType,
      reasonCode: body.reasonCode?.trim() || null,
      reasonText: body.reasonText?.trim() || null,
      createdAt: now,
    });

    res.json({ ok: true, decision: nextRec });
  });

  router.post('/decisions/:caseId/implement', (req: Request, res: Response) => {
    const built = getOrBuildLatestDecision(req.params.caseId);
    if (!built || !dataset) {
      res.status(404).json({ error: 'Decision case not found' });
      return;
    }
    const { request, decision } = built;
    if (!VALID_TRANSITIONS[decision.status].includes('implemented')) {
      res.status(400).json({ error: `Approve or finalize allocations before marking implemented (current: ${decision.status}).` });
      return;
    }
    const brand = dataset.campaigns.find((c) => c.campaignId === request.campaignId)?.brand ?? request.clientId;
    const now = new Date().toISOString();
    const nextRec: DecisionVersionRecord = {
      ...decision,
      decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      versionNumber: decision.versionNumber + 1,
      parentDecisionId: decision.decisionId,
      status: 'implemented',
      createdAt: now,
    };
    persistDecisionAndAudit(nextRec, brand, {
      fromStatus: decision.status,
      toStatus: 'implemented',
      actor: 'Marketing Ops',
      eventType: 'budget_change_confirmed',
      reasonCode: 'budget_confirmed',
      reasonText: `Confirmed $${(request.budgetUsd - nextRec.unallocatedBudgetUsd).toFixed(2)} allocation`,
      createdAt: now,
    });
    res.json({ ok: true, decision: nextRec });
  });

  router.post('/decisions/:caseId/outcome', (req: Request, res: Response) => {
    const built = getOrBuildLatestDecision(req.params.caseId);
    if (!built || !dataset) {
      res.status(404).json({ error: 'Decision case not found' });
      return;
    }
    const { request, decision } = built;
    if (!VALID_TRANSITIONS[decision.status].includes('outcome_recorded')) {
      res.status(400).json({ error: `Confirm budget implementation before recording outcome (current: ${decision.status}).` });
      return;
    }
    const body = (req.body ?? {}) as {
      observedSpendUsd?: number;
      qualifyingOutcomes?: number;
      observedPrimaryValue?: number | null;
      observedSecondaryPct?: number | null;
      windowStart?: string;
      windowEnd?: string;
      notes?: string;
    };
    if (typeof body.observedSpendUsd !== 'number' || typeof body.qualifyingOutcomes !== 'number') {
      res.status(400).json({ error: 'observedSpendUsd and qualifyingOutcomes are required numbers.' });
      return;
    }
    const metLimit =
      typeof body.observedSecondaryPct === 'number'
        ? request.secondaryOperator === '<='
          ? body.observedSecondaryPct <= request.secondaryLimitPct
          : body.observedSecondaryPct >= request.secondaryLimitPct
        : null;

    const now = new Date().toISOString();
    const brand = dataset.campaigns.find((c) => c.campaignId === request.campaignId)?.brand ?? request.clientId;
    const nextRec: DecisionVersionRecord = {
      ...decision,
      decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      versionNumber: decision.versionNumber + 1,
      parentDecisionId: decision.decisionId,
      status: 'outcome_recorded',
      createdAt: now,
    };
    persistDecisionAndAudit(nextRec, brand, {
      fromStatus: decision.status,
      toStatus: 'outcome_recorded',
      actor: 'Marketing Ops',
      eventType: 'outcome_recorded',
      reasonCode: 'actual_outcome',
      reasonText: body.notes?.trim() || `${body.qualifyingOutcomes} qualifying outcomes observed on $${body.observedSpendUsd}`,
      createdAt: now,
    });

    const outcomeId = `out_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    db.prepare(
      `INSERT INTO ws_outcomes (
        outcome_id, decision_id, case_id, observed_spend_usd, qualifying_outcomes,
        observed_primary_value, observed_secondary_pct, met_secondary_limit,
        window_start, window_end, notes, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      outcomeId,
      nextRec.decisionId,
      request.caseId,
      body.observedSpendUsd,
      body.qualifyingOutcomes,
      body.observedPrimaryValue ?? null,
      body.observedSecondaryPct ?? null,
      metLimit === null ? null : metLimit ? 1 : 0,
      body.windowStart ?? request.asOf,
      body.windowEnd ?? request.decisionDeadline,
      body.notes ?? null,
      now,
    );

    // Sync outcome to Supabase Postgres
    void supabaseBridge.syncOutcome({
      outcomeId,
      decisionId: nextRec.decisionId,
      caseId: request.caseId,
      observedSpendUsd: body.observedSpendUsd,
      qualifyingOutcomes: body.qualifyingOutcomes,
      observedPrimaryValue: body.observedPrimaryValue ?? null,
      observedSecondaryPct: body.observedSecondaryPct ?? null,
      metSecondaryLimit: metLimit,
      windowStart: body.windowStart ?? request.asOf,
      windowEnd: body.windowEnd ?? request.decisionDeadline,
      notes: body.notes ?? null,
      recordedAt: now,
    });

    // Sync with DecisionMemoryStore
    if (memoryStore.get(request.caseId)) {
      memoryStore.recordPostDecisionOutcome(request.caseId, {
        recordedAt: now,
        settledAt: body.windowEnd ?? request.decisionDeadline,
        accepted: true,
        implementedBudgetUsd: body.observedSpendUsd,
        observedOutcomes: body.qualifyingOutcomes,
        observedSecondaryRatePct: body.observedSecondaryPct ?? null,
        randomizedHoldoutVerified: false,
        notes: body.notes,
      });
    }

    res.json({ ok: true, decision: nextRec, outcomeId });
  });

  router.get('/budget-planner', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const latestRows = db
      .prepare(
        `SELECT d.* FROM ws_decisions d
         JOIN (SELECT case_id, MAX(version_number) AS max_ver FROM ws_decisions GROUP BY case_id) m
         ON d.case_id = m.case_id AND d.version_number = m.max_ver
         ORDER BY d.case_id ASC LIMIT 60`,
      )
      .all() as Array<Record<string, unknown>>;
    const cases = latestRows.map((row) => {
      const dec = rowToDecision(row);
      const mReq =
        dataset.sampleRequests.find((r) => r.caseId === dec.caseId) ??
        dataset.scoredRequests.find((r) => r.caseId === dec.caseId);
      const camp = campById.get(dec.campaignId);
      return {
        caseId: dec.caseId,
        campaignId: dec.campaignId,
        brand: camp?.brand ?? dec.campaignId,
        budgetUsd: mReq?.budgetUsd ?? 0,
        objective: mReq?.objective ?? 'cost_per_outcome',
        secondaryMetric: mReq?.secondaryMetric ?? '',
        secondaryOperator: mReq?.secondaryOperator ?? '<=',
        secondaryLimitPct: mReq?.secondaryLimitPct ?? 0,
        asOfDate: mReq?.asOf ?? '',
        status: dec.status,
        recommendedAllocations: dec.allocations,
        unallocatedBudgetUsd: dec.unallocatedBudgetUsd,
      };
    });

    const activeCaseId =
      typeof req.query.caseId === 'string' && req.query.caseId.trim()
        ? req.query.caseId.trim()
        : cases[0]?.caseId ?? 'case_01';

    const built = getOrBuildLatestDecision(activeCaseId);
    const scenarios = db
      .prepare('SELECT * FROM ws_scenarios WHERE case_id = ? ORDER BY created_at DESC')
      .all(activeCaseId) as Array<Record<string, unknown>>;

    res.json({
      activeCaseId,
      cases,
      activeDetail: built
        ? {
            request: built.request,
            decision: built.decision,
            scopes: dataset.scopes.filter((s) => s.caseId === activeCaseId),
            creatives: dataset.creatives.filter((c) => c.campaignId === built.request.campaignId && c.adSource === 'campaign'),
            adLimits: dataset.adLimits.filter((l) =>
              dataset.scopes.some((s) => s.caseId === activeCaseId && s.scopeId === l.scopeId),
            ),
          }
        : null,
      scenarios: scenarios.map((s) => ({
        scenarioId: s.scenario_id,
        caseId: s.case_id,
        name: s.name,
        scenarioKind: s.scenario_kind,
        allocations: JSON.parse(String(s.allocations_json)),
        unallocatedBudgetUsd: s.unallocated_budget_usd,
        notes: s.notes,
        createdAt: s.created_at,
      })),
    });
  });

  router.post('/budget-planner/validate', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const body = (req.body ?? {}) as {
      caseId?: string;
      allocations?: WorkspaceAllocation[];
      saveScenarioName?: string;
      notes?: string;
    };
    const caseId = body.caseId ?? '';
    const mReq =
      dataset.sampleRequests.find((r) => r.caseId === caseId) ??
      dataset.scoredRequests.find((r) => r.caseId === caseId);
    if (!mReq) {
      res.status(404).json({ error: 'Case not found' });
      return;
    }
    const report = validateAllocations(mReq, body.allocations ?? [], dataset);
    const simCfg = loadDefaultConfig();
    const engineDecision =
      engineCache.get(mReq.caseId) ??
      (() => {
        const dec = runDecisionEngine(mReq, dataset.evidenceStore);
        engineCache.set(mReq.caseId, dec);
        return dec;
      })();

    const evalMap = new Map<string, (typeof engineDecision.optionEvaluations)[number]>();
    for (const ev of engineDecision.optionEvaluations) {
      const m = ev.market.match(/\((scope_\d+)\)/);
      const scopeKey = m ? m[1] : ev.optionId.split('__')[1] ?? ev.market;
      evalMap.set(`${ev.adId}__${scopeKey}`, ev);
    }

    const simulatePlan = (allocList: WorkspaceAllocation[]) => {
      let expectedOutcomes = 0;
      let outcomeLow = 0;
      let outcomeHigh = 0;
      let estimatedNetValueUsd = 0;
      let hasNetValue = false;

      for (const a of allocList) {
        if (a.allocationUsd <= 0) continue;
        const opt = evalMap.get(`${a.adId}__${a.scopeId}`);
        if (!opt) continue;
        const evRes = evaluateOptionAtSpend(
          opt,
          a.allocationUsd,
          mReq,
          'risk_adjusted',
          simCfg.optimization.riskAversionLambda,
        );
        const lowRes = evaluateOptionAtSpend(
          opt,
          a.allocationUsd,
          mReq,
          'robust_worst_case',
          simCfg.optimization.riskAversionLambda,
        );
        const postMean = opt.outcomeRatePosterior.mean;
        const postSd = opt.outcomeRatePosterior.sd;
        const relSd =
          postMean !== null && postMean > 0 && postSd !== null ? postSd / postMean : 0.25;
        expectedOutcomes += evRes.expectedOutcomes;
        outcomeLow += lowRes.riskAdjustedOutcomes;
        outcomeHigh += evRes.expectedOutcomes * (1 + Math.min(1.5, 1.96 * relSd));
        if (evRes.netValueUsd !== null) {
          hasNetValue = true;
          estimatedNetValueUsd += evRes.netValueUsd;
        }
      }

      return {
        expectedOutcomes: Math.round(expectedOutcomes * 100) / 100,
        outcomeLow: Math.round(outcomeLow * 100) / 100,
        outcomeHigh: Math.round(outcomeHigh * 100) / 100,
        estimatedNetValueUsd: hasNetValue ? Math.round(estimatedNetValueUsd * 100) / 100 : null,
      };
    };

    const baselineRecommendedAllocs: WorkspaceAllocation[] = engineDecision.allocations.map((a) => {
      const m = a.market.match(/\((scope_\d+)\)/);
      const scopeId = m ? m[1] : a.optionId.split('__')[1] ?? '';
      return { adId: a.adId, scopeId, allocationUsd: a.allocatedUsd };
    });
    const customSim = simulatePlan(body.allocations ?? []);
    const baseSim = simulatePlan(baselineRecommendedAllocs);

    if (report.valid && body.saveScenarioName?.trim()) {
      const sid = `scn_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const scnNow = new Date().toISOString();
      db.prepare(
        `INSERT INTO ws_scenarios (scenario_id, case_id, name, scenario_kind, allocations_json, unallocated_budget_usd, notes, created_at)
         VALUES (?, ?, ?, 'hypothetical', ?, ?, ?, ?)`,
      ).run(
        sid,
        caseId,
        body.saveScenarioName.trim(),
        JSON.stringify(body.allocations ?? []),
        report.unallocatedBudgetUsd,
        body.notes ?? null,
        scnNow,
      );
      void supabaseBridge.syncScenario({
        scenarioId: sid,
        caseId,
        name: body.saveScenarioName.trim(),
        scenarioKind: 'hypothetical',
        allocations: body.allocations ?? [],
        unallocatedBudgetUsd: report.unallocatedBudgetUsd,
        notes: body.notes ?? null,
        createdAt: scnNow,
      });
    }
    res.json({
      ...report,
      simulation: {
        ...customSim,
        deltaOutcomesVsRecommended:
          Math.round((customSim.expectedOutcomes - baseSim.expectedOutcomes) * 100) / 100,
        baselineExpectedOutcomes: baseSim.expectedOutcomes,
        epistemicStatus: 'modeled_estimate' as const,
        disclaimer:
          'Modeled estimate derived from historical delivery rates and Bayesian uncertainty — not a causal guarantee.',
      },
    });
  });

  router.get('/decisions/:caseId/replay', (req: Request, res: Response) => {
    const built = getOrBuildLatestDecision(req.params.caseId);
    if (!built || !dataset) {
      res.status(404).json({ error: 'Decision case not found' });
      return;
    }
    const { request, decision } = built;
    const replayed = runDecisionEngine(request, dataset.evidenceStore);
    const engineAllocatedUsd = Math.round(replayed.totalAllocatedUsd * 100) / 100;
    const storedAllocatedUsd = Math.round(
      decision.allocations.reduce((s, a) => s + a.allocationUsd, 0) * 100,
    ) / 100;

    res.json({
      caseId: request.caseId,
      storedVersion: decision.versionNumber,
      storedSnapshotHash: decision.snapshotHash,
      replayDecisionHash: replayed.reproducibility.decisionHash,
      storedAllocatedUsd,
      storedUnallocatedUsd: decision.unallocatedBudgetUsd,
      replayedAllocatedUsd: engineAllocatedUsd,
      replayedUnallocatedUsd: replayed.unallocatedUsd,
      replayedAuditPassed:
        replayed.independentAudit
          ? replayed.independentAudit.auditVerdict === 'approved'
          : replayed.independentValidation.passed,
      replayedAuditSummary: replayed.independentAudit
        ? `${replayed.independentAudit.auditVerdict} (${replayed.independentAudit.passedCheckCount}/${replayed.independentAudit.totalChecks} checks)`
        : replayed.independentValidation.passed
          ? 'Passed independent validation'
          : 'Failed independent validation',
      exactMatchWithEngineV2:
        Math.abs(storedAllocatedUsd - engineAllocatedUsd) <= 0.02 &&
        Math.abs(decision.unallocatedBudgetUsd - replayed.unallocatedUsd) <= 0.02,
      replayedAt: new Date().toISOString(),
    });
  });

  router.get('/evidence', (req: Request, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId : 'all';
    const sourceFilter = typeof req.query.sourceTable === 'string' ? req.query.sourceTable : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const limit = Math.min(Number(req.query.limit ?? 150), 400);

    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const scopeById = new Map(dataset.scopes.map((s) => [s.scopeId, s]));
    const adById = new Map(dataset.creatives.map((c) => [c.adId, c]));
    const delById = new Map(dataset.deliveries.map((d) => [d.deliveryId, d]));

    const items: Array<Record<string, unknown>> = [];

    const pushIfMatches = (item: Record<string, unknown>) => {
      if (items.length >= limit) return;
      if (campaignFilter !== 'all' && item.campaignId !== campaignFilter) return;
      if (sourceFilter !== 'all' && item.sourceTable !== sourceFilter) return;
      if (q) {
        const hay = `${item.sourceId} ${item.brand} ${item.creativeId ?? ''} ${item.market ?? ''} ${item.metric} ${item.detail}`.toLowerCase();
        if (!hay.includes(q)) return;
      }
      items.push(item);
    };

    for (const o of dataset.outcomes) {
      if (items.length >= limit) break;
      const del = delById.get(o.deliveryId);
      if (!del) continue;
      const ad = adById.get(del.adId);
      const sc = scopeById.get(del.scopeId);
      if (!ad || !sc) continue;
      const camp = campById.get(ad.campaignId);
      pushIfMatches({
        evidenceId: o.reportId,
        sourceId: o.reportId,
        sourceTable: 'outcome_reports',
        caseId: sc.caseId,
        campaignId: ad.campaignId,
        brand: camp?.brand ?? ad.brand,
        creativeId: del.adId,
        market: sc.region ?? sc.country,
        metric: o.event,
        valueDisplay: o.count === null ? 'Pending' : `${o.count} (${del.spendUsd > 0 && o.count > 0 ? `$${(del.spendUsd / o.count).toFixed(2)}/outcome` : '$0'})`,
        status: o.settlesOn ? 'pending' : o.count !== null ? 'confirmed' : 'unavailable',
        reportingPeriod: `${del.deliveryDate} — ${o.reportedOn}`,
        detail: o.measurementDefinition ?? `Stage: ${o.stage} on ${del.deliveryId} ($${del.spendUsd} spend)`,
      });
    }

    for (const s of dataset.secondaries) {
      if (items.length >= limit) break;
      const del = delById.get(s.deliveryId);
      if (!del) continue;
      const ad = adById.get(del.adId);
      const sc = scopeById.get(del.scopeId);
      if (!ad || !sc) continue;
      const camp = campById.get(ad.campaignId);
      const pct =
        s.numerator !== null && s.denominator !== null && s.denominator > 0
          ? `${((s.numerator / s.denominator) * 100).toFixed(2)}% (${s.numerator}/${s.denominator})`
          : s.settlesOn
            ? `Pending (${s.settlesOn})`
            : 'Unavailable';
      pushIfMatches({
        evidenceId: s.reportId,
        sourceId: s.reportId,
        sourceTable: 'secondary_reports',
        caseId: sc.caseId,
        campaignId: ad.campaignId,
        brand: camp?.brand ?? ad.brand,
        creativeId: del.adId,
        market: sc.region ?? sc.country,
        metric: s.metric,
        valueDisplay: pct,
        status: s.settlesOn ? 'pending' : s.numerator !== null ? 'confirmed' : 'unavailable',
        reportingPeriod: `${del.deliveryDate} — ${s.reportedOn} (${s.windowDays}d)`,
        detail: `${s.metric} cohort window (${s.windowDays} days) for ${del.deliveryId}`,
      });
    }

    for (const t of dataset.abTests) {
      if (items.length >= limit) break;
      const del = delById.get(t.deliveryId);
      if (!del) continue;
      const ad = adById.get(del.adId);
      const sc = scopeById.get(del.scopeId);
      if (!ad || !sc) continue;
      const camp = campById.get(ad.campaignId);
      pushIfMatches({
        evidenceId: `${t.comparisonId}_${t.armId}`,
        sourceId: t.comparisonId,
        sourceTable: 'ab_tests',
        caseId: sc.caseId,
        campaignId: ad.campaignId,
        brand: camp?.brand ?? ad.brand,
        creativeId: del.adId,
        market: sc.region ?? sc.country,
        metric: `${t.armId} (${t.deliveryId})`,
        valueDisplay: 'Controlled arm',
        status: 'confirmed',
        reportingPeriod: t.reportedOn,
        detail: `${t.changedElement} | Fixed: ${t.heldFixed}`,
      });
    }

    res.json({ evidence: items });
  });

  router.get('/history', (req: Request, res: Response) => {
    const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId : 'all';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';

    const auditRows = db
      .prepare('SELECT * FROM ws_audit ORDER BY created_at DESC, rowid DESC LIMIT 250')
      .all() as Array<Record<string, unknown>>;
    const outcomeRows = db
      .prepare('SELECT * FROM ws_outcomes')
      .all() as Array<Record<string, unknown>>;
    const decRows = db
      .prepare('SELECT decision_id, summary, unallocated_budget_usd FROM ws_decisions')
      .all() as Array<Record<string, unknown>>;

    const outcomeByDec = new Map(outcomeRows.map((o) => [String(o.decision_id), o]));
    const decById = new Map(decRows.map((d) => [String(d.decision_id), d]));

    const history = auditRows
      .filter((a) => {
        if (campaignFilter !== 'all' && String(a.campaign_id) !== campaignFilter) return false;
        if (statusFilter !== 'all' && String(a.to_status) !== statusFilter) return false;
        if (dateFilter && !String(a.created_at).startsWith(dateFilter)) return false;
        return true;
      })
      .map((a) => {
        const dec = decById.get(String(a.decision_id));
        const out = outcomeByDec.get(String(a.decision_id));
        return {
          auditId: a.audit_id,
          decisionId: a.decision_id,
          caseId: a.case_id,
          campaignId: a.campaign_id,
          brand: a.brand,
          versionNumber: a.version_number,
          fromStatus: a.from_status,
          toStatus: a.to_status,
          actor: a.actor,
          eventType: a.event_type,
          reasonCode: a.reason_code,
          reasonText: a.reason_text,
          summary: dec?.summary ?? '',
          unallocatedBudgetUsd: dec?.unallocated_budget_usd ?? 0,
          createdAt: a.created_at,
          actualOutcome: out
            ? {
                observedSpendUsd: out.observed_spend_usd,
                qualifyingOutcomes: out.qualifying_outcomes,
                observedPrimaryValue: out.observed_primary_value,
                observedSecondaryPct: out.observed_secondary_pct,
                metSecondaryLimit:
                  out.met_secondary_limit === null ? null : Number(out.met_secondary_limit) === 1,
                windowStart: out.window_start,
                windowEnd: out.window_end,
                notes: out.notes,
              }
            : null,
        };
      });

    res.json({ history });
  });

  return router;
}
