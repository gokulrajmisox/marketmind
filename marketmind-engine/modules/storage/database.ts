import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool, PoolClient } from 'pg';
import { reconcileBudgetExact } from '../statistics/decimalMath';
import { ValidatedEnvironmentConfig } from './envConfig';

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
  tenantId: string;
  clientId: string;
  caseId: string;
  campaignId: string;
  versionNumber: number;
  parentDecisionId: string | null;
  modelVersion: string;
  optimizerVersion: string;
  requestBudgetUsd: number;
  allocatedBudgetUsd: number;
  idempotencyKey: string | null;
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
  tenantId: string;
  clientId: string;
  decisionId: string;
  caseId: string;
  campaignId: string;
  brand: string;
  versionNumber: number;
  fromStatus: string | null;
  toStatus: LifecycleStatus;
  actor: string;
  actorRole: string;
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
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ActualOutcomeView {
  outcomeId: string;
  tenantId: string;
  clientId: string;
  campaignId: string;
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
  recordedBy: string;
  recordedAt: string;
}

export interface BudgetScenarioView {
  scenarioId: string;
  tenantId: string;
  clientId: string;
  campaignId: string;
  caseId: string;
  name: string;
  scenarioKind: 'current' | 'recommended' | 'hypothetical';
  allocations: WorkspaceAllocation[];
  unallocatedBudgetUsd: number;
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface DecisionEvidenceSnapshotRecord {
  snapshotId: string;
  tenantId: string;
  clientId: string;
  decisionId: string;
  caseId: string;
  snapshotSha256: string;
  sourceObservationIds: string[];
  reportingPeriods: string[];
  evidencePayload: unknown[];
  statisticalAssumptions: string[];
  uncertaintySummary: Record<string, unknown>;
  createdAt: string;
}

export interface ImportBatchPersistencePayload {
  batchId: string;
  tenantId: string;
  sourceName: string;
  datasetVersion: string;
  contentSha256: string;
  importedBy: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  rejectedRows: number;
  processingDurationMs: number;
  status: 'completed' | 'completed_with_errors' | 'failed';
  createdAt: string;
  validRequests: Array<{
    requestPk: string;
    caseId: string;
    clientId: string;
    campaignId: string;
    budgetUsd: number;
    primaryObjective: string;
    secondaryConstraint: string;
    asOfDate: string;
    decisionDeadline: string;
    originalRequest: Record<string, string>;
  }>;
  errors: Array<{
    errorId: string;
    rowNumber: number;
    caseId: string | null;
    errorCode: string;
    errorMessage: string;
    rawRow: Record<string, string>;
  }>;
}

export interface EvaluationPersistenceRecord {
  evaluationId: string;
  tenantId: string;
  datasetVersion: string;
  modelVersion: string;
  optimizerVersion: string;
  scope: 'scored' | 'sample' | 'all' | 'custom';
  totalCases: number;
  passedCases: number;
  failedCases: number;
  metrics: Record<string, unknown>;
  validationResults: unknown[];
  executedBy: string;
  executedAt: string;
}

export interface SecurityAuditLogInput {
  tenantId: string;
  clientId: string | null;
  actorId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  httpMethod: string;
  route: string;
  statusCode: number;
  ipHash: string | null;
  idempotencyKey: string | null;
  detail?: Record<string, unknown>;
}

export interface IdempotencyRecord {
  idempotencyKey: string;
  tenantId: string;
  route: string;
  requestHash: string;
  statusCode: number;
  responseBody: unknown;
  createdAt: string;
  expiresAt: string;
}

export interface DatabaseHealthReport {
  healthy: boolean;
  mode: 'postgres' | 'sqlite';
  connected: boolean;
  latencyMs: number;
  appliedMigrations: string[];
  counts: {
    decisions: number;
    audits: number;
    outcomes: number;
    scenarios: number;
    evaluations: number;
    importBatches: number;
    securityAuditLogs: number;
  } | null;
  pool: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
  } | null;
  error: string | null;
  checkedAt: string;
}

export interface DbContextScope {
  tenantId: string;
  clientId?: string | null; // null or '*' means all clients within tenant
}

export interface CreateDecisionAtomicInput {
  decision: DecisionVersionRecord;
  audit: Omit<AuditEventRecord, 'auditId'> & { auditId?: string };
  evidenceSnapshot?: Omit<DecisionEvidenceSnapshotRecord, 'snapshotId' | 'createdAt'>;
  expectedParentVersion?: number | null;
  /** Test hook to verify transaction rollback integrity */
  simulateFailureAfterDecisionInsert?: boolean;
}

export interface RecordOutcomeAtomicInput {
  decision: DecisionVersionRecord;
  audit: Omit<AuditEventRecord, 'auditId'> & { auditId?: string };
  outcome: Omit<ActualOutcomeView, 'outcomeId'> & { outcomeId?: string };
  expectedParentVersion?: number | null;
}

export interface WorkspaceRepository {
  readonly mode: 'postgres' | 'sqlite';
  init(): Promise<void>;
  close(): Promise<void>;
  getHealth(): Promise<DatabaseHealthReport>;

  countDecisions(scope: DbContextScope): Promise<number>;
  getLatestDecision(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord | null>;
  getLatestDecisionsMap(scope: DbContextScope): Promise<Map<string, DecisionVersionRecord>>;
  listDecisionVersions(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord[]>;
  getDecisionById(scope: DbContextScope, decisionId: string): Promise<DecisionVersionRecord | null>;
  getEvidenceSnapshot(scope: DbContextScope, decisionId: string): Promise<DecisionEvidenceSnapshotRecord | null>;

  createDecisionVersionAtomic(
    scope: DbContextScope,
    input: CreateDecisionAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string }>;

  recordOutcomeAtomic(
    scope: DbContextScope,
    input: RecordOutcomeAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string; outcomeId: string }>;

  listAuditTrailForCase(scope: DbContextScope, caseId: string): Promise<AuditEventRecord[]>;
  listRecentAudit(scope: DbContextScope, limit?: number): Promise<AuditEventRecord[]>;
  listOutcomesForCase(scope: DbContextScope, caseId: string): Promise<ActualOutcomeView[]>;
  listAllOutcomes(scope: DbContextScope): Promise<ActualOutcomeView[]>;
  listDecisionSummaries(scope: DbContextScope): Promise<Array<{ decisionId: string; summary: string; unallocatedBudgetUsd: number }>>;

  saveScenario(scope: DbContextScope, scenario: BudgetScenarioView): Promise<BudgetScenarioView>;
  listScenariosForCase(scope: DbContextScope, caseId: string): Promise<BudgetScenarioView[]>;

  saveImportBatchAtomic(scope: DbContextScope, batch: ImportBatchPersistencePayload): Promise<void>;
  listImportBatches(scope: DbContextScope, limit?: number): Promise<Array<Record<string, unknown>>>;
  getImportBatchErrors(scope: DbContextScope, batchId: string): Promise<Array<Record<string, unknown>>>;

  saveEvaluationRecord(scope: DbContextScope, record: EvaluationPersistenceRecord): Promise<void>;
  listEvaluationRecords(scope: DbContextScope, limit?: number): Promise<EvaluationPersistenceRecord[]>;

  getIdempotencyRecord(tenantId: string, route: string, key: string): Promise<IdempotencyRecord | null>;
  saveIdempotencyRecord(record: IdempotencyRecord): Promise<void>;

  recordSecurityAuditLog(entry: SecurityAuditLogInput): Promise<void>;
  listSecurityAuditLogs(tenantId: string, limit?: number): Promise<Array<Record<string, unknown>>>;
}

export class ConcurrencyConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrencyConflictError';
  }
}

export class FinancialInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancialInvariantError';
  }
}

function assertDecisionFinancialInvariants(decision: DecisionVersionRecord): void {
  if (decision.requestBudgetUsd < 0 || decision.unallocatedBudgetUsd < 0 || decision.allocatedBudgetUsd < 0) {
    throw new FinancialInvariantError(
      `Negative monetary amount rejected for ${decision.caseId}: budget=${decision.requestBudgetUsd}, allocated=${decision.allocatedBudgetUsd}, unallocated=${decision.unallocatedBudgetUsd}.`,
    );
  }
  const recon = reconcileBudgetExact({
    budgetUsd: decision.requestBudgetUsd,
    allocationsUsd: decision.allocations.map((a) => a.allocationUsd),
    unallocatedUsd: decision.unallocatedBudgetUsd,
    maxToleranceMicroUsd: 100n, // $0.01 rounding tolerance
  });
  if (recon.hasNegativeAllocation) {
    throw new FinancialInvariantError(`Negative allocation line item rejected for ${decision.caseId}.`);
  }
  if (recon.exceedsBudget) {
    throw new FinancialInvariantError(
      `Allocated budget ($${recon.allocatedUsd}) exceeds request budget ($${recon.budgetUsd}) for ${decision.caseId}.`,
    );
  }
  if (!recon.reconciled && decision.requestBudgetUsd > 0) {
    throw new FinancialInvariantError(
      `Budget reconciliation invariant failed for ${decision.caseId}: allocated ($${recon.allocatedUsd}) + unallocated ($${recon.unallocatedUsd}) != budget ($${recon.budgetUsd}).`,
    );
  }
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function mapDecisionRow(row: Record<string, unknown>): DecisionVersionRecord {
  const allocs = parseJsonSafe<WorkspaceAllocation[]>(row.allocations_json, []);
  const unalloc = Number(row.unallocated_budget_usd ?? 0);
  const allocSum = allocs.reduce((s, a) => s + Number(a.allocationUsd ?? 0), 0);
  const reqBudget =
    row.request_budget_usd !== undefined && row.request_budget_usd !== null && Number(row.request_budget_usd) > 0
      ? Number(row.request_budget_usd)
      : Math.round((allocSum + unalloc) * 100) / 100;
  const allocatedUsd =
    row.allocated_budget_usd !== undefined && row.allocated_budget_usd !== null
      ? Number(row.allocated_budget_usd)
      : Math.round(allocSum * 100) / 100;

  return {
    decisionId: String(row.decision_id),
    tenantId: String(row.tenant_id ?? 'mm_default'),
    clientId: String(row.client_id ?? 'unknown_client'),
    caseId: String(row.case_id),
    campaignId: String(row.campaign_id),
    versionNumber: Number(row.version_number),
    parentDecisionId: row.parent_decision_id ? String(row.parent_decision_id) : null,
    modelVersion: String(row.model_version ?? 'marketmind-v2.0'),
    optimizerVersion: String(row.optimizer_version ?? 'concave-marginal-v2'),
    requestBudgetUsd: reqBudget,
    allocatedBudgetUsd: allocatedUsd,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    status: String(row.status) as LifecycleStatus,
    category: String(row.category) as DecisionCategory,
    summary: String(row.summary),
    rationale: String(row.rationale),
    allocations: allocs,
    unallocatedBudgetUsd: unalloc,
    decisionMetrics: parseJsonSafe<Array<Record<string, unknown>>>(row.decision_metrics_json, []),
    creativeRecommendations: parseJsonSafe<Array<Record<string, unknown>>>(row.creative_recommendations_json, []),
    comparisons: parseJsonSafe<Array<Record<string, unknown>>>(row.comparisons_json, []),
    evidenceRefs: parseJsonSafe<DecisionVersionRecord['evidenceRefs']>(row.evidence_refs_json, []),
    snapshotHash: String(row.snapshot_hash),
    checks: parseJsonSafe<ConstraintCheckView[]>(row.checks_json, []),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditEventRecord {
  return {
    auditId: String(row.audit_id),
    tenantId: String(row.tenant_id ?? 'mm_default'),
    clientId: String(row.client_id ?? 'unknown_client'),
    decisionId: String(row.decision_id),
    caseId: String(row.case_id),
    campaignId: String(row.campaign_id),
    brand: String(row.brand),
    versionNumber: Number(row.version_number),
    fromStatus: row.from_status ? String(row.from_status) : null,
    toStatus: String(row.to_status) as LifecycleStatus,
    actor: String(row.actor),
    actorRole: String(row.actor_role ?? 'analyst'),
    eventType: String(row.event_type) as AuditEventRecord['eventType'],
    reasonCode: row.reason_code ? String(row.reason_code) : null,
    reasonText: row.reason_text ? String(row.reason_text) : null,
    metadata: parseJsonSafe<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function mapOutcomeRow(row: Record<string, unknown>): ActualOutcomeView {
  return {
    outcomeId: String(row.outcome_id),
    tenantId: String(row.tenant_id ?? 'mm_default'),
    clientId: String(row.client_id ?? 'unknown_client'),
    campaignId: String(row.campaign_id ?? 'unknown_campaign'),
    decisionId: String(row.decision_id),
    caseId: String(row.case_id),
    observedSpendUsd: Number(row.observed_spend_usd),
    qualifyingOutcomes: Number(row.qualifying_outcomes),
    observedPrimaryValue:
      row.observed_primary_value === null || row.observed_primary_value === undefined
        ? null
        : Number(row.observed_primary_value),
    observedSecondaryPct:
      row.observed_secondary_pct === null || row.observed_secondary_pct === undefined
        ? null
        : Number(row.observed_secondary_pct),
    metSecondaryLimit:
      row.met_secondary_limit === null || row.met_secondary_limit === undefined
        ? null
        : Boolean(Number(row.met_secondary_limit)),
    windowStart: row.window_start instanceof Date ? row.window_start.toISOString().slice(0, 10) : String(row.window_start),
    windowEnd: row.window_end instanceof Date ? row.window_end.toISOString().slice(0, 10) : String(row.window_end),
    notes: row.notes ? String(row.notes) : null,
    recordedBy: String(row.recorded_by ?? 'system'),
    recordedAt: row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at),
  };
}

function mapScenarioRow(row: Record<string, unknown>): BudgetScenarioView {
  return {
    scenarioId: String(row.scenario_id),
    tenantId: String(row.tenant_id ?? 'mm_default'),
    clientId: String(row.client_id ?? 'unknown_client'),
    campaignId: String(row.campaign_id ?? 'unknown_campaign'),
    caseId: String(row.case_id),
    name: String(row.name),
    scenarioKind: String(row.scenario_kind) as BudgetScenarioView['scenarioKind'],
    allocations: parseJsonSafe<WorkspaceAllocation[]>(row.allocations_json, []),
    unallocatedBudgetUsd: Number(row.unallocated_budget_usd),
    notes: row.notes ? String(row.notes) : null,
    createdBy: String(row.created_by ?? 'system'),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * Production PostgreSQL repository with connection pooling, parameterized queries,
 * ACID transactions, SELECT FOR UPDATE locking, RLS session context, and SQL migration runner.
 */
export class PostgresWorkspaceRepository implements WorkspaceRepository {
  public readonly mode = 'postgres' as const;
  private pool: Pool;
  private readonly migrationsDir: string;

  constructor(config: ValidatedEnvironmentConfig, workspaceRoot: string) {
    if (!config.databaseUrl) {
      throw new Error('PostgresWorkspaceRepository requires a valid DATABASE_URL.');
    }
    this.migrationsDir = path.resolve(workspaceRoot, 'supabase', 'migrations');
    const ssl =
      config.dbSslMode === 'disable'
        ? undefined
        : {
            rejectUnauthorized: config.dbSslMode === 'verify-full',
          };

    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: config.dbPoolMax,
      idleTimeoutMillis: config.dbIdleTimeoutMs,
      connectionTimeoutMillis: config.dbConnectionTimeoutMs,
      ssl,
    });
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT 1');
      if (process.env.MARKETMIND_AUTO_MIGRATE === 'true') {
        await this.runMigrations(client);
      }
    } finally {
      client.release();
    }
  }

  public async runMigrations(existingClient?: PoolClient): Promise<string[]> {
    const client = existingClient ?? (await this.pool.connect());
    const appliedNow: string[] = [];
    try {
      const files = fs
        .readdirSync(this.migrationsDir)
        .filter((f) => /^\d{4}_.+\.sql$/.test(f) && !f.includes('rollback'))
        .sort();

      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          description TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          checksum TEXT NOT NULL
        )
      `);

      const existingRes = await client.query('SELECT version FROM schema_migrations');
      const applied = new Set(existingRes.rows.map((r) => String(r.version)));

      for (const file of files) {
        const version = file.slice(0, 4);
        if (applied.has(version)) continue;
        const sql = fs.readFileSync(path.join(this.migrationsDir, file), 'utf-8');
        await client.query(sql);
        appliedNow.push(version);
      }
      return appliedNow;
    } finally {
      if (!existingClient) client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withTenantTx<T>(
    scope: DbContextScope,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [scope.tenantId]);
      await client.query(`SELECT set_config('app.current_client_id', $1, true)`, [
        scope.clientId && scope.clientId !== '*' ? scope.clientId : '*',
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure on dead socket
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getHealth(): Promise<DatabaseHealthReport> {
    const started = Date.now();
    try {
      const client = await this.pool.connect();
      try {
        await client.query('SELECT 1');
        const migRes = await client.query('SELECT version FROM schema_migrations ORDER BY version ASC');
        const countsRes = await client.query(`
          SELECT
            (SELECT COUNT(*) FROM mm_ws_decisions) AS decisions,
            (SELECT COUNT(*) FROM mm_ws_audit) AS audits,
            (SELECT COUNT(*) FROM mm_ws_outcomes) AS outcomes,
            (SELECT COUNT(*) FROM mm_ws_scenarios) AS scenarios,
            (SELECT COUNT(*) FROM evaluation_records) AS evaluations,
            (SELECT COUNT(*) FROM request_import_batches) AS import_batches,
            (SELECT COUNT(*) FROM security_audit_logs) AS security_audit_logs
        `);
        const c = countsRes.rows[0] ?? {};
        return {
          healthy: true,
          mode: 'postgres',
          connected: true,
          latencyMs: Date.now() - started,
          appliedMigrations: migRes.rows.map((r) => String(r.version)),
          counts: {
            decisions: Number(c.decisions ?? 0),
            audits: Number(c.audits ?? 0),
            outcomes: Number(c.outcomes ?? 0),
            scenarios: Number(c.scenarios ?? 0),
            evaluations: Number(c.evaluations ?? 0),
            importBatches: Number(c.import_batches ?? 0),
            securityAuditLogs: Number(c.security_audit_logs ?? 0),
          },
          pool: {
            totalCount: this.pool.totalCount,
            idleCount: this.pool.idleCount,
            waitingCount: this.pool.waitingCount,
          },
          error: null,
          checkedAt: new Date().toISOString(),
        };
      } finally {
        client.release();
      }
    } catch (err) {
      return {
        healthy: false,
        mode: 'postgres',
        connected: false,
        latencyMs: Date.now() - started,
        appliedMigrations: [],
        counts: null,
        pool: {
          totalCount: this.pool.totalCount,
          idleCount: this.pool.idleCount,
          waitingCount: this.pool.waitingCount,
        },
        error: err instanceof Error ? err.message : 'PostgreSQL health check failed',
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async countDecisions(scope: DbContextScope): Promise<number> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM mm_ws_decisions WHERE tenant_id = $1',
        [scope.tenantId],
      );
      return Number(res.rows[0]?.cnt ?? 0);
    });
  }

  async getLatestDecision(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord | null> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_decisions
         WHERE tenant_id = $1 AND case_id = $2
         ORDER BY version_number DESC LIMIT 1`,
        [scope.tenantId, caseId],
      );
      return res.rows[0] ? mapDecisionRow(res.rows[0]) : null;
    });
  }

  async getLatestDecisionsMap(scope: DbContextScope): Promise<Map<string, DecisionVersionRecord>> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT DISTINCT ON (case_id) *
         FROM mm_ws_decisions
         WHERE tenant_id = $1
         ORDER BY case_id ASC, version_number DESC`,
        [scope.tenantId],
      );
      const map = new Map<string, DecisionVersionRecord>();
      for (const row of res.rows) {
        const rec = mapDecisionRow(row);
        map.set(rec.caseId, rec);
      }
      return map;
    });
  }

  async listDecisionVersions(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_decisions
         WHERE tenant_id = $1 AND case_id = $2
         ORDER BY version_number DESC`,
        [scope.tenantId, caseId],
      );
      return res.rows.map((r) => mapDecisionRow(r));
    });
  }

  async getDecisionById(scope: DbContextScope, decisionId: string): Promise<DecisionVersionRecord | null> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_decisions WHERE tenant_id = $1 AND decision_id = $2 LIMIT 1`,
        [scope.tenantId, decisionId],
      );
      return res.rows[0] ? mapDecisionRow(res.rows[0]) : null;
    });
  }

  async getEvidenceSnapshot(
    scope: DbContextScope,
    decisionId: string,
  ): Promise<DecisionEvidenceSnapshotRecord | null> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_evidence_snapshots WHERE tenant_id = $1 AND decision_id = $2 LIMIT 1`,
        [scope.tenantId, decisionId],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        snapshotId: String(row.snapshot_id),
        tenantId: String(row.tenant_id),
        clientId: String(row.client_id),
        decisionId: String(row.decision_id),
        caseId: String(row.case_id),
        snapshotSha256: String(row.snapshot_sha256),
        sourceObservationIds: parseJsonSafe<string[]>(row.source_observation_ids_json, []),
        reportingPeriods: parseJsonSafe<string[]>(row.reporting_periods_json, []),
        evidencePayload: parseJsonSafe<unknown[]>(row.evidence_payload_json, []),
        statisticalAssumptions: parseJsonSafe<string[]>(row.statistical_assumptions_json, []),
        uncertaintySummary: parseJsonSafe<Record<string, unknown>>(row.uncertainty_summary_json, {}),
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      };
    });
  }

  async createDecisionVersionAtomic(
    scope: DbContextScope,
    input: CreateDecisionAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string }> {
    assertDecisionFinancialInvariants(input.decision);
    return this.withTenantTx(scope, async (client) => {
      if (input.expectedParentVersion !== undefined) {
        const lockRes = await client.query(
          `SELECT version_number FROM mm_ws_decisions
           WHERE tenant_id = $1 AND case_id = $2
           ORDER BY version_number DESC LIMIT 1 FOR UPDATE`,
          [scope.tenantId, input.decision.caseId],
        );
        const currentVer = lockRes.rows[0] ? Number(lockRes.rows[0].version_number) : null;
        if (currentVer !== input.expectedParentVersion) {
          throw new ConcurrencyConflictError(
            `Concurrent modification detected for ${input.decision.caseId}: expected version ${input.expectedParentVersion}, found ${currentVer}.`,
          );
        }
      }

      const d = input.decision;
      await client.query(
        `INSERT INTO mm_ws_decisions (
          decision_id, tenant_id, client_id, case_id, campaign_id, version_number, parent_decision_id,
          model_version, optimizer_version, request_budget_usd, allocated_budget_usd, idempotency_key,
          status, category, summary, rationale, allocations_json, unallocated_budget_usd,
          decision_metrics_json, creative_recommendations_json, comparisons_json,
          evidence_refs_json, snapshot_hash, checks_json, created_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16, $17::jsonb, $18,
          $19::jsonb, $20::jsonb, $21::jsonb,
          $22::jsonb, $23, $24::jsonb, $25
        )`,
        [
          d.decisionId,
          d.tenantId,
          d.clientId,
          d.caseId,
          d.campaignId,
          d.versionNumber,
          d.parentDecisionId,
          d.modelVersion,
          d.optimizerVersion,
          d.requestBudgetUsd,
          d.allocatedBudgetUsd,
          d.idempotencyKey,
          d.status,
          d.category,
          d.summary,
          d.rationale,
          JSON.stringify(d.allocations),
          d.unallocatedBudgetUsd,
          JSON.stringify(d.decisionMetrics),
          JSON.stringify(d.creativeRecommendations),
          JSON.stringify(d.comparisons),
          JSON.stringify(d.evidenceRefs),
          d.snapshotHash,
          JSON.stringify(d.checks),
          d.createdAt,
        ],
      );

      if (input.simulateFailureAfterDecisionInsert) {
        throw new Error('Simulated transaction failure after decision insert');
      }

      if (input.evidenceSnapshot) {
        const snap = input.evidenceSnapshot;
        const snapId = `snap_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        await client.query(
          `INSERT INTO mm_ws_evidence_snapshots (
            snapshot_id, tenant_id, client_id, decision_id, case_id, snapshot_sha256,
            source_observation_ids_json, reporting_periods_json, evidence_payload_json,
            statistical_assumptions_json, uncertainty_summary_json, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12)`,
          [
            snapId,
            snap.tenantId,
            snap.clientId,
            snap.decisionId,
            snap.caseId,
            snap.snapshotSha256,
            JSON.stringify(snap.sourceObservationIds),
            JSON.stringify(snap.reportingPeriods),
            JSON.stringify(snap.evidencePayload),
            JSON.stringify(snap.statisticalAssumptions),
            JSON.stringify(snap.uncertaintySummary),
            d.createdAt,
          ],
        );
      }

      const auditId = input.audit.auditId ?? `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await client.query(
        `INSERT INTO mm_ws_audit (
          audit_id, tenant_id, client_id, decision_id, case_id, campaign_id, brand,
          version_number, from_status, to_status, actor, actor_role, event_type,
          reason_code, reason_text, metadata_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
        [
          auditId,
          input.audit.tenantId,
          input.audit.clientId,
          input.audit.decisionId,
          input.audit.caseId,
          input.audit.campaignId,
          input.audit.brand,
          input.audit.versionNumber,
          input.audit.fromStatus,
          input.audit.toStatus,
          input.audit.actor,
          input.audit.actorRole,
          input.audit.eventType,
          input.audit.reasonCode,
          input.audit.reasonText,
          JSON.stringify(input.audit.metadata ?? {}),
          input.audit.createdAt,
        ],
      );

      return { decision: d, auditId };
    });
  }

  async recordOutcomeAtomic(
    scope: DbContextScope,
    input: RecordOutcomeAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string; outcomeId: string }> {
    assertDecisionFinancialInvariants(input.decision);
    return this.withTenantTx(scope, async (client) => {
      if (input.expectedParentVersion !== undefined) {
        const lockRes = await client.query(
          `SELECT version_number FROM mm_ws_decisions
           WHERE tenant_id = $1 AND case_id = $2
           ORDER BY version_number DESC LIMIT 1 FOR UPDATE`,
          [scope.tenantId, input.decision.caseId],
        );
        const currentVer = lockRes.rows[0] ? Number(lockRes.rows[0].version_number) : null;
        if (currentVer !== input.expectedParentVersion) {
          throw new ConcurrencyConflictError(
            `Concurrent modification detected for ${input.decision.caseId}: expected version ${input.expectedParentVersion}, found ${currentVer}.`,
          );
        }
      }

      const d = input.decision;
      await client.query(
        `INSERT INTO mm_ws_decisions (
          decision_id, tenant_id, client_id, case_id, campaign_id, version_number, parent_decision_id,
          model_version, optimizer_version, request_budget_usd, allocated_budget_usd, idempotency_key,
          status, category, summary, rationale, allocations_json, unallocated_budget_usd,
          decision_metrics_json, creative_recommendations_json, comparisons_json,
          evidence_refs_json, snapshot_hash, checks_json, created_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16, $17::jsonb, $18,
          $19::jsonb, $20::jsonb, $21::jsonb,
          $22::jsonb, $23, $24::jsonb, $25
        )`,
        [
          d.decisionId,
          d.tenantId,
          d.clientId,
          d.caseId,
          d.campaignId,
          d.versionNumber,
          d.parentDecisionId,
          d.modelVersion,
          d.optimizerVersion,
          d.requestBudgetUsd,
          d.allocatedBudgetUsd,
          d.idempotencyKey,
          d.status,
          d.category,
          d.summary,
          d.rationale,
          JSON.stringify(d.allocations),
          d.unallocatedBudgetUsd,
          JSON.stringify(d.decisionMetrics),
          JSON.stringify(d.creativeRecommendations),
          JSON.stringify(d.comparisons),
          JSON.stringify(d.evidenceRefs),
          d.snapshotHash,
          JSON.stringify(d.checks),
          d.createdAt,
        ],
      );

      const auditId = input.audit.auditId ?? `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await client.query(
        `INSERT INTO mm_ws_audit (
          audit_id, tenant_id, client_id, decision_id, case_id, campaign_id, brand,
          version_number, from_status, to_status, actor, actor_role, event_type,
          reason_code, reason_text, metadata_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
        [
          auditId,
          input.audit.tenantId,
          input.audit.clientId,
          input.audit.decisionId,
          input.audit.caseId,
          input.audit.campaignId,
          input.audit.brand,
          input.audit.versionNumber,
          input.audit.fromStatus,
          input.audit.toStatus,
          input.audit.actor,
          input.audit.actorRole,
          input.audit.eventType,
          input.audit.reasonCode,
          input.audit.reasonText,
          JSON.stringify(input.audit.metadata ?? {}),
          input.audit.createdAt,
        ],
      );

      const outcomeId = input.outcome.outcomeId ?? `out_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await client.query(
        `INSERT INTO mm_ws_outcomes (
          outcome_id, tenant_id, client_id, campaign_id, decision_id, case_id,
          observed_spend_usd, qualifying_outcomes, observed_primary_value,
          observed_secondary_pct, met_secondary_limit, window_start, window_end,
          notes, recorded_by, recorded_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          outcomeId,
          input.outcome.tenantId,
          input.outcome.clientId,
          input.outcome.campaignId,
          input.outcome.decisionId,
          input.outcome.caseId,
          input.outcome.observedSpendUsd,
          input.outcome.qualifyingOutcomes,
          input.outcome.observedPrimaryValue,
          input.outcome.observedSecondaryPct,
          input.outcome.metSecondaryLimit,
          input.outcome.windowStart,
          input.outcome.windowEnd,
          input.outcome.notes,
          input.outcome.recordedBy,
          input.outcome.recordedAt,
        ],
      );

      return { decision: d, auditId, outcomeId };
    });
  }

  async listAuditTrailForCase(scope: DbContextScope, caseId: string): Promise<AuditEventRecord[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_audit WHERE tenant_id = $1 AND case_id = $2 ORDER BY created_at ASC`,
        [scope.tenantId, caseId],
      );
      return res.rows.map((r) => mapAuditRow(r));
    });
  }

  async listRecentAudit(scope: DbContextScope, limit = 250): Promise<AuditEventRecord[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_audit WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [scope.tenantId, Math.min(1000, Math.max(1, limit))],
      );
      return res.rows.map((r) => mapAuditRow(r));
    });
  }

  async listOutcomesForCase(scope: DbContextScope, caseId: string): Promise<ActualOutcomeView[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_outcomes WHERE tenant_id = $1 AND case_id = $2 ORDER BY recorded_at DESC`,
        [scope.tenantId, caseId],
      );
      return res.rows.map((r) => mapOutcomeRow(r));
    });
  }

  async listAllOutcomes(scope: DbContextScope): Promise<ActualOutcomeView[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_outcomes WHERE tenant_id = $1 ORDER BY recorded_at DESC`,
        [scope.tenantId],
      );
      return res.rows.map((r) => mapOutcomeRow(r));
    });
  }

  async listDecisionSummaries(
    scope: DbContextScope,
  ): Promise<Array<{ decisionId: string; summary: string; unallocatedBudgetUsd: number }>> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT decision_id, summary, unallocated_budget_usd FROM mm_ws_decisions WHERE tenant_id = $1`,
        [scope.tenantId],
      );
      return res.rows.map((r) => ({
        decisionId: String(r.decision_id),
        summary: String(r.summary),
        unallocatedBudgetUsd: Number(r.unallocated_budget_usd),
      }));
    });
  }

  async saveScenario(scope: DbContextScope, scenario: BudgetScenarioView): Promise<BudgetScenarioView> {
    return this.withTenantTx(scope, async (client) => {
      await client.query(
        `INSERT INTO mm_ws_scenarios (
          scenario_id, tenant_id, client_id, campaign_id, case_id, name,
          scenario_kind, allocations_json, unallocated_budget_usd, notes, created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)`,
        [
          scenario.scenarioId,
          scenario.tenantId,
          scenario.clientId,
          scenario.campaignId,
          scenario.caseId,
          scenario.name,
          scenario.scenarioKind,
          JSON.stringify(scenario.allocations),
          scenario.unallocatedBudgetUsd,
          scenario.notes,
          scenario.createdBy,
          scenario.createdAt,
        ],
      );
      return scenario;
    });
  }

  async listScenariosForCase(scope: DbContextScope, caseId: string): Promise<BudgetScenarioView[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM mm_ws_scenarios WHERE tenant_id = $1 AND case_id = $2 ORDER BY created_at DESC`,
        [scope.tenantId, caseId],
      );
      return res.rows.map((r) => mapScenarioRow(r));
    });
  }

  async saveImportBatchAtomic(scope: DbContextScope, batch: ImportBatchPersistencePayload): Promise<void> {
    await this.withTenantTx(scope, async (client) => {
      await client.query(
        `INSERT INTO request_import_batches (
          batch_id, tenant_id, source_name, dataset_version, content_sha256, imported_by,
          total_rows, valid_rows, invalid_rows, duplicate_rows, rejected_rows,
          processing_duration_ms, status, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          batch.batchId,
          batch.tenantId,
          batch.sourceName,
          batch.datasetVersion,
          batch.contentSha256,
          batch.importedBy,
          batch.totalRows,
          batch.validRows,
          batch.invalidRows,
          batch.duplicateRows,
          batch.rejectedRows,
          batch.processingDurationMs,
          batch.status,
          batch.createdAt,
        ],
      );

      for (const req of batch.validRequests) {
        await client.query(
          `INSERT INTO ingested_marketing_requests (
            request_pk, tenant_id, batch_id, case_id, client_id, campaign_id,
            dataset_version, budget_usd, primary_objective, secondary_constraint,
            as_of_date, decision_deadline, processing_status, original_request_json, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'validated', $13::jsonb, $14)`,
          [
            req.requestPk,
            batch.tenantId,
            batch.batchId,
            req.caseId,
            req.clientId,
            req.campaignId,
            batch.datasetVersion,
            req.budgetUsd,
            req.primaryObjective,
            req.secondaryConstraint,
            req.asOfDate,
            req.decisionDeadline,
            JSON.stringify(req.originalRequest),
            batch.createdAt,
          ],
        );
      }

      for (const err of batch.errors) {
        await client.query(
          `INSERT INTO request_import_errors (
            error_id, tenant_id, batch_id, row_number, case_id, error_code,
            error_message, raw_row_json, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            err.errorId,
            batch.tenantId,
            batch.batchId,
            err.rowNumber,
            err.caseId,
            err.errorCode,
            err.errorMessage,
            JSON.stringify(err.rawRow),
            batch.createdAt,
          ],
        );
      }
    });
  }

  async listImportBatches(scope: DbContextScope, limit = 50): Promise<Array<Record<string, unknown>>> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM request_import_batches WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [scope.tenantId, Math.min(200, Math.max(1, limit))],
      );
      return res.rows;
    });
  }

  async getImportBatchErrors(scope: DbContextScope, batchId: string): Promise<Array<Record<string, unknown>>> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM request_import_errors WHERE tenant_id = $1 AND batch_id = $2 ORDER BY row_number ASC`,
        [scope.tenantId, batchId],
      );
      return res.rows;
    });
  }

  async saveEvaluationRecord(scope: DbContextScope, record: EvaluationPersistenceRecord): Promise<void> {
    await this.withTenantTx(scope, async (client) => {
      await client.query(
        `INSERT INTO evaluation_records (
          evaluation_id, tenant_id, dataset_version, model_version, optimizer_version,
          scope, total_cases, passed_cases, failed_cases, metrics_json,
          validation_results_json, executed_by, executed_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13)`,
        [
          record.evaluationId,
          record.tenantId,
          record.datasetVersion,
          record.modelVersion,
          record.optimizerVersion,
          record.scope,
          record.totalCases,
          record.passedCases,
          record.failedCases,
          JSON.stringify(record.metrics),
          JSON.stringify(record.validationResults),
          record.executedBy,
          record.executedAt,
        ],
      );
    });
  }

  async listEvaluationRecords(scope: DbContextScope, limit = 25): Promise<EvaluationPersistenceRecord[]> {
    return this.withTenantTx(scope, async (client) => {
      const res = await client.query(
        `SELECT * FROM evaluation_records WHERE tenant_id = $1 ORDER BY executed_at DESC LIMIT $2`,
        [scope.tenantId, Math.min(100, Math.max(1, limit))],
      );
      return res.rows.map((r) => ({
        evaluationId: String(r.evaluation_id),
        tenantId: String(r.tenant_id),
        datasetVersion: String(r.dataset_version),
        modelVersion: String(r.model_version),
        optimizerVersion: String(r.optimizer_version),
        scope: String(r.scope) as EvaluationPersistenceRecord['scope'],
        totalCases: Number(r.total_cases),
        passedCases: Number(r.passed_cases),
        failedCases: Number(r.failed_cases),
        metrics: parseJsonSafe<Record<string, unknown>>(r.metrics_json, {}),
        validationResults: parseJsonSafe<unknown[]>(r.validation_results_json, []),
        executedBy: String(r.executed_by),
        executedAt: r.executed_at instanceof Date ? r.executed_at.toISOString() : String(r.executed_at),
      }));
    });
  }

  async getIdempotencyRecord(tenantId: string, route: string, key: string): Promise<IdempotencyRecord | null> {
    return this.withTenantTx({ tenantId }, async (client) => {
      const res = await client.query(
        `SELECT * FROM idempotency_records
         WHERE tenant_id = $1 AND route = $2 AND idempotency_key = $3 AND expires_at > NOW()
         LIMIT 1`,
        [tenantId, route, key],
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        idempotencyKey: String(r.idempotency_key),
        tenantId: String(r.tenant_id),
        route: String(r.route),
        requestHash: String(r.request_hash),
        statusCode: Number(r.status_code),
        responseBody: parseJsonSafe<unknown>(r.response_json, null),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        expiresAt: r.expires_at instanceof Date ? r.expires_at.toISOString() : String(r.expires_at),
      };
    });
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    await this.withTenantTx({ tenantId: record.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO idempotency_records (
          idempotency_key, tenant_id, route, request_hash, status_code, response_json, created_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
        ON CONFLICT (tenant_id, route, idempotency_key) DO NOTHING`,
        [
          record.idempotencyKey,
          record.tenantId,
          record.route,
          record.requestHash,
          record.statusCode,
          JSON.stringify(record.responseBody),
          record.createdAt,
          record.expiresAt,
        ],
      );
    });
  }

  async recordSecurityAuditLog(entry: SecurityAuditLogInput): Promise<void> {
    await this.withTenantTx({ tenantId: entry.tenantId }, async (client) => {
      const id = `sec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      await client.query(
        `INSERT INTO security_audit_logs (
          audit_log_id, tenant_id, client_id, actor_id, actor_role, action, resource_type,
          resource_id, http_method, route, status_code, ip_hash, idempotency_key, detail_json
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
        [
          id,
          entry.tenantId,
          entry.clientId,
          entry.actorId,
          entry.actorRole,
          entry.action,
          entry.resourceType,
          entry.resourceId,
          entry.httpMethod,
          entry.route,
          entry.statusCode,
          entry.ipHash,
          entry.idempotencyKey,
          JSON.stringify(entry.detail ?? {}),
        ],
      );
    });
  }

  async listSecurityAuditLogs(tenantId: string, limit = 100): Promise<Array<Record<string, unknown>>> {
    return this.withTenantTx({ tenantId }, async (client) => {
      const res = await client.query(
        `SELECT * FROM security_audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantId, Math.min(500, Math.max(1, limit))],
      );
      return res.rows;
    });
  }
}

/**
 * Local development & automated test SQLite repository enforcing identical relational
 * constraints (PRAGMA foreign_keys = ON, CHECK financial invariants, UNIQUE version & idempotency
 * constraints, BEGIN IMMEDIATE / COMMIT / ROLLBACK transactions, and client-scoped filtering).
 */
export class SqliteWorkspaceRepository implements WorkspaceRepository {
  public readonly mode = 'sqlite' as const;
  private db: import('node:sqlite').DatabaseSync | null = null;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private getDb(): import('node:sqlite').DatabaseSync {
    if (!this.db) {
      throw new Error('SQLite repository is not initialized.');
    }
    return this.db;
  }

  async init(): Promise<void> {
    if (this.db) return;
    const sqliteMod = await import('node:sqlite');
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    const db = new sqliteMod.DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        checksum TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mm_ws_decisions (
        decision_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT NOT NULL DEFAULT 'unknown_client',
        case_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        version_number INTEGER NOT NULL CHECK (version_number >= 1),
        parent_decision_id TEXT REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT,
        model_version TEXT NOT NULL DEFAULT 'marketmind-v2.0',
        optimizer_version TEXT NOT NULL DEFAULT 'concave-marginal-v2',
        request_budget_usd REAL NOT NULL DEFAULT 0 CHECK (request_budget_usd >= 0),
        allocated_budget_usd REAL NOT NULL DEFAULT 0 CHECK (allocated_budget_usd >= 0),
        idempotency_key TEXT,
        status TEXT NOT NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        rationale TEXT NOT NULL,
        allocations_json TEXT NOT NULL,
        unallocated_budget_usd REAL NOT NULL CHECK (unallocated_budget_usd >= 0),
        decision_metrics_json TEXT NOT NULL,
        creative_recommendations_json TEXT NOT NULL,
        comparisons_json TEXT NOT NULL,
        evidence_refs_json TEXT NOT NULL,
        snapshot_hash TEXT NOT NULL,
        checks_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, case_id, version_number),
        CHECK (request_budget_usd = 0 OR allocated_budget_usd <= request_budget_usd + 0.01),
        CHECK (request_budget_usd = 0 OR ABS((allocated_budget_usd + unallocated_budget_usd) - request_budget_usd) <= 0.01)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_mm_ws_decisions_idem
        ON mm_ws_decisions (tenant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_mm_ws_decisions_tcc
        ON mm_ws_decisions (tenant_id, client_id, case_id, version_number DESC);

      CREATE TABLE IF NOT EXISTS mm_ws_evidence_snapshots (
        snapshot_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT NOT NULL,
        decision_id TEXT NOT NULL REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT,
        case_id TEXT NOT NULL,
        snapshot_sha256 TEXT NOT NULL,
        source_observation_ids_json TEXT NOT NULL DEFAULT '[]',
        reporting_periods_json TEXT NOT NULL DEFAULT '[]',
        evidence_payload_json TEXT NOT NULL DEFAULT '[]',
        statistical_assumptions_json TEXT NOT NULL DEFAULT '[]',
        uncertainty_summary_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, decision_id)
      );

      CREATE TABLE IF NOT EXISTS mm_ws_audit (
        audit_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT NOT NULL DEFAULT 'unknown_client',
        decision_id TEXT NOT NULL REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT,
        case_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        brand TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_role TEXT NOT NULL DEFAULT 'analyst',
        event_type TEXT NOT NULL,
        reason_code TEXT,
        reason_text TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mm_ws_audit_tcc
        ON mm_ws_audit (tenant_id, client_id, case_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS mm_ws_outcomes (
        outcome_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT NOT NULL DEFAULT 'unknown_client',
        campaign_id TEXT NOT NULL DEFAULT 'unknown_campaign',
        decision_id TEXT NOT NULL REFERENCES mm_ws_decisions(decision_id) ON DELETE RESTRICT,
        case_id TEXT NOT NULL,
        observed_spend_usd REAL NOT NULL CHECK (observed_spend_usd >= 0),
        qualifying_outcomes INTEGER NOT NULL CHECK (qualifying_outcomes >= 0),
        observed_primary_value REAL,
        observed_secondary_pct REAL,
        met_secondary_limit INTEGER,
        window_start TEXT NOT NULL,
        window_end TEXT NOT NULL,
        notes TEXT,
        recorded_by TEXT NOT NULL DEFAULT 'system',
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mm_ws_scenarios (
        scenario_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT NOT NULL DEFAULT 'unknown_client',
        campaign_id TEXT NOT NULL DEFAULT 'unknown_campaign',
        case_id TEXT NOT NULL,
        name TEXT NOT NULL,
        scenario_kind TEXT NOT NULL,
        allocations_json TEXT NOT NULL,
        unallocated_budget_usd REAL NOT NULL CHECK (unallocated_budget_usd >= 0),
        notes TEXT,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS request_import_batches (
        batch_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        source_name TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        imported_by TEXT NOT NULL,
        total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
        valid_rows INTEGER NOT NULL CHECK (valid_rows >= 0),
        invalid_rows INTEGER NOT NULL CHECK (invalid_rows >= 0),
        duplicate_rows INTEGER NOT NULL CHECK (duplicate_rows >= 0),
        rejected_rows INTEGER NOT NULL CHECK (rejected_rows >= 0),
        processing_duration_ms INTEGER NOT NULL CHECK (processing_duration_ms >= 0),
        status TEXT NOT NULL CHECK (status IN ('completed', 'completed_with_errors', 'failed')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ingested_marketing_requests (
        request_pk TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        batch_id TEXT NOT NULL REFERENCES request_import_batches(batch_id) ON DELETE CASCADE,
        case_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        budget_usd REAL NOT NULL CHECK (budget_usd >= 0),
        primary_objective TEXT NOT NULL,
        secondary_constraint TEXT NOT NULL,
        as_of_date TEXT NOT NULL,
        decision_deadline TEXT NOT NULL,
        processing_status TEXT NOT NULL DEFAULT 'validated',
        original_request_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, batch_id, case_id)
      );

      CREATE TABLE IF NOT EXISTS request_import_errors (
        error_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        batch_id TEXT NOT NULL REFERENCES request_import_batches(batch_id) ON DELETE CASCADE,
        row_number INTEGER NOT NULL CHECK (row_number >= 1),
        case_id TEXT,
        error_code TEXT NOT NULL,
        error_message TEXT NOT NULL,
        raw_row_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS evaluation_records (
        evaluation_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        dataset_version TEXT NOT NULL,
        model_version TEXT NOT NULL,
        optimizer_version TEXT NOT NULL,
        scope TEXT NOT NULL,
        total_cases INTEGER NOT NULL CHECK (total_cases >= 0),
        passed_cases INTEGER NOT NULL CHECK (passed_cases >= 0),
        failed_cases INTEGER NOT NULL CHECK (failed_cases >= 0),
        metrics_json TEXT NOT NULL,
        validation_results_json TEXT NOT NULL,
        executed_by TEXT NOT NULL DEFAULT 'system',
        executed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_records (
        idempotency_key TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        route TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, route, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS security_audit_logs (
        audit_log_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'mm_default',
        client_id TEXT,
        actor_id TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT,
        http_method TEXT NOT NULL,
        route TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        ip_hash TEXT,
        idempotency_key TEXT,
        detail_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    const migrations = [
      ['0001', 'Canonical campaign data model and raw ingestion ledger', 'mm-0001-v1'],
      ['0002', 'Evidence provenance, append-only decision lifecycle, and actual outcomes', 'mm-0002-v1'],
      ['0003', 'Performance indexes and database-enforced tenant isolation', 'mm-0003-v1'],
      ['0005', 'MarketMind workspace live persistence tables', 'mm-0005-v1'],
      ['0006', 'Production persistence hardening, evaluation/import/idempotency/audit tables, financial constraints', 'mm-0006-v1'],
    ];
    const migStmt = db.prepare(
      `INSERT OR IGNORE INTO schema_migrations (version, description, applied_at, checksum) VALUES (?, ?, ?, ?)`,
    );
    for (const [ver, desc, sum] of migrations) {
      migStmt.run(ver, desc, now, sum);
    }

    // One-time migration of any legacy ws_decisions / ws_audit / ws_outcomes / ws_scenarios rows
    this.migrateLegacySqliteTablesIfPresent(db);

    this.db = db;
  }

  private migrateLegacySqliteTablesIfPresent(db: import('node:sqlite').DatabaseSync): void {
    const legacyTable = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='ws_decisions'`)
      .get() as { name?: string } | undefined;
    if (!legacyTable?.name) return;

    const currentCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM mm_ws_decisions').get() as { cnt: number }
    ).cnt;
    if (currentCount > 0) return;

    const legacyRows = db.prepare('SELECT * FROM ws_decisions ORDER BY case_id ASC, version_number ASC').all() as Array<Record<string, unknown>>;
    if (legacyRows.length === 0) return;

    db.exec('BEGIN IMMEDIATE');
    try {
      const insertDec = db.prepare(`
        INSERT OR IGNORE INTO mm_ws_decisions (
          decision_id, tenant_id, client_id, case_id, campaign_id, version_number, parent_decision_id,
          model_version, optimizer_version, request_budget_usd, allocated_budget_usd, idempotency_key,
          status, category, summary, rationale, allocations_json, unallocated_budget_usd,
          decision_metrics_json, creative_recommendations_json, comparisons_json,
          evidence_refs_json, snapshot_hash, checks_json, created_at
        ) VALUES (?, 'mm_default', ?, ?, ?, ?, ?, 'marketmind-v2.0', 'concave-marginal-v2', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of legacyRows) {
        const allocs = parseJsonSafe<WorkspaceAllocation[]>(r.allocations_json, []);
        const allocSum = Math.round(allocs.reduce((s, a) => s + Number(a.allocationUsd ?? 0), 0) * 100) / 100;
        const unalloc = Number(r.unallocated_budget_usd ?? 0);
        const budget = Math.round((allocSum + unalloc) * 100) / 100;
        insertDec.run(
          String(r.decision_id),
          String(r.campaign_id),
          String(r.case_id),
          String(r.campaign_id),
          Number(r.version_number),
          r.parent_decision_id ? String(r.parent_decision_id) : null,
          budget,
          allocSum,
          String(r.status),
          String(r.category),
          String(r.summary),
          String(r.rationale),
          String(r.allocations_json),
          unalloc,
          String(r.decision_metrics_json),
          String(r.creative_recommendations_json),
          String(r.comparisons_json),
          String(r.evidence_refs_json),
          String(r.snapshot_hash),
          String(r.checks_json),
          String(r.created_at),
        );
      }

      const legacyAudits = db.prepare('SELECT * FROM ws_audit').all() as Array<Record<string, unknown>>;
      const insertAudit = db.prepare(`
        INSERT OR IGNORE INTO mm_ws_audit (
          audit_id, tenant_id, client_id, decision_id, case_id, campaign_id, brand,
          version_number, from_status, to_status, actor, actor_role, event_type,
          reason_code, reason_text, metadata_json, created_at
        ) VALUES (?, 'mm_default', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'analyst', ?, ?, ?, '{}', ?)
      `);
      for (const a of legacyAudits) {
        insertAudit.run(
          String(a.audit_id),
          String(a.campaign_id),
          String(a.decision_id),
          String(a.case_id),
          String(a.campaign_id),
          String(a.brand),
          Number(a.version_number),
          a.from_status ? String(a.from_status) : null,
          String(a.to_status),
          String(a.actor),
          String(a.event_type),
          a.reason_code ? String(a.reason_code) : null,
          a.reason_text ? String(a.reason_text) : null,
          String(a.created_at),
        );
      }
      db.exec('COMMIT');
    } catch {
      db.exec('ROLLBACK');
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private withTx<T>(fn: (db: import('node:sqlite').DatabaseSync) => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback if transaction already aborted
      }
      throw err;
    }
  }

  private clientFilterClause(scope: DbContextScope): { clause: string; params: string[] } {
    if (scope.clientId && scope.clientId !== '*') {
      return { clause: ' AND client_id = ?', params: [scope.clientId] };
    }
    return { clause: '', params: [] };
  }

  async getHealth(): Promise<DatabaseHealthReport> {
    const started = Date.now();
    try {
      const db = this.getDb();
      db.prepare('SELECT 1').get();
      const migs = db
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: string }>;
      const countOf = (table: string) =>
        Number((db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number }).cnt);

      return {
        healthy: true,
        mode: 'sqlite',
        connected: true,
        latencyMs: Date.now() - started,
        appliedMigrations: migs.map((m) => String(m.version)),
        counts: {
          decisions: countOf('mm_ws_decisions'),
          audits: countOf('mm_ws_audit'),
          outcomes: countOf('mm_ws_outcomes'),
          scenarios: countOf('mm_ws_scenarios'),
          evaluations: countOf('evaluation_records'),
          importBatches: countOf('request_import_batches'),
          securityAuditLogs: countOf('security_audit_logs'),
        },
        pool: null,
        error: null,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        healthy: false,
        mode: 'sqlite',
        connected: false,
        latencyMs: Date.now() - started,
        appliedMigrations: [],
        counts: null,
        pool: null,
        error: err instanceof Error ? err.message : 'SQLite health check failed',
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async countDecisions(scope: DbContextScope): Promise<number> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const row = db
      .prepare(`SELECT COUNT(*) AS cnt FROM mm_ws_decisions WHERE tenant_id = ?${cf.clause}`)
      .get(scope.tenantId, ...cf.params) as { cnt: number };
    return Number(row.cnt);
  }

  async getLatestDecision(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord | null> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const row = db
      .prepare(
        `SELECT * FROM mm_ws_decisions WHERE tenant_id = ? AND case_id = ?${cf.clause} ORDER BY version_number DESC LIMIT 1`,
      )
      .get(scope.tenantId, caseId, ...cf.params) as Record<string, unknown> | undefined;
    return row ? mapDecisionRow(row) : null;
  }

  async getLatestDecisionsMap(scope: DbContextScope): Promise<Map<string, DecisionVersionRecord>> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT d.* FROM mm_ws_decisions d
         JOIN (
           SELECT tenant_id, case_id, MAX(version_number) AS max_ver
           FROM mm_ws_decisions
           WHERE tenant_id = ?${cf.clause}
           GROUP BY tenant_id, case_id
         ) m
         ON d.tenant_id = m.tenant_id AND d.case_id = m.case_id AND d.version_number = m.max_ver
         ORDER BY d.case_id ASC`,
      )
      .all(scope.tenantId, ...cf.params) as Array<Record<string, unknown>>;
    return new Map(rows.map((r) => [String(r.case_id), mapDecisionRow(r)]));
  }

  async listDecisionVersions(scope: DbContextScope, caseId: string): Promise<DecisionVersionRecord[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT * FROM mm_ws_decisions WHERE tenant_id = ? AND case_id = ?${cf.clause} ORDER BY version_number DESC`,
      )
      .all(scope.tenantId, caseId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => mapDecisionRow(r));
  }

  async getDecisionById(scope: DbContextScope, decisionId: string): Promise<DecisionVersionRecord | null> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const row = db
      .prepare(`SELECT * FROM mm_ws_decisions WHERE tenant_id = ? AND decision_id = ?${cf.clause} LIMIT 1`)
      .get(scope.tenantId, decisionId, ...cf.params) as Record<string, unknown> | undefined;
    return row ? mapDecisionRow(row) : null;
  }

  async getEvidenceSnapshot(
    scope: DbContextScope,
    decisionId: string,
  ): Promise<DecisionEvidenceSnapshotRecord | null> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const row = db
      .prepare(
        `SELECT * FROM mm_ws_evidence_snapshots WHERE tenant_id = ? AND decision_id = ?${cf.clause} LIMIT 1`,
      )
      .get(scope.tenantId, decisionId, ...cf.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      snapshotId: String(row.snapshot_id),
      tenantId: String(row.tenant_id),
      clientId: String(row.client_id),
      decisionId: String(row.decision_id),
      caseId: String(row.case_id),
      snapshotSha256: String(row.snapshot_sha256),
      sourceObservationIds: parseJsonSafe<string[]>(row.source_observation_ids_json, []),
      reportingPeriods: parseJsonSafe<string[]>(row.reporting_periods_json, []),
      evidencePayload: parseJsonSafe<unknown[]>(row.evidence_payload_json, []),
      statisticalAssumptions: parseJsonSafe<string[]>(row.statistical_assumptions_json, []),
      uncertaintySummary: parseJsonSafe<Record<string, unknown>>(row.uncertainty_summary_json, {}),
      createdAt: String(row.created_at),
    };
  }

  async createDecisionVersionAtomic(
    scope: DbContextScope,
    input: CreateDecisionAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string }> {
    assertDecisionFinancialInvariants(input.decision);
    return this.withTx((db) => {
      if (input.expectedParentVersion !== undefined) {
        const curRow = db
          .prepare(
            `SELECT version_number FROM mm_ws_decisions
             WHERE tenant_id = ? AND case_id = ?
             ORDER BY version_number DESC LIMIT 1`,
          )
          .get(scope.tenantId, input.decision.caseId) as { version_number?: number } | undefined;
        const currentVer = curRow?.version_number !== undefined ? Number(curRow.version_number) : null;
        if (currentVer !== input.expectedParentVersion) {
          throw new ConcurrencyConflictError(
            `Concurrent modification detected for ${input.decision.caseId}: expected version ${input.expectedParentVersion}, found ${currentVer}.`,
          );
        }
      }

      const d = input.decision;
      db.prepare(
        `INSERT INTO mm_ws_decisions (
          decision_id, tenant_id, client_id, case_id, campaign_id, version_number, parent_decision_id,
          model_version, optimizer_version, request_budget_usd, allocated_budget_usd, idempotency_key,
          status, category, summary, rationale, allocations_json, unallocated_budget_usd,
          decision_metrics_json, creative_recommendations_json, comparisons_json,
          evidence_refs_json, snapshot_hash, checks_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        d.decisionId,
        d.tenantId,
        d.clientId,
        d.caseId,
        d.campaignId,
        d.versionNumber,
        d.parentDecisionId,
        d.modelVersion,
        d.optimizerVersion,
        d.requestBudgetUsd,
        d.allocatedBudgetUsd,
        d.idempotencyKey,
        d.status,
        d.category,
        d.summary,
        d.rationale,
        JSON.stringify(d.allocations),
        d.unallocatedBudgetUsd,
        JSON.stringify(d.decisionMetrics),
        JSON.stringify(d.creativeRecommendations),
        JSON.stringify(d.comparisons),
        JSON.stringify(d.evidenceRefs),
        d.snapshotHash,
        JSON.stringify(d.checks),
        d.createdAt,
      );

      if (input.simulateFailureAfterDecisionInsert) {
        throw new Error('Simulated transaction failure after decision insert');
      }

      if (input.evidenceSnapshot) {
        const snap = input.evidenceSnapshot;
        const snapId = `snap_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        db.prepare(
          `INSERT INTO mm_ws_evidence_snapshots (
            snapshot_id, tenant_id, client_id, decision_id, case_id, snapshot_sha256,
            source_observation_ids_json, reporting_periods_json, evidence_payload_json,
            statistical_assumptions_json, uncertainty_summary_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          snapId,
          snap.tenantId,
          snap.clientId,
          snap.decisionId,
          snap.caseId,
          snap.snapshotSha256,
          JSON.stringify(snap.sourceObservationIds),
          JSON.stringify(snap.reportingPeriods),
          JSON.stringify(snap.evidencePayload),
          JSON.stringify(snap.statisticalAssumptions),
          JSON.stringify(snap.uncertaintySummary),
          d.createdAt,
        );
      }

      const auditId = input.audit.auditId ?? `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      db.prepare(
        `INSERT INTO mm_ws_audit (
          audit_id, tenant_id, client_id, decision_id, case_id, campaign_id, brand,
          version_number, from_status, to_status, actor, actor_role, event_type,
          reason_code, reason_text, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        auditId,
        input.audit.tenantId,
        input.audit.clientId,
        input.audit.decisionId,
        input.audit.caseId,
        input.audit.campaignId,
        input.audit.brand,
        input.audit.versionNumber,
        input.audit.fromStatus,
        input.audit.toStatus,
        input.audit.actor,
        input.audit.actorRole,
        input.audit.eventType,
        input.audit.reasonCode,
        input.audit.reasonText,
        JSON.stringify(input.audit.metadata ?? {}),
        input.audit.createdAt,
      );

      return { decision: d, auditId };
    });
  }

  async recordOutcomeAtomic(
    scope: DbContextScope,
    input: RecordOutcomeAtomicInput,
  ): Promise<{ decision: DecisionVersionRecord; auditId: string; outcomeId: string }> {
    assertDecisionFinancialInvariants(input.decision);
    return this.withTx((db) => {
      if (input.expectedParentVersion !== undefined) {
        const curRow = db
          .prepare(
            `SELECT version_number FROM mm_ws_decisions
             WHERE tenant_id = ? AND case_id = ?
             ORDER BY version_number DESC LIMIT 1`,
          )
          .get(scope.tenantId, input.decision.caseId) as { version_number?: number } | undefined;
        const currentVer = curRow?.version_number !== undefined ? Number(curRow.version_number) : null;
        if (currentVer !== input.expectedParentVersion) {
          throw new ConcurrencyConflictError(
            `Concurrent modification detected for ${input.decision.caseId}: expected version ${input.expectedParentVersion}, found ${currentVer}.`,
          );
        }
      }

      const d = input.decision;
      db.prepare(
        `INSERT INTO mm_ws_decisions (
          decision_id, tenant_id, client_id, case_id, campaign_id, version_number, parent_decision_id,
          model_version, optimizer_version, request_budget_usd, allocated_budget_usd, idempotency_key,
          status, category, summary, rationale, allocations_json, unallocated_budget_usd,
          decision_metrics_json, creative_recommendations_json, comparisons_json,
          evidence_refs_json, snapshot_hash, checks_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        d.decisionId,
        d.tenantId,
        d.clientId,
        d.caseId,
        d.campaignId,
        d.versionNumber,
        d.parentDecisionId,
        d.modelVersion,
        d.optimizerVersion,
        d.requestBudgetUsd,
        d.allocatedBudgetUsd,
        d.idempotencyKey,
        d.status,
        d.category,
        d.summary,
        d.rationale,
        JSON.stringify(d.allocations),
        d.unallocatedBudgetUsd,
        JSON.stringify(d.decisionMetrics),
        JSON.stringify(d.creativeRecommendations),
        JSON.stringify(d.comparisons),
        JSON.stringify(d.evidenceRefs),
        d.snapshotHash,
        JSON.stringify(d.checks),
        d.createdAt,
      );

      const auditId = input.audit.auditId ?? `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      db.prepare(
        `INSERT INTO mm_ws_audit (
          audit_id, tenant_id, client_id, decision_id, case_id, campaign_id, brand,
          version_number, from_status, to_status, actor, actor_role, event_type,
          reason_code, reason_text, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        auditId,
        input.audit.tenantId,
        input.audit.clientId,
        input.audit.decisionId,
        input.audit.caseId,
        input.audit.campaignId,
        input.audit.brand,
        input.audit.versionNumber,
        input.audit.fromStatus,
        input.audit.toStatus,
        input.audit.actor,
        input.audit.actorRole,
        input.audit.eventType,
        input.audit.reasonCode,
        input.audit.reasonText,
        JSON.stringify(input.audit.metadata ?? {}),
        input.audit.createdAt,
      );

      const outcomeId = input.outcome.outcomeId ?? `out_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      db.prepare(
        `INSERT INTO mm_ws_outcomes (
          outcome_id, tenant_id, client_id, campaign_id, decision_id, case_id,
          observed_spend_usd, qualifying_outcomes, observed_primary_value,
          observed_secondary_pct, met_secondary_limit, window_start, window_end,
          notes, recorded_by, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        outcomeId,
        input.outcome.tenantId,
        input.outcome.clientId,
        input.outcome.campaignId,
        input.outcome.decisionId,
        input.outcome.caseId,
        input.outcome.observedSpendUsd,
        input.outcome.qualifyingOutcomes,
        input.outcome.observedPrimaryValue,
        input.outcome.observedSecondaryPct,
        input.outcome.metSecondaryLimit === null ? null : input.outcome.metSecondaryLimit ? 1 : 0,
        input.outcome.windowStart,
        input.outcome.windowEnd,
        input.outcome.notes,
        input.outcome.recordedBy,
        input.outcome.recordedAt,
      );

      return { decision: d, auditId, outcomeId };
    });
  }

  async listAuditTrailForCase(scope: DbContextScope, caseId: string): Promise<AuditEventRecord[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT * FROM mm_ws_audit WHERE tenant_id = ? AND case_id = ?${cf.clause} ORDER BY created_at ASC, rowid ASC`,
      )
      .all(scope.tenantId, caseId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => mapAuditRow(r));
  }

  async listRecentAudit(scope: DbContextScope, limit = 250): Promise<AuditEventRecord[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT * FROM mm_ws_audit WHERE tenant_id = ?${cf.clause} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(scope.tenantId, ...cf.params, Math.min(1000, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => mapAuditRow(r));
  }

  async listOutcomesForCase(scope: DbContextScope, caseId: string): Promise<ActualOutcomeView[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT * FROM mm_ws_outcomes WHERE tenant_id = ? AND case_id = ?${cf.clause} ORDER BY recorded_at DESC`,
      )
      .all(scope.tenantId, caseId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => mapOutcomeRow(r));
  }

  async listAllOutcomes(scope: DbContextScope): Promise<ActualOutcomeView[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(`SELECT * FROM mm_ws_outcomes WHERE tenant_id = ?${cf.clause} ORDER BY recorded_at DESC`)
      .all(scope.tenantId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => mapOutcomeRow(r));
  }

  async listDecisionSummaries(
    scope: DbContextScope,
  ): Promise<Array<{ decisionId: string; summary: string; unallocatedBudgetUsd: number }>> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT decision_id, summary, unallocated_budget_usd FROM mm_ws_decisions WHERE tenant_id = ?${cf.clause}`,
      )
      .all(scope.tenantId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      decisionId: String(r.decision_id),
      summary: String(r.summary),
      unallocatedBudgetUsd: Number(r.unallocated_budget_usd),
    }));
  }

  async saveScenario(_scope: DbContextScope, scenario: BudgetScenarioView): Promise<BudgetScenarioView> {
    return this.withTx((db) => {
      db.prepare(
        `INSERT INTO mm_ws_scenarios (
          scenario_id, tenant_id, client_id, campaign_id, case_id, name,
          scenario_kind, allocations_json, unallocated_budget_usd, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        scenario.scenarioId,
        scenario.tenantId,
        scenario.clientId,
        scenario.campaignId,
        scenario.caseId,
        scenario.name,
        scenario.scenarioKind,
        JSON.stringify(scenario.allocations),
        scenario.unallocatedBudgetUsd,
        scenario.notes,
        scenario.createdBy,
        scenario.createdAt,
      );
      return scenario;
    });
  }

  async listScenariosForCase(scope: DbContextScope, caseId: string): Promise<BudgetScenarioView[]> {
    const db = this.getDb();
    const cf = this.clientFilterClause(scope);
    const rows = db
      .prepare(
        `SELECT * FROM mm_ws_scenarios WHERE tenant_id = ? AND case_id = ?${cf.clause} ORDER BY created_at DESC`,
      )
      .all(scope.tenantId, caseId, ...cf.params) as Array<Record<string, unknown>>;
    return rows.map((r) => mapScenarioRow(r));
  }

  async saveImportBatchAtomic(_scope: DbContextScope, batch: ImportBatchPersistencePayload): Promise<void> {
    this.withTx((db) => {
      db.prepare(
        `INSERT INTO request_import_batches (
          batch_id, tenant_id, source_name, dataset_version, content_sha256, imported_by,
          total_rows, valid_rows, invalid_rows, duplicate_rows, rejected_rows,
          processing_duration_ms, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        batch.batchId,
        batch.tenantId,
        batch.sourceName,
        batch.datasetVersion,
        batch.contentSha256,
        batch.importedBy,
        batch.totalRows,
        batch.validRows,
        batch.invalidRows,
        batch.duplicateRows,
        batch.rejectedRows,
        batch.processingDurationMs,
        batch.status,
        batch.createdAt,
      );

      const reqStmt = db.prepare(
        `INSERT INTO ingested_marketing_requests (
          request_pk, tenant_id, batch_id, case_id, client_id, campaign_id,
          dataset_version, budget_usd, primary_objective, secondary_constraint,
          as_of_date, decision_deadline, processing_status, original_request_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'validated', ?, ?)`,
      );
      for (const req of batch.validRequests) {
        reqStmt.run(
          req.requestPk,
          batch.tenantId,
          batch.batchId,
          req.caseId,
          req.clientId,
          req.campaignId,
          batch.datasetVersion,
          req.budgetUsd,
          req.primaryObjective,
          req.secondaryConstraint,
          req.asOfDate,
          req.decisionDeadline,
          JSON.stringify(req.originalRequest),
          batch.createdAt,
        );
      }

      const errStmt = db.prepare(
        `INSERT INTO request_import_errors (
          error_id, tenant_id, batch_id, row_number, case_id, error_code,
          error_message, raw_row_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const err of batch.errors) {
        errStmt.run(
          err.errorId,
          batch.tenantId,
          batch.batchId,
          err.rowNumber,
          err.caseId,
          err.errorCode,
          err.errorMessage,
          JSON.stringify(err.rawRow),
          batch.createdAt,
        );
      }
    });
  }

  async listImportBatches(scope: DbContextScope, limit = 50): Promise<Array<Record<string, unknown>>> {
    const db = this.getDb();
    return db
      .prepare(`SELECT * FROM request_import_batches WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(scope.tenantId, Math.min(200, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }

  async getImportBatchErrors(scope: DbContextScope, batchId: string): Promise<Array<Record<string, unknown>>> {
    const db = this.getDb();
    return db
      .prepare(
        `SELECT * FROM request_import_errors WHERE tenant_id = ? AND batch_id = ? ORDER BY row_number ASC`,
      )
      .all(scope.tenantId, batchId) as Array<Record<string, unknown>>;
  }

  async saveEvaluationRecord(_scope: DbContextScope, record: EvaluationPersistenceRecord): Promise<void> {
    this.withTx((db) => {
      db.prepare(
        `INSERT INTO evaluation_records (
          evaluation_id, tenant_id, dataset_version, model_version, optimizer_version,
          scope, total_cases, passed_cases, failed_cases, metrics_json,
          validation_results_json, executed_by, executed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.evaluationId,
        record.tenantId,
        record.datasetVersion,
        record.modelVersion,
        record.optimizerVersion,
        record.scope,
        record.totalCases,
        record.passedCases,
        record.failedCases,
        JSON.stringify(record.metrics),
        JSON.stringify(record.validationResults),
        record.executedBy,
        record.executedAt,
      );
    });
  }

  async listEvaluationRecords(scope: DbContextScope, limit = 25): Promise<EvaluationPersistenceRecord[]> {
    const db = this.getDb();
    const rows = db
      .prepare(`SELECT * FROM evaluation_records WHERE tenant_id = ? ORDER BY executed_at DESC LIMIT ?`)
      .all(scope.tenantId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      evaluationId: String(r.evaluation_id),
      tenantId: String(r.tenant_id),
      datasetVersion: String(r.dataset_version),
      modelVersion: String(r.model_version),
      optimizerVersion: String(r.optimizer_version),
      scope: String(r.scope) as EvaluationPersistenceRecord['scope'],
      totalCases: Number(r.total_cases),
      passedCases: Number(r.passed_cases),
      failedCases: Number(r.failed_cases),
      metrics: parseJsonSafe<Record<string, unknown>>(r.metrics_json, {}),
      validationResults: parseJsonSafe<unknown[]>(r.validation_results_json, []),
      executedBy: String(r.executed_by),
      executedAt: String(r.executed_at),
    }));
  }

  async getIdempotencyRecord(tenantId: string, route: string, key: string): Promise<IdempotencyRecord | null> {
    const db = this.getDb();
    const now = new Date().toISOString();
    const r = db
      .prepare(
        `SELECT * FROM idempotency_records
         WHERE tenant_id = ? AND route = ? AND idempotency_key = ? AND expires_at > ?
         LIMIT 1`,
      )
      .get(tenantId, route, key, now) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      idempotencyKey: String(r.idempotency_key),
      tenantId: String(r.tenant_id),
      route: String(r.route),
      requestHash: String(r.request_hash),
      statusCode: Number(r.status_code),
      responseBody: parseJsonSafe<unknown>(r.response_json, null),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
    };
  }

  async saveIdempotencyRecord(record: IdempotencyRecord): Promise<void> {
    this.withTx((db) => {
      db.prepare(
        `INSERT OR IGNORE INTO idempotency_records (
          idempotency_key, tenant_id, route, request_hash, status_code, response_json, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.idempotencyKey,
        record.tenantId,
        record.route,
        record.requestHash,
        record.statusCode,
        JSON.stringify(record.responseBody),
        record.createdAt,
        record.expiresAt,
      );
    });
  }

  async recordSecurityAuditLog(entry: SecurityAuditLogInput): Promise<void> {
    const db = this.getDb();
    const id = `sec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    db.prepare(
      `INSERT INTO security_audit_logs (
        audit_log_id, tenant_id, client_id, actor_id, actor_role, action, resource_type,
        resource_id, http_method, route, status_code, ip_hash, idempotency_key, detail_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      entry.tenantId,
      entry.clientId,
      entry.actorId,
      entry.actorRole,
      entry.action,
      entry.resourceType,
      entry.resourceId,
      entry.httpMethod,
      entry.route,
      entry.statusCode,
      entry.ipHash,
      entry.idempotencyKey,
      JSON.stringify(entry.detail ?? {}),
      new Date().toISOString(),
    );
  }

  async listSecurityAuditLogs(tenantId: string, limit = 100): Promise<Array<Record<string, unknown>>> {
    const db = this.getDb();
    return db
      .prepare(`SELECT * FROM security_audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, Math.min(500, Math.max(1, limit))) as Array<Record<string, unknown>>;
  }
}

export async function createWorkspaceRepository(
  config: ValidatedEnvironmentConfig,
  workspaceRoot: string,
): Promise<WorkspaceRepository> {
  if (config.databaseMode === 'postgres') {
    const pgRepo = new PostgresWorkspaceRepository(config, workspaceRoot);
    await pgRepo.init();
    return pgRepo;
  }
  const sqliteRepo = new SqliteWorkspaceRepository(config.sqlitePath);
  await sqliteRepo.init();
  return sqliteRepo;
}
