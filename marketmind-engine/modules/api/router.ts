import express, { Request, Response, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  EvidenceStore,
  PostDecisionOutcomeRecord,
  RawMarketingRequestRow,
  StructuredDecision,
} from '../domain/types';
import {
  generateDataInventoryReport,
  loadRequestsFromCsvFile,
  validateAndParseRequest,
} from '../ingestion/requestParser';
import {
  createEmptyEvidenceStore,
  loadEvidenceStore,
  resolveSafeWorkspacePath,
} from '../ingestion/evidenceLoader';
import { loadDefaultConfig, runDecisionEngine } from '../decision/engine';
import { evaluateBenchmarkDecisions, FullEvaluationReport } from '../evaluation/evaluator';
import { AblationStudyReport, runControlledAblationStudy } from '../evaluation/ablationRunner';
import { DecisionMemoryStore } from '../memory/decisionMemory';
import { exportDecisionsToCsvFile } from '../export/csvExporter';
import { ValidatedEnvironmentConfig, validateEnvironmentConfig } from '../storage/envConfig';
import {
  AuthenticatedRequest,
  MarketMindAuthService,
  canAccessCampaignOrClient,
  createAuthMiddlewares,
} from '../security/auth';
import {
  SAFE_ID_REGEX,
  createRateLimiter,
  sanitizeErrorMessage,
  validateObjectBody,
} from '../security/httpSecurity';

const DEFAULT_REQUESTS_CSV = 'public/assets/aistudio/marketing_requests_d45e308c.csv';

export interface EngineRuntimeState {
  decisionStore: Map<string, StructuredDecision>;
  memoryStore: DecisionMemoryStore;
  lastEvaluation: FullEvaluationReport | null;
  lastAblation: AblationStudyReport | null;
  lastRunAt: string | null;
}

export interface EngineRouterOptions {
  authService?: MarketMindAuthService;
  envConfig?: ValidatedEnvironmentConfig;
}

export function createMarketMindRouter(
  workspaceRoot = process.cwd(),
  sharedMemoryStore?: DecisionMemoryStore,
  options?: EngineRouterOptions,
): Router {
  const router = express.Router();
  const envConfig = options?.envConfig ?? validateEnvironmentConfig(workspaceRoot);
  const authService = options?.authService ?? new MarketMindAuthService(envConfig);
  const authMw = createAuthMiddlewares(authService, {
    requireAuthForReads: envConfig.requireAuthForReads,
  });
  const mutationLimiter = createRateLimiter({
    name: 'engine_mutations',
    windowMs: envConfig.rateLimitWindowMs,
    maxRequests: envConfig.rateLimitMaxMutations,
  });

  const state: EngineRuntimeState = {
    decisionStore: new Map<string, StructuredDecision>(),
    memoryStore: sharedMemoryStore ?? new DecisionMemoryStore(),
    lastEvaluation: null,
    lastAblation: null,
    lastRunAt: null,
  };

  router.use(authMw.parseCredentials);

  router.get('/health', (_req: Request, res: Response) => {
    const config = loadDefaultConfig();
    const defaultCsvAbs = path.resolve(workspaceRoot, DEFAULT_REQUESTS_CSV);
    res.json({
      status: 'ok',
      engine: 'MarketMind Intelligence Engine',
      engineVersion: config.engineVersion,
      modelVersion: config.modelVersion,
      optimizerVersion: config.optimizerVersion,
      defaultDatasetAvailable: fs.existsSync(defaultCsvAbs),
      storedDecisionsCount: state.decisionStore.size,
      memoryLedgerCount: state.memoryStore.listAll().length,
      lastBenchmarkRunAt: state.lastRunAt,
    });
  });

  router.get('/inventory', authMw.requireReadAuthIfStrict, (_req: Request, res: Response) => {
    try {
      const defaultCsvAbs = resolveSafeWorkspacePath(workspaceRoot, DEFAULT_REQUESTS_CSV);
      const report = generateDataInventoryReport(defaultCsvAbs, createEmptyEvidenceStore());
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Inventory generation failed') });
    }
  });

  router.post(
    '/decision',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body as Record<string, unknown> | undefined;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          res.status(400).json({ error: 'Request body must be a JSON object.' });
          return;
        }

        const rawInput = (body.request && typeof body.request === 'object'
          ? body.request
          : body) as Record<string, unknown>;

        const rawRow: RawMarketingRequestRow = {
          case_id: String(rawInput.case_id ?? rawInput.caseId ?? ''),
          campaign_id: String(rawInput.campaign_id ?? rawInput.campaignId ?? ''),
          question: String(rawInput.question ?? ''),
          as_of: String(rawInput.as_of ?? rawInput.asOf ?? ''),
          decision_deadline: String(rawInput.decision_deadline ?? rawInput.decisionDeadline ?? ''),
          budget_usd: String(rawInput.budget_usd ?? rawInput.budgetUsd ?? ''),
          objective: String(rawInput.objective ?? ''),
          success_event: String(rawInput.success_event ?? rawInput.successEvent ?? ''),
          outcome_value_usd:
            rawInput.outcome_value_usd !== undefined && rawInput.outcome_value_usd !== null
              ? String(rawInput.outcome_value_usd)
              : rawInput.outcomeValueUsd !== undefined && rawInput.outcomeValueUsd !== null
                ? String(rawInput.outcomeValueUsd)
                : '',
          incentive_cost_usd:
            rawInput.incentive_cost_usd !== undefined && rawInput.incentive_cost_usd !== null
              ? String(rawInput.incentive_cost_usd)
              : rawInput.incentiveCostUsd !== undefined && rawInput.incentiveCostUsd !== null
                ? String(rawInput.incentiveCostUsd)
                : '',
          secondary_metric: String(rawInput.secondary_metric ?? rawInput.secondaryMetric ?? ''),
          secondary_operator: String(rawInput.secondary_operator ?? rawInput.secondaryOperator ?? ''),
          secondary_limit_pct: String(rawInput.secondary_limit_pct ?? rawInput.secondaryLimitPct ?? ''),
        };

        const parsedRequest = validateAndParseRequest(rawRow);
        if (!SAFE_ID_REGEX.test(parsedRequest.caseId)) {
          res.status(400).json({ error: 'case_id must match /^[A-Za-z0-9_-]{1,64}$/.' });
          return;
        }
        if (
          req.principal &&
          !canAccessCampaignOrClient(req.principal, {
            campaignId: parsedRequest.campaignId,
            clientId: parsedRequest.clientId,
          })
        ) {
          res.status(403).json({ error: 'Forbidden: client scope does not permit access to this campaign.' });
          return;
        }

        let evidenceStore: EvidenceStore = createEmptyEvidenceStore();
        if (body.evidence && typeof body.evidence === 'object' && !Array.isArray(body.evidence)) {
          const ev = body.evidence as Partial<EvidenceStore>;
          evidenceStore = {
            sourceName: typeof ev.sourceName === 'string' ? ev.sourceName : 'inline_api_evidence',
            briefs: Array.isArray(ev.briefs) ? ev.briefs : [],
            creatives: Array.isArray(ev.creatives) ? ev.creatives : [],
            performance: Array.isArray(ev.performance) ? ev.performance : [],
          };
        }

        const decision = runDecisionEngine(parsedRequest, evidenceStore);
        state.decisionStore.set(decision.caseId, decision);
        state.memoryStore.recordDecision(decision);
        res.status(200).json(decision);
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Invalid decision request') });
      }
    },
  );

  router.post(
    '/benchmark/run',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const checked = validateObjectBody(req.body ?? {}, [
          'inputPath',
          'evidencePath',
          'outputPath',
          'limit',
        ]);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        const body = checked.data as {
          inputPath?: string;
          evidencePath?: string;
          outputPath?: string;
          limit?: number;
        };

        const inputRel =
          typeof body.inputPath === 'string' && body.inputPath.trim()
            ? body.inputPath.trim()
            : DEFAULT_REQUESTS_CSV;
        const safeInputPath = resolveSafeWorkspacePath(workspaceRoot, inputRel);

        if (!fs.existsSync(safeInputPath)) {
          res.status(404).json({ error: 'Input requests CSV not found.' });
          return;
        }

        let evidenceStore: EvidenceStore = createEmptyEvidenceStore();
        if (typeof body.evidencePath === 'string' && body.evidencePath.trim()) {
          evidenceStore = await loadEvidenceStore(body.evidencePath.trim(), workspaceRoot);
        }

        const allRequests = loadRequestsFromCsvFile(safeInputPath);
        const limit =
          typeof body.limit === 'number' && Number.isInteger(body.limit) && body.limit > 0
            ? Math.min(body.limit, allRequests.length)
            : allRequests.length;
        const requests = allRequests.slice(0, limit);

        const started = Date.now();
        const decisions = requests.map((r) => runDecisionEngine(r, evidenceStore));
        const elapsedMs = Date.now() - started;

        for (const d of decisions) {
          state.decisionStore.set(d.caseId, d);
          state.memoryStore.recordDecision(d);
        }

        const evaluation = evaluateBenchmarkDecisions(requests, decisions);
        state.lastEvaluation = evaluation;
        state.lastRunAt = new Date().toISOString();

        let exportedCsvValidation = null;
        if (typeof body.outputPath === 'string' && body.outputPath.trim()) {
          const safeOut = resolveSafeWorkspacePath(workspaceRoot, body.outputPath.trim());
          fs.mkdirSync(path.dirname(safeOut), { recursive: true });
          exportedCsvValidation = exportDecisionsToCsvFile(decisions, safeOut);
        }

        res.status(200).json({
          executionSummary: {
            inputFile: inputRel,
            evidenceSource: evidenceStore.sourceName,
            casesProcessed: decisions.length,
            elapsedMs,
            completedAt: state.lastRunAt,
          },
          exportedCsvValidation,
          evaluation,
        });
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Benchmark execution failed') });
      }
    },
  );

  router.get('/benchmark/evaluation', authMw.requireReadAuthIfStrict, (_req: Request, res: Response) => {
    if (!state.lastEvaluation) {
      res.status(404).json({ error: 'No benchmark run recorded yet. POST /benchmark/run first.' });
      return;
    }
    res.json({
      lastRunAt: state.lastRunAt,
      evaluation: state.lastEvaluation,
    });
  });

  router.post(
    '/benchmark/ablation',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    (_req: Request, res: Response) => {
      try {
        const report = runControlledAblationStudy();
        state.lastAblation = report;
        res.status(200).json(report);
      } catch (err) {
        res.status(500).json({ error: sanitizeErrorMessage(err, 'Ablation study failed') });
      }
    },
  );

  router.get('/memory', authMw.requireReadAuthIfStrict, (req: AuthenticatedRequest, res: Response) => {
    const campaignId = typeof req.query.campaign_id === 'string' ? req.query.campaign_id.trim() : '';
    const asOf = typeof req.query.as_of === 'string' ? req.query.as_of.trim() : '';
    if (campaignId && !SAFE_ID_REGEX.test(campaignId)) {
      res.status(400).json({ error: 'Invalid campaign_id query parameter.' });
      return;
    }
    if (campaignId && req.principal && !canAccessCampaignOrClient(req.principal, { campaignId })) {
      res.status(403).json({ error: 'Forbidden: cannot access memory for another client campaign.' });
      return;
    }
    if (campaignId && asOf) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
        res.status(400).json({ error: 'as_of query parameter must be YYYY-MM-DD.' });
        return;
      }
      res.json({
        stats: state.memoryStore.getSummaryStats(),
        entries: state.memoryStore.queryPriorSettledDecisions(campaignId, asOf),
      });
      return;
    }
    const entries = state.memoryStore
      .listAll()
      .filter((e) => !req.principal || canAccessCampaignOrClient(req.principal, { campaignId: e.campaignId }));
    res.json({
      stats: state.memoryStore.getSummaryStats(),
      entries,
    });
  });

  router.post(
    '/memory/:case_id/outcome',
    authMw.requireAuth,
    authMw.requireRole('analyst'),
    mutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const caseId = req.params.case_id;
        if (!SAFE_ID_REGEX.test(caseId)) {
          res.status(400).json({ error: 'Invalid case_id parameter.' });
          return;
        }
        const existingEntry = state.memoryStore.get(caseId);
        if (
          existingEntry &&
          req.principal &&
          !canAccessCampaignOrClient(req.principal, { campaignId: existingEntry.campaignId })
        ) {
          res.status(403).json({ error: 'Forbidden: cannot record outcome for another client campaign.' });
          return;
        }
        const checked = validateObjectBody(req.body, [
          'accepted',
          'settledAt',
          'implementedBudgetUsd',
          'observedOutcomes',
          'observedSecondaryRatePct',
          'randomizedHoldoutVerified',
          'notes',
        ]);
        if (!checked.ok) {
          res.status(400).json({ error: checked.error });
          return;
        }
        const body = checked.data;
        if (typeof body.accepted !== 'boolean') {
          res.status(400).json({ error: 'Boolean field "accepted" is required.' });
          return;
        }
        if (typeof body.settledAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(body.settledAt)) {
          res.status(400).json({ error: 'ISO date field "settledAt" (YYYY-MM-DD) is required.' });
          return;
        }

        const outcome: PostDecisionOutcomeRecord = {
          recordedAt: new Date().toISOString(),
          settledAt: body.settledAt,
          accepted: body.accepted,
          implementedBudgetUsd: Number(body.implementedBudgetUsd),
          observedOutcomes: Number(body.observedOutcomes),
          observedSecondaryRatePct:
            body.observedSecondaryRatePct === null || body.observedSecondaryRatePct === undefined
              ? null
              : Number(body.observedSecondaryRatePct),
          randomizedHoldoutVerified: Boolean(body.randomizedHoldoutVerified),
          notes: typeof body.notes === 'string' ? body.notes.slice(0, 500) : undefined,
        };

        const updated = state.memoryStore.recordPostDecisionOutcome(caseId, outcome);
        res.status(200).json(updated);
      } catch (err) {
        const msg = sanitizeErrorMessage(err, 'Failed to record post-decision outcome');
        res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
      }
    },
  );

  router.get('/decision/:case_id', authMw.requireReadAuthIfStrict, (req: AuthenticatedRequest, res: Response) => {
    const caseId = req.params.case_id;
    if (!SAFE_ID_REGEX.test(caseId)) {
      res.status(400).json({ error: 'Invalid case_id parameter.' });
      return;
    }
    const stored = state.decisionStore.get(caseId);
    if (!stored) {
      res.status(404).json({
        error: `Decision for "${caseId}" not found in store. Submit POST /decision or POST /benchmark/run first.`,
      });
      return;
    }
    if (req.principal && !canAccessCampaignOrClient(req.principal, { campaignId: stored.campaignId })) {
      res.status(403).json({ error: 'Forbidden: cannot access decision for another client.' });
      return;
    }
    res.json(stored);
  });

  return router;
}
