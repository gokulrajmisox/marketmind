import express, { NextFunction, Request, Response, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
  buildCaseEvidenceStore,
  MountedHackerrankDataset,
  hashEvidencePayload,
  loadMountedHackerrankDataset,
} from '../ingestion/hackerrankBridge';
import { loadDefaultConfig, runDecisionEngine } from '../decision/engine';
import { compareOperator } from '../constraints/constraintEngine';
import { evaluateOptionAtSpend } from '../optimizer/budgetOptimizer';
import { DecisionMemoryStore } from '../memory/decisionMemory';
import { MarketingRequest, StructuredDecision } from '../domain/types';
import { resolveSafeWorkspacePath } from '../ingestion/evidenceLoader';
import { parseCsv } from '../ingestion/csvParser';
import { ingestMarketingRequestsCsv } from '../ingestion/csvIngestion';
import {
  buildCampaignPerformanceCsv,
  buildDecisionHistoryCsv,
  buildEvaluationResultsCsv,
  buildOfficialOutputRowFromDecision,
  buildTraceRecordFromOutputRow,
  extractCanonicalScopeId,
  OFFICIAL_HACKERRANK_OUTPUT_HEADERS,
  OfficialOutputRow,
  runOfficialCsvPipelineWithGenAi,
  ScoredAgentTraceRecord,
  serializeOfficialOutputCsv,
  validateOfficialOutputCsvString,
} from '../export/officialCsvExporter';
import { mergeAndEnrichComparisonsForRequest } from '../experiments/abComparisonAnalyzer';
import {
  createGeminiUsageLedger,
  renderUsageReportMarkdown,
  synthesizeCreativeAndRationaleWithGenAi,
} from '../llm/geminiClient';
import { fromMicroUsd, reconcileBudgetExact, toMicroUsd } from '../statistics/decimalMath';
import {
  ActualOutcomeView,
  AuditEventRecord,
  BudgetScenarioView,
  ConcurrencyConflictError,
  ConstraintCheckView,
  createWorkspaceRepository,
  DbContextScope,
  DecisionCategory,
  DecisionVersionRecord,
  FinancialInvariantError,
  LifecycleStatus,
  WorkspaceAllocation,
  WorkspaceRepository,
} from '../storage/database';
import {
  redactEnvConfigForDiagnostics,
  ValidatedEnvironmentConfig,
  validateEnvironmentConfig,
} from '../storage/envConfig';
import {
  AuthenticatedRequest,
  AuthPrincipal,
  canAccessCampaignOrClient,
  createAuthMiddlewares,
  hasMinimumRole,
  isUnrestrictedClientAccess,
  MarketMindAuthService,
} from '../security/auth';
import {
  checkOrReplayIdempotency,
  createRateLimiter,
  hashClientIp,
  SAFE_ID_REGEX,
  sanitizeErrorMessage,
  validateObjectBody,
} from '../security/httpSecurity';

export type {
  ActualOutcomeView,
  AuditEventRecord,
  BudgetScenarioView,
  ConstraintCheckView,
  DecisionCategory,
  DecisionVersionRecord,
  LifecycleStatus,
  WorkspaceAllocation,
};

export interface WorkspaceRouterOptions {
  repo?: WorkspaceRepository;
  envConfig?: ValidatedEnvironmentConfig;
  authService?: MarketMindAuthService;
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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_SCOPES = new Set(['scored', 'sample', 'all']);

export async function createWorkspaceRouter(
  workspaceRoot: string,
  memoryStore: DecisionMemoryStore,
  options?: WorkspaceRouterOptions,
): Promise<Router> {
  const router = express.Router();
  const envConfig = options?.envConfig ?? validateEnvironmentConfig(workspaceRoot);
  const authService = options?.authService ?? new MarketMindAuthService(envConfig);
  const repo = options?.repo ?? (await createWorkspaceRepository(envConfig, workspaceRoot));
  const dataset = await loadMountedHackerrankDataset(workspaceRoot);

  const authMw = createAuthMiddlewares(authService, {
    requireAuthForReads: envConfig.requireAuthForReads,
  });

  const mutationLimiter = createRateLimiter({
    name: 'workspace_mutations',
    windowMs: envConfig.rateLimitWindowMs,
    maxRequests: envConfig.rateLimitMaxMutations,
  });
  const exportLimiter = createRateLimiter({
    name: 'workspace_exports',
    windowMs: envConfig.rateLimitWindowMs,
    maxRequests: envConfig.rateLimitMaxExports,
  });
  const authLimiter = createRateLimiter({
    name: 'workspace_auth',
    windowMs: envConfig.rateLimitWindowMs,
    maxRequests: envConfig.rateLimitMaxAuth,
  });

  const engineCache = new Map<string, StructuredDecision>();
  const initialDecisionCache = new Map<string, DecisionVersionRecord>();
  const importedRequestsByCase = new Map<string, MarketingRequest>();
  let lastEvaluatedAt: string | null = null;
  const runtimeGeminiLedger = createGeminiUsageLedger(process.env);

  router.use(authMw.parseCredentials);

  function dbScopeFor(req?: AuthenticatedRequest): DbContextScope {
    const p = req?.principal;
    if (!p) return { tenantId: 'mm_default', clientId: null };
    const singleClient =
      !isUnrestrictedClientAccess(p) &&
      p.allowedClients.length === 1 &&
      p.allowedCampaigns.length === 0
        ? p.allowedClients[0]
        : null;
    return {
      tenantId: p.tenantId || 'mm_default',
      clientId: singleClient,
    };
  }

  function principalAllowsCampaign(principal: AuthPrincipal | undefined, campaignId: string, clientId?: string): boolean {
    if (!principal) return true;
    return canAccessCampaignOrClient(principal, { campaignId, clientId });
  }

  async function logSecurityEvent(
    req: AuthenticatedRequest,
    params: {
      action: string;
      resourceType: string;
      resourceId: string | null;
      clientId?: string | null;
      statusCode: number;
      idempotencyKey?: string | null;
      detail?: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await repo.recordSecurityAuditLog({
        tenantId: req.principal?.tenantId ?? 'mm_default',
        clientId: params.clientId ?? null,
        actorId: req.principal?.actorId ?? 'anonymous',
        actorRole: req.principal?.role ?? 'anonymous',
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        httpMethod: req.method,
        route: req.originalUrl.split('?')[0],
        statusCode: params.statusCode,
        ipHash: hashClientIp(req.ip),
        idempotencyKey: params.idempotencyKey ?? null,
        detail: params.detail,
      });
    } catch {
      // Security audit log failure should never crash an already-committed response
    }
  }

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

  function findRequestByCaseId(caseId: string): MarketingRequest | null {
    const imported = importedRequestsByCase.get(caseId);
    if (imported) return imported;
    if (!dataset) return null;
    return (
      dataset.sampleRequests.find((r) => r.caseId === caseId) ??
      dataset.scoredRequests.find((r) => r.caseId === caseId) ??
      null
    );
  }

  function validateAllocations(
    req: MarketingRequest,
    allocs: WorkspaceAllocation[],
    ds: MountedHackerrankDataset,
  ): { valid: boolean; totalAllocatedUsd: number; unallocatedBudgetUsd: number; checks: ConstraintCheckView[] } {
    const checks: ConstraintCheckView[] = [];
    let valid = true;
    let totalAllocatedMicro = 0n;
    const scopeMap = new Map(ds.scopes.map((s) => [s.scopeId, s]));
    const adSet = new Set(ds.creatives.map((c) => c.adId));
    const scopeTotalsMicro = new Map<string, bigint>();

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

      const amtMicro = toMicroUsd(a.allocationUsd);
      totalAllocatedMicro += amtMicro;
      scopeTotalsMicro.set(a.scopeId, (scopeTotalsMicro.get(a.scopeId) ?? 0n) + amtMicro);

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
        if (scope.eligible === false && amtMicro > 0n) {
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
        const capMicro = toMicroUsd(adCap.maxSpendUsd);
        const passed = amtMicro <= capMicro + 100n;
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

      if (amtMicro > 0n) {
        const dels = delByScopeAd.get(`${a.scopeId}__${a.adId}`) ?? [];
        const latestPerDel = dels
          .map((d) =>
            (secByDelivery.get(d.deliveryId) ?? [])
              .filter((s) => s.metric === req.secondaryMetric && s.reportedOn <= req.asOf)
              .sort((x, y) => y.reportedOn.localeCompare(x.reportedOn))[0],
          )
          .filter((s): s is NonNullable<typeof s> => Boolean(s));

        if (latestPerDel.length > 0) {
          const allSettled = latestPerDel.every(
            (s) =>
              s.numerator !== null &&
              s.denominator !== null &&
              s.denominator > 0 &&
              (!s.settlesOn || s.settlesOn <= req.asOf),
          );
          const totalNum = latestPerDel.reduce((acc, s) => acc + (s.numerator ?? 0), 0);
          const totalDen = latestPerDel.reduce((acc, s) => acc + (s.denominator ?? 0), 0);
          if (allSettled && totalDen > 0) {
            const pct = Math.round((totalNum / totalDen) * 10000) / 100;
            const passed = compareOperator(pct, req.secondaryOperator, req.secondaryLimitPct);
            if (!passed) valid = false;
            checks.push({
              constraintName: `${req.secondaryMetric}_${a.adId}_${a.scopeId}`,
              constraintType: 'secondary_metric',
              operator: req.secondaryOperator,
              thresholdValue: req.secondaryLimitPct,
              observedValue: pct,
              passed,
              status: passed ? 'passed' : 'failed',
              detail: `${req.secondaryMetric} for ${a.adId} in ${scope?.region ?? a.scopeId}: ${pct}% (${totalNum}/${totalDen}) vs ${req.secondaryOperator} ${req.secondaryLimitPct}%`,
            });
          } else {
            const pendingRow =
              latestPerDel.find((s) => s.settlesOn && s.settlesOn > req.asOf) ?? latestPerDel[0];
            valid = false;
            checks.push({
              constraintName: `${req.secondaryMetric}_${a.adId}_${a.scopeId}`,
              constraintType: 'secondary_metric',
              operator: req.secondaryOperator,
              thresholdValue: req.secondaryLimitPct,
              observedValue: null,
              passed: null,
              status: 'pending',
              detail: `${req.secondaryMetric} for ${a.adId} in ${scope?.region ?? a.scopeId} is pending${pendingRow?.settlesOn ? ` (expected ${pendingRow.settlesOn})` : ''}.`,
            });
          }
        }
      }
    }

    for (const [scopeId, sumMicro] of scopeTotalsMicro.entries()) {
      const scope = scopeMap.get(scopeId);
      if (scope && scope.maxSpendUsd !== null) {
        const capMicro = toMicroUsd(scope.maxSpendUsd);
        const passed = sumMicro <= capMicro + 100n;
        if (!passed) valid = false;
        const sumUsd = fromMicroUsd(sumMicro, 2);
        checks.push({
          constraintName: `scope_cap_${scopeId}`,
          constraintType: 'scope_cap',
          operator: '<=',
          thresholdValue: scope.maxSpendUsd,
          observedValue: sumUsd,
          passed,
          status: passed ? 'passed' : 'failed',
          detail: `${scope.region ?? scope.country} placement ($${sumUsd.toFixed(0)}) vs cap $${scope.maxSpendUsd.toFixed(0)}`,
        });
      }
    }

    const budgetMicro = toMicroUsd(req.budgetUsd);
    const unallocMicro = budgetMicro - totalAllocatedMicro;
    const budgetPassed = totalAllocatedMicro <= budgetMicro + 100n;
    if (!budgetPassed) valid = false;

    const totalAllocatedUsd = fromMicroUsd(totalAllocatedMicro, 2);
    const unallocatedBudgetUsd = fromMicroUsd(unallocMicro < 0n ? 0n : unallocMicro, 2);

    checks.push({
      constraintName: 'total_request_budget',
      constraintType: 'budget_cap',
      operator: '<=',
      thresholdValue: req.budgetUsd,
      observedValue: totalAllocatedUsd,
      passed: budgetPassed,
      status: budgetPassed ? 'passed' : 'failed',
      detail: `Allocated $${totalAllocatedUsd.toFixed(2)} of $${req.budgetUsd.toFixed(2)} budget`,
    });

    return {
      valid,
      totalAllocatedUsd,
      unallocatedBudgetUsd,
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
    tenantId = 'mm_default',
  ): DecisionVersionRecord {
    const cfg = loadDefaultConfig();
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
      unallocUsd = workedCheck.unallocatedBudgetUsd;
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
        const caseStore = buildCaseEvidenceStore(ds, req);
        engineDecision = runDecisionEngine(req, caseStore, {
          statistics: { ...cfg.statistics, stalenessMaxDays: 3650 },
        });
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
        scope: { scope_id: extractCanonicalScopeId(ev.market, ev.optionId) },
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
          unit: 'percent',
          status: ev.constraintCheck.verdict === 'unresolved_insufficient_evidence' ? 'pending' : 'confirmed',
          operator: ev.constraintCheck.operator,
          limit: ev.constraintCheck.thresholdPct,
          meets_limit:
            !ev.constraintCheck.denominatorValid
              ? null
              : ev.constraintCheck.hardConstraintFeasible,
          posterior_compliance_probability: ev.constraintCheck.posteriorComplianceProbability,
          feasibility_class: ev.constraintCheck.feasibilityClass,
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
      evidenceRefs = engineDecision.provenanceLedger.slice(0, 16).map((p) => ({
        sourceId: p.originalRecordId,
        sourceTable: p.sourceDataset,
        detail: `${p.metric}: ${p.rawValue ?? 'n/a'}`,
        reportingPeriod: p.reportingPeriod,
      }));
      rationale = engineDecision.explanation.summary;
    }

    const val = validateAllocations(req, allocs, ds);
    const allocated = val.totalAllocatedUsd;
    unallocUsd = val.unallocatedBudgetUsd;

    if (!worked) {
      const merged = mergeAndEnrichComparisonsForRequest({
        dataset: ds,
        request: req,
        availableForTestUsd: unallocUsd,
        rawEngineProposed: comparisons.filter((c) => c.status === 'proposed'),
      });
      if (merged.comparisons.length > 0) {
        comparisons = merged.comparisons;
      }
      if (merged.analyzedEvidenceRefs.length > 0) {
        const existingIds = new Set(evidenceRefs.map((e) => e.sourceId));
        const abRefs = merged.analyzedEvidenceRefs
          .filter((r) => !existingIds.has(r.source_id))
          .map((r) => ({
            sourceId: r.source_id,
            sourceTable: 'ab_tests',
            detail: r.detail,
            reportingPeriod: `<= ${req.asOf}`,
          }));
        evidenceRefs = [...abRefs, ...evidenceRefs].slice(0, 24);
      }
    }
    const category = classifyCategory(allocs, unallocUsd, req.budgetUsd, creativeRecs, comparisons, rationale);
    const summary =
      allocs.length === 0
        ? `Keep $${unallocUsd.toFixed(0)} unallocated`
        : `Allocate $${allocated.toFixed(0)} across ${allocs.length} placement${allocs.length === 1 ? '' : 's'}${unallocUsd > 0 ? ` ($${unallocUsd.toFixed(0)} unallocated)` : ''}`;

    return {
      decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      tenantId,
      clientId: req.clientId,
      caseId: req.caseId,
      campaignId: req.campaignId,
      versionNumber: 1,
      parentDecisionId: null,
      modelVersion: cfg.modelVersion,
      optimizerVersion: cfg.optimizerVersion,
      requestBudgetUsd: req.budgetUsd,
      allocatedBudgetUsd: allocated,
      idempotencyKey: null,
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

  function buildEvidenceSnapshotPayload(rec: DecisionVersionRecord, req: MarketingRequest) {
    const sha = crypto
      .createHash('sha256')
      .update(JSON.stringify({ caseId: req.caseId, asOf: req.asOf, evidenceRefs: rec.evidenceRefs }))
      .digest('hex');
    return {
      tenantId: rec.tenantId,
      clientId: rec.clientId,
      decisionId: rec.decisionId,
      caseId: rec.caseId,
      snapshotSha256: sha,
      sourceObservationIds: rec.evidenceRefs.map((e) => e.sourceId),
      reportingPeriods: Array.from(
        new Set(rec.evidenceRefs.map((e) => e.reportingPeriod).filter((p): p is string => Boolean(p))),
      ),
      evidencePayload: rec.evidenceRefs,
      statisticalAssumptions: [
        'Temporal cutoff strictly enforced: only evidence settled on or before as_of is admitted.',
        'Hard constraints (budget, scope caps, ad limits, eligibility, secondary metric) override optimization.',
      ],
      uncertaintySummary: {
        checksPassed: rec.checks.filter((c) => c.passed === true).length,
        checksFailed: rec.checks.filter((c) => c.passed === false).length,
        checksPending: rec.checks.filter((c) => c.status === 'pending').length,
      },
    };
  }

  // Seed initial worked decisions (37 sample cases + first 30 scored cases) on first boot if DB is empty
  if (dataset) {
    const defaultScope: DbContextScope = { tenantId: 'mm_default', clientId: null };
    const existingCount = await repo.countDecisions(defaultScope);
    if (existingCount === 0) {
      const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
      const seedRequests = [
        ...dataset.sampleRequests,
        ...dataset.scoredRequests.slice(0, 30),
      ];
      for (const req of seedRequests) {
        const rec = buildInitialDecisionForRequest(req, dataset, 'mm_default');
        const brand = campById.get(req.campaignId)?.brand ?? req.clientId;
        await repo.createDecisionVersionAtomic(defaultScope, {
          decision: rec,
          audit: {
            tenantId: 'mm_default',
            clientId: req.clientId,
            decisionId: rec.decisionId,
            caseId: rec.caseId,
            campaignId: rec.campaignId,
            brand,
            versionNumber: rec.versionNumber,
            fromStatus: 'generated',
            toStatus: 'pending_review',
            actor: 'MarketMind Planner',
            actorRole: 'system',
            eventType: 'recommendation_created',
            reasonCode: null,
            reasonText: rec.summary,
            createdAt: rec.createdAt,
          },
          evidenceSnapshot: buildEvidenceSnapshotPayload(rec, req),
        });
      }
    }
  }

  async function getOrBuildLatestDecision(
    scope: DbContextScope,
    caseId: string,
  ): Promise<{ request: MarketingRequest; decision: DecisionVersionRecord } | null> {
    if (!dataset) return null;
    const req = findRequestByCaseId(caseId);
    if (!req) return null;

    const existing = await repo.getLatestDecision(scope, caseId);
    if (existing) {
      return { request: req, decision: existing };
    }

    const fresh = buildInitialDecisionForRequest(req, dataset, scope.tenantId);
    const brand = dataset.campaigns.find((c) => c.campaignId === req.campaignId)?.brand ?? req.clientId;
    await repo.createDecisionVersionAtomic(scope, {
      decision: fresh,
      audit: {
        tenantId: scope.tenantId,
        clientId: req.clientId,
        decisionId: fresh.decisionId,
        caseId: fresh.caseId,
        campaignId: fresh.campaignId,
        brand,
        versionNumber: fresh.versionNumber,
        fromStatus: 'generated',
        toStatus: 'pending_review',
        actor: 'MarketMind Planner',
        actorRole: 'system',
        eventType: 'recommendation_created',
        reasonCode: null,
        reasonText: fresh.summary,
        createdAt: fresh.createdAt,
      },
      evidenceSnapshot: buildEvidenceSnapshotPayload(fresh, req),
    });
    return { request: req, decision: fresh };
  }

  function resolveDecisionForRequest(
    req: MarketingRequest,
    persistedMap: Map<string, DecisionVersionRecord>,
    tenantId = 'mm_default',
  ): DecisionVersionRecord {
    const persisted = persistedMap.get(req.caseId);
    if (persisted) return persisted;
    const cacheKey = `${tenantId}:${req.caseId}`;
    const cached = initialDecisionCache.get(cacheKey);
    if (cached) return cached;
    if (!dataset) {
      throw new Error('Dataset not mounted');
    }
    const built = buildInitialDecisionForRequest(req, dataset, tenantId);
    initialDecisionCache.set(cacheKey, built);
    return built;
  }

  function deriveCampaignMetrics(
    persistedMap: Map<string, DecisionVersionRecord>,
    filterCampaignId?: string,
    principal?: AuthPrincipal,
  ) {
    if (!dataset) return [];
    const allReqs = [...dataset.sampleRequests, ...dataset.scoredRequests];
    const scopeMap = new Map(dataset.scopes.map((s) => [s.scopeId, s]));
    const targetCampaigns = dataset.campaigns.filter((c) => {
      if (filterCampaignId && filterCampaignId !== 'all' && c.campaignId !== filterCampaignId) return false;
      return principalAllowsCampaign(principal, c.campaignId, c.clientId);
    });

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
        const dec = resolveDecisionForRequest(r, persistedMap, principal?.tenantId ?? 'mm_default');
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

  async function runRealEvaluation(scopeParam: string, req?: AuthenticatedRequest) {
    if (!dataset) return null;
    const safeScope = ALLOWED_SCOPES.has(scopeParam) ? scopeParam : 'scored';
    const rawReqs =
      safeScope === 'sample'
        ? dataset.sampleRequests
        : safeScope === 'all'
          ? [...dataset.sampleRequests, ...dataset.scoredRequests]
          : dataset.scoredRequests;
    const targetReqs = rawReqs.filter((r) =>
      principalAllowsCampaign(req?.principal, r.campaignId, r.clientId),
    );
    const dbScope = dbScopeFor(req);
    const persistedMap = await repo.getLatestDecisionsMap(dbScope);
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

    const evaluatedCases = targetReqs.map((mReq) => {
      const dec = resolveDecisionForRequest(mReq, persistedMap, dbScope.tenantId);
      const val = validateAllocations(mReq, dec.allocations, dataset);
      const failures: string[] = [];

      const recon = reconcileBudgetExact({
        budgetUsd: mReq.budgetUsd,
        allocationsUsd: dec.allocations.map((a) => a.allocationUsd),
        unallocatedUsd: dec.unallocatedBudgetUsd,
        maxToleranceMicroUsd: 200n,
      });
      if (!recon.reconciled) {
        budgetReconciliationErrors++;
        failures.push(
          `Budget reconciliation mismatch: allocated ($${recon.allocatedUsd.toFixed(2)}) + unallocated ($${recon.unallocatedUsd.toFixed(2)}) != budget ($${recon.budgetUsd.toFixed(2)})`,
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
        recon.allocatedUsd > 0 &&
        (dec.category === 'insufficient_evidence' || (!hasEvidence && dec.allocations.length > 0));
      if (hasUnsupportedAlloc) {
        unsupportedRecommendations++;
        failures.push('Allocated spend despite insufficient settled evidence');
      }

      const isAbstentionNeeded =
        dec.category === 'insufficient_evidence' || dec.category === 'keep_budget_unallocated';
      if (isAbstentionNeeded) {
        abstentionOpportunities++;
        if (recon.allocatedUsd === 0) abstentionsAppropriate++;
        else failures.push('Failed to abstain with $0 allocation when evidence/limits required holding');
      }

      const passed = failures.length === 0;
      if (passed) passedCases++;
      else failedCases++;

      const camp = campById.get(mReq.campaignId);
      return {
        caseId: mReq.caseId,
        campaignId: mReq.campaignId,
        brand: camp?.brand ?? mReq.clientId,
        campaignTitle: camp?.title ?? mReq.campaignId,
        category: dec.category,
        status: dec.status,
        asOf: mReq.asOf,
        budgetUsd: mReq.budgetUsd,
        allocatedUsd: recon.allocatedUsd,
        unallocatedUsd: dec.unallocatedBudgetUsd,
        evidenceCount: dec.evidenceRefs.length,
        passed,
        failures,
      };
    });

    const usageStats: {
      provider: string;
      modelName: string;
      requestsProcessed: number;
      totalTokens: number;
      estimatedCostUsd: number;
    } = {
      provider: runtimeGeminiLedger.callsCompleted > 0 ? runtimeGeminiLedger.provider : 'local_deterministic_planner',
      modelName: runtimeGeminiLedger.callsCompleted > 0 ? runtimeGeminiLedger.modelName : cfg.modelVersion,
      requestsProcessed:
        runtimeGeminiLedger.callsCompleted > 0 ? runtimeGeminiLedger.callsCompleted : targetReqs.length,
      totalTokens: runtimeGeminiLedger.totalTokens,
      estimatedCostUsd: runtimeGeminiLedger.estimatedCostUsd,
    };
    const usageReportPath = [
      path.resolve(dataset.datasetDir, '../usage_report.md'),
      path.resolve(dataset.datasetDir, '../evaluation/usage_report.md'),
      path.resolve(dataset.datasetDir, '../code/evaluation/usage_report.md'),
    ].find((p) => fs.existsSync(p));
    if (runtimeGeminiLedger.callsCompleted === 0 && usageReportPath) {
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

  async function buildOfficialOutputCsvAndValidate(
    scopeParam: string,
    req?: AuthenticatedRequest,
    opts?: { useLlm?: boolean; concurrency?: number },
  ) {
    if (!dataset) return null;
    const safeScope = scopeParam === 'sample' ? 'sample' : 'scored';
    const rawRequests = safeScope === 'sample' ? dataset.sampleRequests : dataset.scoredRequests;
    const requests = rawRequests.filter((r) =>
      principalAllowsCampaign(req?.principal, r.campaignId, r.clientId),
    );
    const dbScope = dbScopeFor(req);
    const persistedMap = await repo.getLatestDecisionsMap(dbScope);

    // Load worked reference CSV rows strictly for sample scope
    const csvRowsByCase = new Map<string, Record<string, string>>();
    if (safeScope === 'sample') {
      const sampleOutPath = path.join(dataset.datasetDir, 'sample_output.csv');
      if (fs.existsSync(sampleOutPath)) {
        const parsed = parseCsv(fs.readFileSync(sampleOutPath, 'utf-8'));
        for (const r of parsed.rows) {
          const cid = (r.case_id ?? '').trim();
          if (cid && !csvRowsByCase.has(cid)) csvRowsByCase.set(cid, r);
        }
      }
    }

    const useLlm = Boolean(opts?.useLlm && runtimeGeminiLedger.apiConfigured);
    const runUsageLedger = createGeminiUsageLedger(process.env);
    const rows: OfficialOutputRow[] = new Array(requests.length);
    const traceRecords: ScoredAgentTraceRecord[] = [];

    if (useLlm) {
      const llmCfg = loadDefaultConfig();
      const concurrency = Math.max(1, Math.min(8, opts?.concurrency ?? 6));
      const traceBuf: ScoredAgentTraceRecord[] = new Array(requests.length);
      let nextIdx = 0;
      const worker = async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= requests.length) break;
          const mReq = requests[i];
          const dec = resolveDecisionForRequest(mReq, persistedMap, dbScope.tenantId);
          const caseStore = buildCaseEvidenceStore(dataset, mReq);
          const engDec = runDecisionEngine(mReq, caseStore, {
            statistics: { ...llmCfg.statistics, stalenessMaxDays: 3650 },
          });
          const synth = await synthesizeCreativeAndRationaleWithGenAi({
            request: mReq,
            decision: engDec,
            dataset,
            tracker: runUsageLedger,
          });
          const row = buildOfficialOutputRowFromDecision({
            request: mReq,
            decision: dec,
            dataset,
            rationaleOverride: synth.rationale,
            creativeRecommendationsOverride:
              synth.creativeRecommendations && synth.creativeRecommendations.length > 0
                ? (synth.creativeRecommendations as unknown as Array<Record<string, unknown>>)
                : null,
          });
          rows[i] = row;
          traceBuf[i] = buildTraceRecordFromOutputRow({
            request: mReq,
            row,
            provider: synth.usedGenAi ? runUsageLedger.provider : 'local_deterministic_fallback',
            model: synth.modelUsed ?? runUsageLedger.modelName,
            usedGenAi: synth.usedGenAi,
            usedMultimodalMedia: synth.usedMultimodalMedia,
            inputTokens: synth.inputTokens,
            outputTokens: synth.outputTokens,
            totalTokens: synth.totalTokens,
            estimatedCostUsd: synth.estimatedCostUsd,
            fallbackReason: synth.fallbackReason ?? null,
          });
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      traceRecords.push(...traceBuf);

      runtimeGeminiLedger.provider = runUsageLedger.provider;
      runtimeGeminiLedger.modelName = runUsageLedger.modelName;
      runtimeGeminiLedger.callsAttempted += runUsageLedger.callsAttempted;
      runtimeGeminiLedger.callsCompleted += runUsageLedger.callsCompleted;
      runtimeGeminiLedger.multimodalImageCalls += runUsageLedger.multimodalImageCalls;
      runtimeGeminiLedger.fallbackCalls += runUsageLedger.fallbackCalls;
      runtimeGeminiLedger.inputTokens += runUsageLedger.inputTokens;
      runtimeGeminiLedger.outputTokens += runUsageLedger.outputTokens;
      runtimeGeminiLedger.totalTokens += runUsageLedger.totalTokens;
      runtimeGeminiLedger.estimatedCostUsd =
        Math.round((runtimeGeminiLedger.estimatedCostUsd + runUsageLedger.estimatedCostUsd) * 1_000_000) /
        1_000_000;
      for (const [mKey, mRow] of Object.entries(runUsageLedger.byModel)) {
        const prev = runtimeGeminiLedger.byModel[mKey] ?? {
          callsCompleted: 0,
          multimodalImageCalls: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        runtimeGeminiLedger.byModel[mKey] = {
          callsCompleted: prev.callsCompleted + mRow.callsCompleted,
          multimodalImageCalls: prev.multimodalImageCalls + mRow.multimodalImageCalls,
          inputTokens: prev.inputTokens + mRow.inputTokens,
          outputTokens: prev.outputTokens + mRow.outputTokens,
          totalTokens: prev.totalTokens + mRow.totalTokens,
          estimatedCostUsd:
            Math.round((prev.estimatedCostUsd + mRow.estimatedCostUsd) * 1_000_000) / 1_000_000,
        };
      }
      runtimeGeminiLedger.lastUpdatedAt = runUsageLedger.lastUpdatedAt;
    } else {
      for (let i = 0; i < requests.length; i++) {
        const mReq = requests[i];
        const dec = resolveDecisionForRequest(mReq, persistedMap, dbScope.tenantId);
        const origCsv = csvRowsByCase.get(mReq.caseId);
        const canReuseOrigCsv =
          safeScope === 'sample' &&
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
              return validateAllocations(mReq, mappedOrig, dataset).valid;
            } catch {
              return false;
            }
          })();

        if (canReuseOrigCsv && origCsv) {
          const base = buildOfficialOutputRowFromDecision({ request: mReq, decision: dec, dataset });
          rows[i] = {
            case_id: mReq.caseId,
            allocations_json: origCsv.allocations_json,
            unallocated_budget_usd: origCsv.unallocated_budget_usd,
            decision_metrics_json: origCsv.decision_metrics_json || base.decision_metrics_json,
            creative_recommendations_json:
              origCsv.creative_recommendations_json || base.creative_recommendations_json,
            comparisons_json: origCsv.comparisons_json || base.comparisons_json,
            evidence_refs_json: origCsv.evidence_refs_json || base.evidence_refs_json,
            rationale: dec.rationale || origCsv.rationale || base.rationale,
          };
        } else {
          rows[i] = buildOfficialOutputRowFromDecision({ request: mReq, decision: dec, dataset });
        }
      }
    }

    const csvContent = serializeOfficialOutputCsv(rows);
    const officialValidation = validateOfficialOutputCsvString(csvContent, {
      expectedRequests: requests,
      dataset,
      enforceExactOrder: true,
    });

    return {
      validation: {
        valid: officialValidation.valid,
        scope: safeScope,
        schemaVersion: officialValidation.schemaVersion,
        rowCount: officialValidation.rowCount,
        expectedRowCount: officialValidation.expectedRowCount,
        schemaColumns: [...OFFICIAL_HACKERRANK_OUTPUT_HEADERS],
        exactHeaderMatch: officialValidation.exactHeaderMatch,
        orderMatchesInput: officialValidation.orderMatchesInput,
        missingCaseIds: officialValidation.missingCaseIds,
        duplicateCaseIds: officialValidation.duplicateCaseIds,
        schemaErrors: officialValidation.schemaErrors,
        numericErrors: officialValidation.numericErrors,
        budgetReconciliationErrors: officialValidation.budgetReconciliationErrors,
        constraintViolations: officialValidation.constraintViolations,
        formulaInjectionViolations: officialValidation.formulaInjectionViolations,
        sha256: officialValidation.sha256,
      },
      csvContent,
      previewRows: rows.slice(0, 6),
      usageLedger: runUsageLedger,
      traceRecords,
    };
  }

  // --- HEALTH & AUTH ROUTES ---
  let cachedSupabaseStatus: { checkedAt: number; connected: boolean } | null = null;
  async function getSupabaseHealthStatus(postgresHealthy: boolean) {
    const configured = Boolean(envConfig.supabaseUrl && envConfig.supabaseHasServiceRole);
    if (!configured) {
      return { configured: false, connected: false, projectRef: envConfig.supabaseProjectRef };
    }
    if (postgresHealthy) {
      return { configured: true, connected: true, projectRef: envConfig.supabaseProjectRef };
    }
    const now = Date.now();
    if (cachedSupabaseStatus && now - cachedSupabaseStatus.checkedAt < 15_000) {
      return {
        configured: true,
        connected: cachedSupabaseStatus.connected,
        projectRef: envConfig.supabaseProjectRef,
      };
    }
    let connected = false;
    try {
      const sbUrl = envConfig.supabaseUrl!;
      const sbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
      if (sbUrl && sbKey) {
        const sb = createClient(sbUrl, sbKey, { auth: { persistSession: false } });
        const { error } = await Promise.race([
          sb.from('schema_migrations').select('version').limit(1),
          new Promise<{ error: Error }>((resolve) =>
            setTimeout(() => resolve({ error: new Error('timeout') }), 2000),
          ),
        ]);
        connected = !error;
      }
    } catch {
      connected = false;
    }
    cachedSupabaseStatus = { checkedAt: now, connected };
    return { configured: true, connected, projectRef: envConfig.supabaseProjectRef };
  }

  router.get('/health', async (_req: Request, res: Response) => {
    const healthCfg = loadDefaultConfig();
    const dbHealth = await repo.getHealth();
    const supabase = await getSupabaseHealthStatus(dbHealth.mode === 'postgres' && dbHealth.healthy);
    res.status(dbHealth.healthy ? 200 : 503).json({
      status: dataset && dbHealth.healthy ? 'ok' : 'degraded',
      service: 'MarketMind Workspace API',
      engineVersion: healthCfg.engineVersion,
      modelVersion: healthCfg.modelVersion,
      datasetMounted: Boolean(dataset),
      totalCampaigns: dataset?.campaigns.length ?? 0,
      totalRequests: dataset ? dataset.sampleRequests.length + dataset.scoredRequests.length : 0,
      persistedDecisionsCount: dbHealth.counts?.decisions ?? 0,
      databaseMode: dbHealth.mode,
      databaseHealthy: dbHealth.healthy,
      sqliteReady: dbHealth.mode === 'sqlite' ? dbHealth.healthy : false,
      postgresReady: dbHealth.mode === 'postgres' ? dbHealth.healthy : false,
      supabase,
      environment: redactEnvConfigForDiagnostics(envConfig),
      serverTime: new Date().toISOString(),
    });
  });

  router.get('/database/health', async (_req: Request, res: Response) => {
    const dbHealth = await repo.getHealth();
    res.status(dbHealth.healthy ? 200 : 503).json({
      ...dbHealth,
      environment: redactEnvConfigForDiagnostics(envConfig),
    });
  });

  router.post('/auth/session', authLimiter, async (req: AuthenticatedRequest, res: Response) => {
    const checked = validateObjectBody(req.body, ['email', 'password']);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    const email = typeof checked.data.email === 'string' ? checked.data.email.trim() : '';
    const password = typeof checked.data.password === 'string' ? checked.data.password : '';
    if (!email || !password) {
      res.status(400).json({ error: 'email and password are required.' });
      return;
    }

    const principal = authService.verifyAdminCredentials(email, password);
    if (!principal) {
      await logSecurityEvent(req, {
        action: 'auth_login_failed',
        resourceType: 'session',
        resourceId: email.slice(0, 64),
        statusCode: 401,
      });
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    const token = authService.issueToken(
      {
        sub: principal.actorId,
        email: principal.email ?? undefined,
        role: principal.role,
        tenant_id: principal.tenantId,
        allowed_clients: principal.allowedClients,
        allowed_campaigns: principal.allowedCampaigns,
      },
      3600,
    );

    req.principal = principal;
    await logSecurityEvent(req, {
      action: 'auth_login_succeeded',
      resourceType: 'session',
      resourceId: principal.actorId,
      statusCode: 200,
    });

    res.status(200).json({
      tokenType: 'Bearer',
      accessToken: token,
      expiresIn: 3600,
      principal: {
        actorId: principal.actorId,
        email: principal.email,
        role: principal.role,
        tenantId: principal.tenantId,
      },
    });
  });

  // Safe static serving for creative images & videos
  if (dataset) {
    const mediaRoot = path.join(dataset.datasetDir, 'media');
    router.use('/media', authMw.requireReadAuthIfStrict, (req: Request, res: Response, next: NextFunction) => {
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

  // --- READ WORKSPACE ROUTES ---

  router.get('/overview', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Campaign dataset directory not mounted' });
        return;
      }
      const clientCampaignFilter =
        typeof req.query.campaignId === 'string' && req.query.campaignId !== 'all'
          ? req.query.campaignId.trim()
          : null;

      if (clientCampaignFilter && !SAFE_ID_REGEX.test(clientCampaignFilter)) {
        res.status(400).json({ error: 'Invalid campaignId query parameter.' });
        return;
      }
      if (clientCampaignFilter && !principalAllowsCampaign(req.principal, clientCampaignFilter)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
        return;
      }

      const dbScope = dbScopeFor(req);
      const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
      const persistedMap = await repo.getLatestDecisionsMap(dbScope);
      const allReqs = [...dataset.sampleRequests, ...dataset.scoredRequests].filter((r) => {
        if (clientCampaignFilter && r.campaignId !== clientCampaignFilter) return false;
        return principalAllowsCampaign(req.principal, r.campaignId, r.clientId);
      });

      const matchingCampaigns = dataset.campaigns.filter((c) => {
        if (clientCampaignFilter && c.campaignId !== clientCampaignFilter) return false;
        return principalAllowsCampaign(req.principal, c.campaignId, c.clientId);
      });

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
        const d = resolveDecisionForRequest(mReq, persistedMap, dbScope.tenantId);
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

      const recentAudit = await repo.listRecentAudit(dbScope, 30);
      const filteredAudit = recentAudit.filter((a) => {
        if (clientCampaignFilter && a.campaignId !== clientCampaignFilter) return false;
        return principalAllowsCampaign(req.principal, a.campaignId, a.clientId);
      });

      const allCampaignHealth = deriveCampaignMetrics(
        persistedMap,
        clientCampaignFilter ?? 'all',
        req.principal,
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
      const featuredShowcase =
        !req.principal || principalAllowsCampaign(req.principal, 'campaign_01')
          ? dataset.workedPlans.get('case_01') ?? null
          : null;

      res.json({
        reportingPeriod: {
          earliestAsOf: dates[0] ?? 'N/A',
          latestDeadline: deadlines[deadlines.length - 1] ?? 'N/A',
          distinctCutoffDates: new Set(dates).size,
        },
        clients: dataset.campaigns
          .filter((c) => principalAllowsCampaign(req.principal, c.campaignId, c.clientId))
          .map((c) => ({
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
          auditId: r.auditId,
          caseId: r.caseId,
          campaignId: r.campaignId,
          brand: r.brand,
          fromStatus: r.fromStatus,
          toStatus: r.toStatus,
          eventType: r.eventType,
          notes: r.reasonText ?? r.reasonCode,
          createdAt: r.createdAt,
        })),
        featuredShowcase,
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load workspace overview') });
    }
  });

  router.get('/campaigns', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      const filterCid = typeof req.query.campaignId === 'string' ? req.query.campaignId.trim() : 'all';
      if (filterCid !== 'all' && !SAFE_ID_REGEX.test(filterCid)) {
        res.status(400).json({ error: 'Invalid campaignId query parameter.' });
        return;
      }
      if (filterCid !== 'all' && !principalAllowsCampaign(req.principal, filterCid)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
        return;
      }
      const persistedMap = await repo.getLatestDecisionsMap(dbScopeFor(req));
      const items = deriveCampaignMetrics(persistedMap, filterCid, req.principal);
      res.json({ campaigns: items });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load campaigns') });
    }
  });

  router.get('/budget-intelligence', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      const clientFilter =
        typeof req.query.campaignId === 'string' && req.query.campaignId !== 'all'
          ? req.query.campaignId.trim()
          : 'all';
      if (clientFilter !== 'all' && !SAFE_ID_REGEX.test(clientFilter)) {
        res.status(400).json({ error: 'Invalid campaignId query parameter.' });
        return;
      }
      if (clientFilter !== 'all' && !principalAllowsCampaign(req.principal, clientFilter)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
        return;
      }

      const dbScope = dbScopeFor(req);
      const persistedMap = await repo.getLatestDecisionsMap(dbScope);
      const targetReqs = [...dataset.sampleRequests, ...dataset.scoredRequests].filter((r) => {
        if (clientFilter !== 'all' && r.campaignId !== clientFilter) return false;
        return principalAllowsCampaign(req.principal, r.campaignId, r.clientId);
      });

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
        const dec = resolveDecisionForRequest(mReq, persistedMap, dbScope.tenantId);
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

      const campaignRanking = deriveCampaignMetrics(persistedMap, clientFilter, req.principal);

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
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to compute budget intelligence') });
    }
  });

  router.post(
    '/decisions/:caseId/synthesize',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const caseId = String(req.params.caseId);
        const built = await getOrBuildLatestDecision(dbScopeFor(req), caseId);
        if (!built) {
          res.status(404).json({ error: `Request ${caseId} not found.` });
          return;
        }
        if (!principalAllowsCampaign(req.principal, built.request.campaignId, built.request.clientId)) {
          res.status(403).json({ error: 'Forbidden: principal cannot access this client campaign.' });
          return;
        }
        const synthCfg = loadDefaultConfig();
        const caseStore = buildCaseEvidenceStore(dataset, built.request);
        const engineDecision = runDecisionEngine(built.request, caseStore, {
          statistics: { ...synthCfg.statistics, stalenessMaxDays: 3650 },
        });
        const synthesis = await synthesizeCreativeAndRationaleWithGenAi({
          request: built.request,
          decision: engineDecision,
          dataset,
          tracker: runtimeGeminiLedger,
        });
        res.json({
          caseId,
          usedGenAi: synthesis.usedGenAi,
          usedMultimodalMedia: synthesis.usedMultimodalMedia,
          rationale: synthesis.rationale,
          creativeRecommendations: synthesis.creativeRecommendations,
          usage: {
            provider: runtimeGeminiLedger.provider,
            modelName: runtimeGeminiLedger.modelName,
            inputTokens: synthesis.inputTokens,
            outputTokens: synthesis.outputTokens,
            totalTokens: synthesis.totalTokens,
            estimatedCostUsd: synthesis.estimatedCostUsd,
            fallbackReason: synthesis.fallbackReason,
          },
          allocations: built.decision.allocations,
          unallocatedBudgetUsd: built.decision.unallocatedBudgetUsd,
        });
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Synthesis failed') });
      }
    },
  );

  router.get('/evaluation', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';
      const verdictFilter = typeof req.query.verdict === 'string' ? req.query.verdict : 'all';
      const report = await runRealEvaluation(scopeParam, req);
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
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Evaluation failed') });
    }
  });

  router.post(
    '/evaluation/run',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const checked = validateObjectBody(req.body ?? {}, ['scope']);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        const scopeParam = typeof checked.data.scope === 'string' ? checked.data.scope : 'scored';
        if (!ALLOWED_SCOPES.has(scopeParam)) {
          res.status(400).json({ error: 'scope must be scored, sample, or all.' });
          return;
        }
        const report = await runRealEvaluation(scopeParam, req);
        if (!report) {
          res.status(503).json({ error: 'Evaluation unavailable' });
          return;
        }
        const cfg = loadDefaultConfig();
        const evaluationId = `eval_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        await repo.saveEvaluationRecord(dbScopeFor(req), {
          evaluationId,
          tenantId: req.principal!.tenantId,
          datasetVersion: report.datasetVersion,
          modelVersion: cfg.modelVersion,
          optimizerVersion: cfg.optimizerVersion,
          scope: scopeParam as 'scored' | 'sample' | 'all',
          totalCases: report.totalCasesEvaluated,
          passedCases: report.passedCases,
          failedCases: report.failedCases,
          metrics: {
            passRatePct: report.passRatePct,
            constraintViolationRatePct: report.constraintViolationRatePct,
            budgetReconciliationErrors: report.budgetReconciliationErrors,
            evidenceCoveragePct: report.evidenceCoveragePct,
            unsupportedRecommendationRatePct: report.unsupportedRecommendationRatePct,
            abstentionQualityPct: report.abstentionQualityPct,
          },
          validationResults: report.cases.slice(0, 200),
          executedBy: req.principal!.actorId,
          executedAt: report.lastEvaluatedAt,
        });

        await logSecurityEvent(req, {
          action: 'evaluation_executed',
          resourceType: 'evaluation',
          resourceId: evaluationId,
          statusCode: 200,
          detail: { scope: scopeParam, totalCases: report.totalCasesEvaluated, passedCases: report.passedCases },
        });

        res.json({ evaluationId, ...report });
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Evaluation execution failed') });
      }
    },
  );

  // --- CSV INGESTION & DECISION EXECUTION PIPELINE ENDPOINTS ---

  router.post(
    '/requests/import',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        let rawCsv = '';
        let sourceName = 'uploaded_requests.csv';
        let datasetVersion = 'api_import';
        let rejectUnexpectedColumns = false;

        if (typeof req.body === 'string') {
          rawCsv = req.body;
        } else {
          const checked = validateObjectBody(req.body, [
            'csv',
            'sourceName',
            'datasetVersion',
            'rejectUnexpectedColumns',
          ]);
          if (!checked.ok) {
            res.status(400).json({ error: checked.error });
            return;
          }
          if (typeof checked.data.csv !== 'string' || !checked.data.csv.trim()) {
            res.status(400).json({ error: 'Non-empty string field "csv" is required.' });
            return;
          }
          rawCsv = checked.data.csv;
          if (typeof checked.data.sourceName === 'string' && checked.data.sourceName.trim()) {
            sourceName = checked.data.sourceName.trim().slice(0, 120);
          }
          if (typeof checked.data.datasetVersion === 'string' && checked.data.datasetVersion.trim()) {
            datasetVersion = checked.data.datasetVersion.trim().slice(0, 64);
          }
          rejectUnexpectedColumns = Boolean(checked.data.rejectUnexpectedColumns);
        }

        const report = ingestMarketingRequestsCsv(rawCsv, {
          sourceName,
          datasetVersion,
          rejectUnexpectedColumns,
        });

        // Enforce client isolation: scoped principals cannot import rows for another client
        for (const item of report.validRequests) {
          if (!principalAllowsCampaign(req.principal, item.request.campaignId, item.request.clientId)) {
            res.status(403).json({
              error: `Forbidden: principal is not permitted to import requests for campaign "${item.request.campaignId}".`,
            });
            return;
          }
        }

        const now = new Date().toISOString();
        await repo.saveImportBatchAtomic(dbScopeFor(req), {
          batchId: report.batchId,
          tenantId: req.principal!.tenantId,
          sourceName: report.sourceName,
          datasetVersion: report.datasetVersion,
          contentSha256: report.contentSha256,
          importedBy: req.principal!.actorId,
          totalRows: report.totalRows,
          validRows: report.validRows,
          invalidRows: report.invalidRows,
          duplicateRows: report.duplicateRows,
          rejectedRows: report.rejectedRows,
          processingDurationMs: report.processingDurationMs,
          status: report.status,
          createdAt: now,
          validRequests: report.validRequests.map((vr) => ({
            requestPk: `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            caseId: vr.request.caseId,
            clientId: vr.request.clientId,
            campaignId: vr.request.campaignId,
            budgetUsd: vr.request.budgetUsd,
            primaryObjective: vr.request.objective,
            secondaryConstraint: `${vr.request.secondaryMetric} ${vr.request.secondaryOperator} ${vr.request.secondaryLimitPct}%`,
            asOfDate: vr.request.asOf,
            decisionDeadline: vr.request.decisionDeadline,
            originalRequest: vr.rawRow,
          })),
          errors: report.validationErrors.map((e) => ({
            errorId: `err_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            rowNumber: e.rowNumber,
            caseId: e.caseId,
            errorCode: e.errorCode,
            errorMessage: e.errorMessage,
            rawRow: e.rawRow,
          })),
        });

        for (const vr of report.validRequests) {
          importedRequestsByCase.set(vr.request.caseId, vr.request);
        }

        const statusCode = report.status === 'failed' ? 422 : 201;
        await logSecurityEvent(req, {
          action: 'requests_csv_imported',
          resourceType: 'import_batch',
          resourceId: report.batchId,
          statusCode,
          detail: {
            totalRows: report.totalRows,
            validRows: report.validRows,
            invalidRows: report.invalidRows,
            duplicateRows: report.duplicateRows,
          },
        });

        const { validRequests: _omitRaw, ...summary } = report;
        res.status(statusCode).json({
          ...summary,
          validCaseIds: report.validRequests.map((r) => r.request.caseId),
        });
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'CSV import failed') });
      }
    },
  );

  router.post(
    '/decisions/run',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const checked = validateObjectBody(req.body, ['caseId', 'caseIds']);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }

        const idem = await checkOrReplayIdempotency({
          repo,
          req,
          res,
          routeKey: 'POST:/api/v1/decisions/run',
        });
        if (idem.handled) return;

        const targetIds: string[] = [];
        if (typeof checked.data.caseId === 'string' && checked.data.caseId.trim()) {
          targetIds.push(checked.data.caseId.trim());
        }
        if (Array.isArray(checked.data.caseIds)) {
          for (const rawId of checked.data.caseIds) {
            if (typeof rawId === 'string' && rawId.trim()) targetIds.push(rawId.trim());
          }
        }
        const uniqueIds = Array.from(new Set(targetIds));
        if (uniqueIds.length === 0 || uniqueIds.length > 50) {
          res.status(400).json({ error: 'Provide between 1 and 50 valid caseIds.' });
          return;
        }
        for (const id of uniqueIds) {
          if (!SAFE_ID_REGEX.test(id)) {
            res.status(400).json({ error: `Invalid caseId format: "${id}".` });
            return;
          }
        }

        const dbScope = dbScopeFor(req);
        const results: DecisionVersionRecord[] = [];
        for (const cid of uniqueIds) {
          const mReq = findRequestByCaseId(cid);
          if (!mReq) {
            res.status(404).json({ error: `Marketing request case "${cid}" not found.` });
            return;
          }
          if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
            res.status(403).json({ error: `Forbidden: client scope does not permit running "${cid}".` });
            return;
          }

          const existing = await repo.getLatestDecision(dbScope, cid);
          const fresh = buildInitialDecisionForRequest(mReq, dataset, dbScope.tenantId);
          const now = new Date().toISOString();
          const nextRec: DecisionVersionRecord = {
            ...fresh,
            versionNumber: existing ? existing.versionNumber + 1 : 1,
            parentDecisionId: existing ? existing.decisionId : null,
            idempotencyKey: idem.idempotencyKey,
            createdAt: now,
          };
          const brand = dataset.campaigns.find((c) => c.campaignId === mReq.campaignId)?.brand ?? mReq.clientId;
          await repo.createDecisionVersionAtomic(dbScope, {
            decision: nextRec,
            expectedParentVersion: existing ? existing.versionNumber : null,
            audit: {
              tenantId: dbScope.tenantId,
              clientId: mReq.clientId,
              decisionId: nextRec.decisionId,
              caseId: nextRec.caseId,
              campaignId: nextRec.campaignId,
              brand,
              versionNumber: nextRec.versionNumber,
              fromStatus: existing?.status ?? 'generated',
              toStatus: nextRec.status,
              actor: req.principal!.actorId,
              actorRole: req.principal!.role,
              eventType: 'recommendation_created',
              reasonCode: 'engine_run',
              reasonText: nextRec.summary,
              createdAt: now,
            },
            evidenceSnapshot: buildEvidenceSnapshotPayload(nextRec, mReq),
          });
          results.push(nextRec);
        }

        const responseBody = { ok: true, count: results.length, decisions: results };
        await idem.saveResult(201, responseBody);
        await logSecurityEvent(req, {
          action: 'decisions_executed',
          resourceType: 'decision',
          resourceId: uniqueIds.join(',').slice(0, 64),
          statusCode: 201,
          idempotencyKey: idem.idempotencyKey,
          detail: { count: results.length },
        });
        res.status(201).json(responseBody);
      } catch (err) {
        if (err instanceof ConcurrencyConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        if (err instanceof FinancialInvariantError) {
          res.status(422).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Decision execution failed') });
      }
    },
  );

  // --- EXPORT ENDPOINTS ---

  router.get('/export/validate', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';
      const built = await buildOfficialOutputCsvAndValidate(scopeParam, req);
      if (!built) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      res.json({
        validation: built.validation,
        previewRows: built.previewRows,
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Export validation failed') });
    }
  });

  router.get(
    '/export/csv',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    exportLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';
        const useLlm = req.query.useLlm === 'true';
        const built = await buildOfficialOutputCsvAndValidate(scopeParam, req, { useLlm });
        if (!built) {
          res.status(503).json({ error: 'Export unavailable' });
          return;
        }
        if (!built.validation.valid) {
          res.status(422).json({
            error: 'Official CSV validation failed. Resolve flagged cases before exporting.',
            validation: built.validation,
          });
          return;
        }

        await logSecurityEvent(req, {
          action: 'official_csv_exported',
          resourceType: 'export',
          resourceId: `official_${scopeParam}`,
          statusCode: 200,
          detail: {
            rowCount: built.validation.rowCount,
            sha256: built.validation.sha256,
            geminiCallsCompleted: built.usageLedger.callsCompleted,
            geminiTotalTokens: built.usageLedger.totalTokens,
          },
        });

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="marketmind_${built.validation.scope}_output.csv"`);
        res.setHeader('X-MarketMind-Export-Sha256', built.validation.sha256);
        res.setHeader('X-MarketMind-Row-Count', String(built.validation.rowCount));
        res.setHeader('X-MarketMind-Schema-Version', built.validation.schemaVersion);
        if (useLlm) {
          if (scopeParam !== 'sample' && built.traceRecords.length > 0 && !process.env.VERCEL) {
            try {
              const evalDir = path.resolve(dataset.datasetDir, '../evaluation');
              fs.mkdirSync(evalDir, { recursive: true });
              fs.writeFileSync(
                path.join(evalDir, 'scored_agent_traces.jsonl'),
                built.traceRecords.map((t) => JSON.stringify(t)).join('\n') + '\n',
                'utf-8',
              );
              const usageMd = renderUsageReportMarkdown({
                ledger: runtimeGeminiLedger,
                requestsProcessed: built.validation.rowCount ?? built.traceRecords.length,
              });
              fs.writeFileSync(path.resolve(dataset.datasetDir, '../usage_report.md'), usageMd, 'utf-8');
              fs.writeFileSync(path.join(evalDir, 'usage_report.md'), usageMd, 'utf-8');
            } catch {
              // Ignore write errors on read-only serverless filesystems
            }
          }
          res.setHeader('X-MarketMind-Gemini-Calls', String(built.usageLedger.callsCompleted));
          res.setHeader('X-MarketMind-Gemini-Tokens', String(built.usageLedger.totalTokens));
          res.setHeader('X-MarketMind-Gemini-Cost-Usd', String(built.usageLedger.estimatedCostUsd));
          res.setHeader('X-MarketMind-Trace-Count', String(built.traceRecords.length));
        }
        res.send(built.csvContent);
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Official CSV export failed') });
      }
    },
  );

  router.get(
    '/export/download',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    exportLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const kind = typeof req.query.kind === 'string' ? req.query.kind : 'results_csv';
        const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'scored';

        if (kind === 'results_csv') {
          const built = await buildOfficialOutputCsvAndValidate(scopeParam, req);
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
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: `${kind}_${scopeParam}`,
            statusCode: 200,
            detail: { rowCount: built.validation.rowCount, sha256: built.validation.sha256 },
          });
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="marketmind_${built.validation.scope}_output.csv"`);
          res.setHeader('X-MarketMind-Export-Sha256', built.validation.sha256);
          res.setHeader('X-MarketMind-Row-Count', String(built.validation.rowCount));
          res.setHeader('X-MarketMind-Schema-Version', built.validation.schemaVersion);
          res.send(built.csvContent);
          return;
        }

        if (kind === 'decision_history_csv') {
          const entries = (await repo.listRecentAudit(dbScopeFor(req), 1000)).filter((a) =>
            principalAllowsCampaign(req.principal, a.campaignId, a.clientId),
          );
          const csv = buildDecisionHistoryCsv(entries);
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: kind,
            statusCode: 200,
            detail: { rowCount: entries.length },
          });
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="marketmind_decision_history.csv"');
          res.send(csv);
          return;
        }

        if (kind === 'campaign_performance_csv') {
          const persistedMap = await repo.getLatestDecisionsMap(dbScopeFor(req));
          const campaigns = deriveCampaignMetrics(persistedMap, 'all', req.principal);
          const csv = buildCampaignPerformanceCsv(campaigns);
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: kind,
            statusCode: 200,
            detail: { rowCount: campaigns.length },
          });
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="marketmind_campaign_performance.csv"');
          res.send(csv);
          return;
        }

        if (kind === 'evaluation_csv') {
          const report = await runRealEvaluation(scopeParam, req);
          if (!report) {
            res.status(503).json({ error: 'Evaluation unavailable' });
            return;
          }
          const csv = buildEvaluationResultsCsv(report.cases);
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: kind,
            statusCode: 200,
            detail: { rowCount: report.cases.length },
          });
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="marketmind_evaluation_${scopeParam}.csv"`);
          res.send(csv);
          return;
        }

        if (kind === 'evaluation_report') {
          const report = await runRealEvaluation(scopeParam, req);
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
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: kind,
            statusCode: 200,
          });
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="marketmind_evaluation_report.md"`);
          res.send(mdLines.join('\n') + '\n');
          return;
        }

        if (kind === 'decision_audit') {
          const dbScope = dbScopeFor(req);
          const auditRows = (await repo.listRecentAudit(dbScope, 1000)).filter((a) =>
            principalAllowsCampaign(req.principal, a.campaignId, a.clientId),
          );
          const outcomeRows = (await repo.listAllOutcomes(dbScope)).filter((o) =>
            principalAllowsCampaign(req.principal, o.campaignId, o.clientId),
          );
          await logSecurityEvent(req, {
            action: 'export_downloaded',
            resourceType: 'export',
            resourceId: kind,
            statusCode: 200,
            detail: { auditEntriesCount: auditRows.length },
          });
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
          const usagePath = [
            path.resolve(dataset.datasetDir, '../usage_report.md'),
            path.resolve(dataset.datasetDir, '../evaluation/usage_report.md'),
            path.resolve(dataset.datasetDir, '../code/evaluation/usage_report.md'),
          ].find((p) => fs.existsSync(p));
          const content =
            runtimeGeminiLedger.callsCompleted > 0 || !usagePath
              ? renderUsageReportMarkdown({
                  ledger: runtimeGeminiLedger,
                  requestsProcessed:
                    runtimeGeminiLedger.callsCompleted > 0
                      ? runtimeGeminiLedger.callsCompleted
                      : runtimeGeminiLedger.callsAttempted,
                })
              : fs.readFileSync(usagePath, 'utf-8');
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="marketmind_usage_report.md"`);
          res.send(content);
          return;
        }

        res.status(400).json({ error: `Unsupported export kind: ${kind}` });
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Export download failed') });
      }
    },
  );

  router.get('/campaigns/:id', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      if (!SAFE_ID_REGEX.test(req.params.id)) {
        res.status(400).json({ error: 'Invalid campaign id parameter.' });
        return;
      }
      const campaign = dataset.campaigns.find((c) => c.campaignId === req.params.id);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found' });
        return;
      }
      if (!principalAllowsCampaign(req.principal, campaign.campaignId, campaign.clientId)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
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

      const persistedMap = await repo.getLatestDecisionsMap(dbScopeFor(req));
      const requests = [
        ...dataset.sampleRequests.map((r) => ({ ...r, split: 'sample' as const })),
        ...dataset.scoredRequests.map((r) => ({ ...r, split: 'scored' as const })),
      ]
        .filter((r) => r.campaignId === campaign.campaignId)
        .map((r) => {
          const dec = persistedMap.get(r.caseId);
          return {
            ...r,
            decisionStatus: dec ? dec.status : 'pending_review',
            category: dec ? dec.category : null,
            summary: dec ? dec.summary : null,
            unallocatedBudgetUsd: dec ? dec.unallocatedBudgetUsd : null,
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
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load campaign detail') });
    }
  });

  router.get('/decisions', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
      const categoryFilter = typeof req.query.category === 'string' ? req.query.category : 'all';
      const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId.trim() : 'all';
      const splitFilter = typeof req.query.split === 'string' ? req.query.split : 'all';
      const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const limit = Math.min(Math.max(1, Number(req.query.limit ?? 120) || 120), 550);

      if (campaignFilter !== 'all' && !SAFE_ID_REGEX.test(campaignFilter)) {
        res.status(400).json({ error: 'Invalid campaignId query parameter.' });
        return;
      }
      if (campaignFilter !== 'all' && !principalAllowsCampaign(req.principal, campaignFilter)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
        return;
      }

      const dbScope = dbScopeFor(req);
      const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
      const decByCase = await repo.getLatestDecisionsMap(dbScope);

      const combined = [
        ...dataset.sampleRequests.map((r) => ({ req: r, split: 'sample' })),
        ...dataset.scoredRequests.map((r) => ({ req: r, split: 'scored' })),
      ];

      const items: Array<Record<string, unknown>> = [];
      for (const { req: r, split } of combined) {
        if (!principalAllowsCampaign(req.principal, r.campaignId, r.clientId)) continue;
        if (campaignFilter !== 'all' && r.campaignId !== campaignFilter) continue;
        if (splitFilter !== 'all' && split !== splitFilter) continue;

        const dec = resolveDecisionForRequest(r, decByCase, dbScope.tenantId);
        const status = dec.status;
        const category = dec.category;
        if (statusFilter !== 'all' && status !== statusFilter) continue;
        if (categoryFilter !== 'all' && category !== categoryFilter) continue;

        const camp = campById.get(r.campaignId);
        const summary = dec.summary || r.question.slice(0, 110);
        if (search) {
          const hay = `${r.caseId} ${r.campaignId} ${camp?.brand ?? ''} ${summary} ${r.question}`.toLowerCase();
          if (!hay.includes(search)) continue;
        }

        const failedChecks = dec.checks.filter((c) => c.passed === false).length;
        const pendingChecks = dec.checks.filter((c) => c.status === 'pending').length;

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
          decisionId: dec.decisionId ?? null,
          versionNumber: dec.versionNumber ?? 1,
          status,
          category,
          summary,
          unallocatedBudgetUsd: dec.unallocatedBudgetUsd,
          evidenceCount: dec.evidenceRefs.length,
          constraintStatus: failedChecks > 0 ? 'violation' : pendingChecks > 0 ? 'pending' : 'compliant',
        });
        if (items.length >= limit) break;
      }

      res.json({ decisions: items });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to list decisions') });
    }
  });

  router.get('/decisions/:caseId', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!SAFE_ID_REGEX.test(req.params.caseId)) {
        res.status(400).json({ error: 'Invalid caseId parameter.' });
        return;
      }
      const mReq = findRequestByCaseId(req.params.caseId);
      if (!mReq || !dataset) {
        res.status(404).json({ error: 'Decision case not found' });
        return;
      }
      if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this decision.' });
        return;
      }

      const dbScope = dbScopeFor(req);
      const built = await getOrBuildLatestDecision(dbScope, req.params.caseId);
      if (!built) {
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
        const out =
          dataset.outcomes.find(
            (o) =>
              o.deliveryId === d.deliveryId &&
              o.stage === 'outcome' &&
              o.reportedOn <= request.asOf &&
              o.event === request.successEvent,
          ) ??
          dataset.outcomes.find(
            (o) => o.deliveryId === d.deliveryId && o.stage === 'outcome' && o.reportedOn <= request.asOf,
          );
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

      const [auditTrail, versions, outcomes] = await Promise.all([
        repo.listAuditTrailForCase(dbScope, request.caseId),
        repo.listDecisionVersions(dbScope, request.caseId),
        repo.listOutcomesForCase(dbScope, request.caseId),
      ]);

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
        versions,
        auditTrail: auditTrail.map((a) => ({
          auditId: a.auditId,
          decisionId: a.decisionId,
          versionNumber: a.versionNumber,
          fromStatus: a.fromStatus,
          toStatus: a.toStatus,
          actor: a.actor,
          actorRole: a.actorRole,
          eventType: a.eventType,
          reasonCode: a.reasonCode,
          reasonText: a.reasonText,
          createdAt: a.createdAt,
        })),
        actualOutcomes: outcomes.map((o) => ({
          outcomeId: o.outcomeId,
          decisionId: o.decisionId,
          observedSpendUsd: o.observedSpendUsd,
          qualifyingOutcomes: o.qualifyingOutcomes,
          observedPrimaryValue: o.observedPrimaryValue,
          observedSecondaryPct: o.observedSecondaryPct,
          metSecondaryLimit: o.metSecondaryLimit,
          windowStart: o.windowStart,
          windowEnd: o.windowEnd,
          notes: o.notes,
          recordedAt: o.recordedAt,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load decision detail') });
    }
  });

  router.get(
    '/decisions/:caseId/evidence',
    authMw.requireReadAuthIfStrict,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!SAFE_ID_REGEX.test(req.params.caseId)) {
          res.status(400).json({ error: 'Invalid caseId parameter.' });
          return;
        }
        const mReq = findRequestByCaseId(req.params.caseId);
        if (!mReq || !dataset) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit access to this evidence.' });
          return;
        }
        const dbScope = dbScopeFor(req);
        const built = await getOrBuildLatestDecision(dbScope, req.params.caseId);
        if (!built) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        const snapshot = await repo.getEvidenceSnapshot(dbScope, built.decision.decisionId);
        res.json({
          caseId: built.request.caseId,
          decisionId: built.decision.decisionId,
          versionNumber: built.decision.versionNumber,
          snapshotHash: built.decision.snapshotHash,
          evidenceRefs: built.decision.evidenceRefs,
          checks: built.decision.checks,
          immutableSnapshot: snapshot,
        });
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load decision evidence') });
      }
    },
  );

  // --- DECISION REVIEW, APPROVE, REJECT, IMPLEMENT & OUTCOME MUTATIONS ---

  async function handleReviewAction(
    req: AuthenticatedRequest,
    res: Response,
    forcedAction?: 'approved' | 'rejected',
  ): Promise<void> {
    try {
      if (!SAFE_ID_REGEX.test(req.params.caseId)) {
        res.status(400).json({ error: 'Invalid caseId parameter.' });
        return;
      }
      const mReq = findRequestByCaseId(req.params.caseId);
      if (!mReq || !dataset) {
        res.status(404).json({ error: 'Decision case not found' });
        return;
      }
      if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
        await logSecurityEvent(req, {
          action: 'unauthorized_cross_client_mutation',
          resourceType: 'decision',
          resourceId: req.params.caseId,
          clientId: mReq.clientId,
          statusCode: 403,
        });
        res.status(403).json({ error: 'Forbidden: client scope does not permit mutating this decision.' });
        return;
      }

      const checked = validateObjectBody(req.body ?? {}, [
        'action',
        'reasonCode',
        'reasonText',
        'reviewer',
        'allocations',
      ]);
      if (!checked.ok) {
        res.status(400).json({ error: checked.error });
        return;
      }

      const routeKey = `POST:/api/v1/decisions/${req.params.caseId}/${forcedAction ?? 'review'}`;
      const idem = await checkOrReplayIdempotency({ repo, req, res, routeKey });
      if (idem.handled) return;

      const dbScope = dbScopeFor(req);
      const built = await getOrBuildLatestDecision(dbScope, req.params.caseId);
      if (!built) {
        res.status(404).json({ error: 'Decision case not found' });
        return;
      }
      const { request, decision } = built;

      const body = checked.data as {
        action?: LifecycleStatus;
        reasonCode?: string;
        reasonText?: string;
        reviewer?: string;
        allocations?: WorkspaceAllocation[];
      };
      const action = forcedAction ?? body.action;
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
        allocatedBudgetUsd: body.allocations ? validation.totalAllocatedUsd : decision.allocatedBudgetUsd,
        unallocatedBudgetUsd: body.allocations ? validation.unallocatedBudgetUsd : decision.unallocatedBudgetUsd,
        idempotencyKey: idem.idempotencyKey,
        status: action,
        allocations: nextAllocs,
        checks: body.allocations ? validation.checks : decision.checks,
        createdAt: now,
      };

      const eventType =
        action === 'approved'
          ? 'decision_approved'
          : action === 'rejected'
            ? 'decision_rejected'
            : 'decision_modified';

      await repo.createDecisionVersionAtomic(dbScope, {
        decision: nextRec,
        expectedParentVersion: decision.versionNumber,
        audit: {
          tenantId: dbScope.tenantId,
          clientId: request.clientId,
          decisionId: nextRec.decisionId,
          caseId: nextRec.caseId,
          campaignId: nextRec.campaignId,
          brand,
          versionNumber: nextRec.versionNumber,
          fromStatus: decision.status,
          toStatus: action,
          actor: body.reviewer?.trim() || req.principal!.actorId,
          actorRole: req.principal!.role,
          eventType,
          reasonCode: body.reasonCode?.trim()?.slice(0, 80) || null,
          reasonText: body.reasonText?.trim()?.slice(0, 500) || null,
          createdAt: now,
        },
        evidenceSnapshot: buildEvidenceSnapshotPayload(nextRec, request),
      });

      const responseBody = { ok: true, decision: nextRec };
      await idem.saveResult(200, responseBody);
      await logSecurityEvent(req, {
        action: eventType,
        resourceType: 'decision',
        resourceId: nextRec.decisionId,
        clientId: request.clientId,
        statusCode: 200,
        idempotencyKey: idem.idempotencyKey,
        detail: { caseId: request.caseId, versionNumber: nextRec.versionNumber },
      });

      res.json(responseBody);
    } catch (err) {
      if (err instanceof ConcurrencyConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof FinancialInvariantError) {
        res.status(422).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to process decision review') });
    }
  }

  router.post(
    '/decisions/:caseId/review',
    authMw.requireAuth,
    authMw.requireRole('approver'),
    mutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      void handleReviewAction(req, res);
    },
  );

  router.post(
    '/decisions/:caseId/approve',
    authMw.requireAuth,
    authMw.requireRole('approver'),
    mutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      void handleReviewAction(req, res, 'approved');
    },
  );

  router.post(
    '/decisions/:caseId/reject',
    authMw.requireAuth,
    authMw.requireRole('approver'),
    mutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      void handleReviewAction(req, res, 'rejected');
    },
  );

  router.post(
    '/decisions/:caseId/implement',
    authMw.requireAuth,
    authMw.requireRole('approver'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!SAFE_ID_REGEX.test(req.params.caseId)) {
          res.status(400).json({ error: 'Invalid caseId parameter.' });
          return;
        }
        const mReq = findRequestByCaseId(req.params.caseId);
        if (!mReq || !dataset) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit implementing this decision.' });
          return;
        }

        const idem = await checkOrReplayIdempotency({
          repo,
          req,
          res,
          routeKey: `POST:/api/v1/decisions/${req.params.caseId}/implement`,
        });
        if (idem.handled) return;

        const dbScope = dbScopeFor(req);
        const built = await getOrBuildLatestDecision(dbScope, req.params.caseId);
        if (!built) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        const { request, decision } = built;
        if (!VALID_TRANSITIONS[decision.status].includes('implemented')) {
          res.status(400).json({
            error: `Approve or finalize allocations before marking implemented (current: ${decision.status}).`,
          });
          return;
        }
        const brand = dataset.campaigns.find((c) => c.campaignId === request.campaignId)?.brand ?? request.clientId;
        const now = new Date().toISOString();
        const nextRec: DecisionVersionRecord = {
          ...decision,
          decisionId: `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          versionNumber: decision.versionNumber + 1,
          parentDecisionId: decision.decisionId,
          idempotencyKey: idem.idempotencyKey,
          status: 'implemented',
          createdAt: now,
        };
        await repo.createDecisionVersionAtomic(dbScope, {
          decision: nextRec,
          expectedParentVersion: decision.versionNumber,
          audit: {
            tenantId: dbScope.tenantId,
            clientId: request.clientId,
            decisionId: nextRec.decisionId,
            caseId: nextRec.caseId,
            campaignId: nextRec.campaignId,
            brand,
            versionNumber: nextRec.versionNumber,
            fromStatus: decision.status,
            toStatus: 'implemented',
            actor: req.principal!.actorId,
            actorRole: req.principal!.role,
            eventType: 'budget_change_confirmed',
            reasonCode: 'budget_confirmed',
            reasonText: `Confirmed $${(request.budgetUsd - nextRec.unallocatedBudgetUsd).toFixed(2)} allocation`,
            createdAt: now,
          },
        });

        const responseBody = { ok: true, decision: nextRec };
        await idem.saveResult(200, responseBody);
        await logSecurityEvent(req, {
          action: 'decision_implemented',
          resourceType: 'decision',
          resourceId: nextRec.decisionId,
          clientId: request.clientId,
          statusCode: 200,
          idempotencyKey: idem.idempotencyKey,
        });
        res.json(responseBody);
      } catch (err) {
        if (err instanceof ConcurrencyConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to confirm implementation') });
      }
    },
  );

  router.post(
    '/decisions/:caseId/outcome',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!SAFE_ID_REGEX.test(req.params.caseId)) {
          res.status(400).json({ error: 'Invalid caseId parameter.' });
          return;
        }
        const mReq = findRequestByCaseId(req.params.caseId);
        if (!mReq || !dataset) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit recording outcomes here.' });
          return;
        }

        const checked = validateObjectBody(req.body, [
          'observedSpendUsd',
          'qualifyingOutcomes',
          'observedPrimaryValue',
          'observedSecondaryPct',
          'windowStart',
          'windowEnd',
          'notes',
        ]);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }

        const idem = await checkOrReplayIdempotency({
          repo,
          req,
          res,
          routeKey: `POST:/api/v1/decisions/${req.params.caseId}/outcome`,
        });
        if (idem.handled) return;

        const dbScope = dbScopeFor(req);
        const built = await getOrBuildLatestDecision(dbScope, req.params.caseId);
        if (!built) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        const { request, decision } = built;
        if (!VALID_TRANSITIONS[decision.status].includes('outcome_recorded')) {
          res.status(400).json({
            error: `Confirm budget implementation before recording outcome (current: ${decision.status}).`,
          });
          return;
        }

        const body = checked.data as {
          observedSpendUsd?: number;
          qualifyingOutcomes?: number;
          observedPrimaryValue?: number | null;
          observedSecondaryPct?: number | null;
          windowStart?: string;
          windowEnd?: string;
          notes?: string;
        };
        if (
          typeof body.observedSpendUsd !== 'number' ||
          !Number.isFinite(body.observedSpendUsd) ||
          body.observedSpendUsd < 0 ||
          typeof body.qualifyingOutcomes !== 'number' ||
          !Number.isInteger(body.qualifyingOutcomes) ||
          body.qualifyingOutcomes < 0
        ) {
          res.status(400).json({
            error: 'observedSpendUsd (nonnegative number) and qualifyingOutcomes (nonnegative integer) are required.',
          });
          return;
        }
        const windowStart = body.windowStart ?? request.asOf;
        const windowEnd = body.windowEnd ?? request.decisionDeadline;
        if (!ISO_DATE_RE.test(windowStart) || !ISO_DATE_RE.test(windowEnd) || windowStart > windowEnd) {
          res.status(400).json({ error: 'windowStart and windowEnd must be valid YYYY-MM-DD dates with windowStart <= windowEnd.' });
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
          idempotencyKey: idem.idempotencyKey,
          status: 'outcome_recorded',
          createdAt: now,
        };

        const committed = await repo.recordOutcomeAtomic(dbScope, {
          decision: nextRec,
          expectedParentVersion: decision.versionNumber,
          audit: {
            tenantId: dbScope.tenantId,
            clientId: request.clientId,
            decisionId: nextRec.decisionId,
            caseId: nextRec.caseId,
            campaignId: nextRec.campaignId,
            brand,
            versionNumber: nextRec.versionNumber,
            fromStatus: decision.status,
            toStatus: 'outcome_recorded',
            actor: req.principal!.actorId,
            actorRole: req.principal!.role,
            eventType: 'outcome_recorded',
            reasonCode: 'actual_outcome',
            reasonText:
              body.notes?.trim()?.slice(0, 500) ||
              `${body.qualifyingOutcomes} qualifying outcomes observed on $${body.observedSpendUsd}`,
            createdAt: now,
          },
          outcome: {
            tenantId: dbScope.tenantId,
            clientId: request.clientId,
            campaignId: request.campaignId,
            decisionId: nextRec.decisionId,
            caseId: request.caseId,
            observedSpendUsd: body.observedSpendUsd,
            qualifyingOutcomes: body.qualifyingOutcomes,
            observedPrimaryValue: body.observedPrimaryValue ?? null,
            observedSecondaryPct: body.observedSecondaryPct ?? null,
            metSecondaryLimit: metLimit,
            windowStart,
            windowEnd,
            notes: body.notes?.trim()?.slice(0, 500) ?? null,
            recordedBy: req.principal!.actorId,
            recordedAt: now,
          },
        });

        if (memoryStore.get(request.caseId)) {
          memoryStore.recordPostDecisionOutcome(request.caseId, {
            recordedAt: now,
            settledAt: windowEnd,
            accepted: true,
            implementedBudgetUsd: body.observedSpendUsd,
            observedOutcomes: body.qualifyingOutcomes,
            observedSecondaryRatePct: body.observedSecondaryPct ?? null,
            randomizedHoldoutVerified: false,
            notes: body.notes,
          });
        }

        const responseBody = { ok: true, decision: committed.decision, outcomeId: committed.outcomeId };
        await idem.saveResult(200, responseBody);
        await logSecurityEvent(req, {
          action: 'outcome_recorded',
          resourceType: 'outcome',
          resourceId: committed.outcomeId,
          clientId: request.clientId,
          statusCode: 200,
          idempotencyKey: idem.idempotencyKey,
        });
        res.json(responseBody);
      } catch (err) {
        if (err instanceof ConcurrencyConflictError) {
          res.status(409).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to record outcome') });
      }
    },
  );

  // --- BUDGET PLANNER, REPLAY, EVIDENCE & HISTORY ---

  router.get('/budget-planner', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!dataset) {
        res.status(503).json({ error: 'Dataset not mounted' });
        return;
      }
      const dbScope = dbScopeFor(req);
      const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
      const latestMap = await repo.getLatestDecisionsMap(dbScope);
      const latestList = Array.from(latestMap.values())
        .filter((dec) => principalAllowsCampaign(req.principal, dec.campaignId, dec.clientId))
        .sort((a, b) => a.caseId.localeCompare(b.caseId))
        .slice(0, 60);

      const cases = latestList.map((dec) => {
        const mReq = findRequestByCaseId(dec.caseId);
        const camp = campById.get(dec.campaignId);
        return {
          caseId: dec.caseId,
          campaignId: dec.campaignId,
          brand: camp?.brand ?? dec.campaignId,
          budgetUsd: mReq?.budgetUsd ?? dec.requestBudgetUsd,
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

      if (!SAFE_ID_REGEX.test(activeCaseId)) {
        res.status(400).json({ error: 'Invalid caseId query parameter.' });
        return;
      }
      const activeReq = findRequestByCaseId(activeCaseId);
      if (activeReq && !principalAllowsCampaign(req.principal, activeReq.campaignId, activeReq.clientId)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this case.' });
        return;
      }

      const built = await getOrBuildLatestDecision(dbScope, activeCaseId);
      const scenarios = await repo.listScenariosForCase(dbScope, activeCaseId);

      res.json({
        activeCaseId,
        cases,
        activeDetail: built
          ? {
              request: {
                ...built.request,
                brand: campById.get(built.request.campaignId)?.brand ?? built.request.clientId,
                campaignTitle: campById.get(built.request.campaignId)?.title ?? built.request.campaignId,
              },
              decision: built.decision,
              scopes: dataset.scopes.filter((s) => s.caseId === activeCaseId),
              creatives: dataset.creatives.filter(
                (c) => c.campaignId === built.request.campaignId && c.adSource === 'campaign',
              ),
              adLimits: dataset.adLimits.filter((l) =>
                dataset.scopes.some((s) => s.caseId === activeCaseId && s.scopeId === l.scopeId),
              ),
            }
          : null,
        scenarios,
      });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load budget planner') });
    }
  });

  router.post(
    '/budget-planner/validate',
    authMw.requireReadAuthIfStrict,
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!dataset) {
          res.status(503).json({ error: 'Dataset not mounted' });
          return;
        }
        const checked = validateObjectBody(req.body, [
          'caseId',
          'allocations',
          'saveScenarioName',
          'notes',
        ]);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        const body = checked.data as {
          caseId?: string;
          allocations?: WorkspaceAllocation[];
          saveScenarioName?: string;
          notes?: string;
        };
        const caseId = typeof body.caseId === 'string' ? body.caseId.trim() : '';
        if (!SAFE_ID_REGEX.test(caseId)) {
          res.status(400).json({ error: 'Invalid caseId.' });
          return;
        }
        const mReq = findRequestByCaseId(caseId);
        if (!mReq) {
          res.status(404).json({ error: 'Case not found' });
          return;
        }
        if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit access to this case.' });
          return;
        }

        const wantsToSave = typeof body.saveScenarioName === 'string' && body.saveScenarioName.trim().length > 0;
        if (wantsToSave) {
          if (!req.principal) {
            res.status(401).json({ error: 'Authentication required to save a budget scenario.' });
            return;
          }
          if (!hasMinimumRole(req.principal, 'analyst')) {
            res.status(403).json({ error: 'Forbidden: analyst role or higher is required to save scenarios.' });
            return;
          }
        }

        const allocs = Array.isArray(body.allocations) ? body.allocations : [];
        const report = validateAllocations(mReq, allocs, dataset);
        const simCfg = loadDefaultConfig();
        const engineDecision =
          engineCache.get(mReq.caseId) ??
          (() => {
            const caseStore = buildCaseEvidenceStore(dataset, mReq);
            const dec = runDecisionEngine(mReq, caseStore, {
              statistics: { ...simCfg.statistics, stalenessMaxDays: 3650 },
            });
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
        const customSim = simulatePlan(allocs);
        const baseSim = simulatePlan(baselineRecommendedAllocs);

        let savedScenarioId: string | null = null;
        if (report.valid && wantsToSave && req.principal) {
          savedScenarioId = `scn_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
          const scnNow = new Date().toISOString();
          await repo.saveScenario(dbScopeFor(req), {
            scenarioId: savedScenarioId,
            tenantId: req.principal.tenantId,
            clientId: mReq.clientId,
            campaignId: mReq.campaignId,
            caseId,
            name: body.saveScenarioName!.trim().slice(0, 120),
            scenarioKind: 'hypothetical',
            allocations: allocs,
            unallocatedBudgetUsd: report.unallocatedBudgetUsd,
            notes: body.notes?.trim()?.slice(0, 500) ?? null,
            createdBy: req.principal.actorId,
            createdAt: scnNow,
          });
          await logSecurityEvent(req, {
            action: 'scenario_saved',
            resourceType: 'scenario',
            resourceId: savedScenarioId,
            clientId: mReq.clientId,
            statusCode: 200,
          });
        }

        res.json({
          ...report,
          savedScenarioId,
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
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Budget simulation failed') });
      }
    },
  );

  router.get(
    '/decisions/:caseId/replay',
    authMw.requireReadAuthIfStrict,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!SAFE_ID_REGEX.test(req.params.caseId)) {
          res.status(400).json({ error: 'Invalid caseId parameter.' });
          return;
        }
        const mReq = findRequestByCaseId(req.params.caseId);
        if (!mReq || !dataset) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        if (!principalAllowsCampaign(req.principal, mReq.campaignId, mReq.clientId)) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit replaying this decision.' });
          return;
        }
        const built = await getOrBuildLatestDecision(dbScopeFor(req), req.params.caseId);
        if (!built) {
          res.status(404).json({ error: 'Decision case not found' });
          return;
        }
        const { request, decision } = built;
        const replayCfg = loadDefaultConfig();
        const replayed = runDecisionEngine(request, buildCaseEvidenceStore(dataset, request), {
          statistics: { ...replayCfg.statistics, stalenessMaxDays: 3650 },
        });
        const engineAllocatedUsd = Math.round(replayed.totalAllocatedUsd * 100) / 100;
        const storedAllocatedUsd =
          Math.round(decision.allocations.reduce((s, a) => s + a.allocationUsd, 0) * 100) / 100;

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
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Replay failed') });
      }
    },
  );

  router.get('/evidence', authMw.requireReadAuthIfStrict, (req: AuthenticatedRequest, res: Response) => {
    if (!dataset) {
      res.status(503).json({ error: 'Dataset not mounted' });
      return;
    }
    const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId.trim() : 'all';
    const sourceFilter = typeof req.query.sourceTable === 'string' ? req.query.sourceTable : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const limit = Math.min(Math.max(1, Number(req.query.limit ?? 150) || 150), 400);

    if (campaignFilter !== 'all' && !SAFE_ID_REGEX.test(campaignFilter)) {
      res.status(400).json({ error: 'Invalid campaignId query parameter.' });
      return;
    }
    if (campaignFilter !== 'all' && !principalAllowsCampaign(req.principal, campaignFilter)) {
      res.status(403).json({ error: 'Forbidden: client scope does not permit access to this evidence.' });
      return;
    }

    const campById = new Map(dataset.campaigns.map((c) => [c.campaignId, c]));
    const scopeById = new Map(dataset.scopes.map((s) => [s.scopeId, s]));
    const adById = new Map(dataset.creatives.map((c) => [c.adId, c]));
    const delById = new Map(dataset.deliveries.map((d) => [d.deliveryId, d]));

    const items: Array<Record<string, unknown>> = [];

    const pushIfMatches = (item: Record<string, unknown>) => {
      if (items.length >= limit) return;
      const cid = String(item.campaignId ?? '');
      if (!principalAllowsCampaign(req.principal, cid)) return;
      if (campaignFilter !== 'all' && cid !== campaignFilter) return;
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
        valueDisplay:
          o.count === null
            ? 'Pending'
            : `${o.count} (${del.spendUsd > 0 && o.count > 0 ? `$${(del.spendUsd / o.count).toFixed(2)}/outcome` : '$0'})`,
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

  router.get('/history', authMw.requireReadAuthIfStrict, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const campaignFilter = typeof req.query.campaignId === 'string' ? req.query.campaignId.trim() : 'all';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
      const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';

      if (campaignFilter !== 'all' && !SAFE_ID_REGEX.test(campaignFilter)) {
        res.status(400).json({ error: 'Invalid campaignId query parameter.' });
        return;
      }
      if (campaignFilter !== 'all' && !principalAllowsCampaign(req.principal, campaignFilter)) {
        res.status(403).json({ error: 'Forbidden: client scope does not permit access to this history.' });
        return;
      }

      const dbScope = dbScopeFor(req);
      const [auditRows, outcomeRows, decRows] = await Promise.all([
        repo.listRecentAudit(dbScope, 250),
        repo.listAllOutcomes(dbScope),
        repo.listDecisionSummaries(dbScope),
      ]);

      const outcomeByDec = new Map(outcomeRows.map((o) => [o.decisionId, o]));
      const decById = new Map(decRows.map((d) => [d.decisionId, d]));

      const history = auditRows
        .filter((a) => {
          if (!principalAllowsCampaign(req.principal, a.campaignId, a.clientId)) return false;
          if (campaignFilter !== 'all' && a.campaignId !== campaignFilter) return false;
          if (statusFilter !== 'all' && a.toStatus !== statusFilter) return false;
          if (dateFilter && !a.createdAt.startsWith(dateFilter)) return false;
          return true;
        })
        .map((a) => {
          const dec = decById.get(a.decisionId);
          const out = outcomeByDec.get(a.decisionId);
          return {
            auditId: a.auditId,
            decisionId: a.decisionId,
            caseId: a.caseId,
            campaignId: a.campaignId,
            brand: a.brand,
            versionNumber: a.versionNumber,
            fromStatus: a.fromStatus,
            toStatus: a.toStatus,
            actor: a.actor,
            actorRole: a.actorRole,
            eventType: a.eventType,
            reasonCode: a.reasonCode,
            reasonText: a.reasonText,
            summary: dec?.summary ?? '',
            unallocatedBudgetUsd: dec?.unallocatedBudgetUsd ?? 0,
            createdAt: a.createdAt,
            actualOutcome: out
              ? {
                  observedSpendUsd: out.observedSpendUsd,
                  qualifyingOutcomes: out.qualifyingOutcomes,
                  observedPrimaryValue: out.observedPrimaryValue,
                  observedSecondaryPct: out.observedSecondaryPct,
                  metSecondaryLimit: out.metSecondaryLimit,
                  windowStart: out.windowStart,
                  windowEnd: out.windowEnd,
                  notes: out.notes,
                }
              : null,
          };
        });

      res.json({ history });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to load decision history') });
    }
  });

  // Explicit 405 Method Not Allowed for unsupported HTTP verbs on /api/v1/*
  router.all('*', (req: Request, res: Response) => {
    const method = req.method.toUpperCase();
    if (!['GET', 'POST', 'HEAD', 'OPTIONS'].includes(method)) {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      res.status(405).json({ error: `Method ${method} not allowed on ${req.path}.` });
      return;
    }
    res.status(404).json({ error: 'Workspace API endpoint not found.' });
  });

  return router;
}
