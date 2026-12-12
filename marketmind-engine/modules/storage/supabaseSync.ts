import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { MountedHackerrankDataset } from '../ingestion/hackerrankBridge';

export interface SupabaseHealthStatus {
  configured: boolean;
  connected: boolean;
  projectRef: string | null;
  decisionRows: number | null;
  campaignRows: number | null;
}

export interface SyncedDecisionPayload {
  decisionId: string;
  caseId: string;
  campaignId: string;
  versionNumber: number;
  parentDecisionId: string | null;
  status: string;
  category: string;
  summary: string;
  rationale: string;
  allocations: unknown;
  unallocatedBudgetUsd: number;
  decisionMetrics: unknown;
  creativeRecommendations: unknown;
  comparisons: unknown;
  evidenceRefs: unknown;
  snapshotHash: string;
  checks: unknown;
  createdAt: string;
}

export interface SyncedAuditPayload {
  auditId: string;
  decisionId: string;
  caseId: string;
  campaignId: string;
  brand: string;
  versionNumber: number;
  fromStatus: string | null;
  toStatus: string;
  actor: string;
  eventType: string;
  reasonCode: string | null;
  reasonText: string | null;
  createdAt: string;
}

export interface SyncedScenarioPayload {
  scenarioId: string;
  caseId: string;
  name: string;
  scenarioKind: string;
  allocations: unknown;
  unallocatedBudgetUsd: number;
  notes: string | null;
  createdAt: string;
}

export interface SyncedOutcomePayload {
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

export class SupabaseWorkspaceBridge {
  private readonly client: SupabaseClient | null = null;
  private readonly projectRef: string | null = null;

  constructor() {
    const url = process.env.SUPABASE_URL?.trim();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    const explicitRef = process.env.SUPABASE_PROJECT_REF?.trim();

    if (url) {
      const hostMatch = url.match(/https?:\/\/([a-z0-9-]+)\.supabase\.co/i);
      this.projectRef = explicitRef || hostMatch?.[1] || null;
    }

    if (url && key) {
      this.client = createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });
    }
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  async ping(): Promise<SupabaseHealthStatus> {
    if (!this.client) {
      return {
        configured: false,
        connected: false,
        projectRef: this.projectRef,
        decisionRows: null,
        campaignRows: null,
      };
    }

    try {
      const [decRes, campRes] = await Promise.all([
        this.client.from('mm_ws_decisions').select('decision_id', { count: 'exact', head: true }),
        this.client.from('campaigns').select('campaign_id', { count: 'exact', head: true }),
      ]);

      if (decRes.error && campRes.error) {
        return {
          configured: true,
          connected: false,
          projectRef: this.projectRef,
          decisionRows: null,
          campaignRows: null,
        };
      }

      return {
        configured: true,
        connected: true,
        projectRef: this.projectRef,
        decisionRows: decRes.error ? null : (decRes.count ?? 0),
        campaignRows: campRes.error ? null : (campRes.count ?? 0),
      };
    } catch {
      return {
        configured: true,
        connected: false,
        projectRef: this.projectRef,
        decisionRows: null,
        campaignRows: null,
      };
    }
  }

  async seedCatalogSnapshot(dataset: MountedHackerrankDataset): Promise<void> {
    if (!this.client) return;
    try {
      const tenantId = 'mm_default';
      await this.client
        .from('tenants')
        .upsert(
          { tenant_id: tenantId, name: 'MarketMind Workspace', slug: 'marketmind-default' },
          { onConflict: 'tenant_id' },
        );

      const clientMap = new Map<string, { client_id: string; tenant_id: string; name: string }>();
      for (const c of dataset.campaigns) {
        if (!clientMap.has(c.clientId)) {
          clientMap.set(c.clientId, {
            client_id: c.clientId,
            tenant_id: tenantId,
            name: c.brand || c.clientId,
          });
        }
      }
      await this.client
        .from('clients')
        .upsert(Array.from(clientMap.values()), { onConflict: 'client_id' });

      const campRows = dataset.campaigns.map((c) => ({
        campaign_id: c.campaignId,
        tenant_id: tenantId,
        client_id: c.clientId,
        title: c.title,
        brand: c.brand,
        brief_summary: c.briefSummary,
        objective_summary: c.objectiveSummary,
        qualifying_outcome_definition: c.qualifyingOutcomeDefinition,
        total_budget_usd: c.totalBudgetUsd,
        testing_allowance_usd: c.testingAllowanceUsd,
        currency: 'USD',
        decision_deadline_rule: c.decisionDeadlineRule,
      }));
      await this.client
        .from('campaigns')
        .upsert(campRows, { onConflict: 'campaign_id' });
    } catch {
      // Do not crash synchronous workspace startup on transient network error
    }
  }

  async syncInitialSeedBatch(
    decisions: SyncedDecisionPayload[],
    audits: SyncedAuditPayload[],
  ): Promise<void> {
    if (!this.client || decisions.length === 0) return;
    try {
      const { count } = await this.client
        .from('mm_ws_decisions')
        .select('decision_id', { count: 'exact', head: true });
      if ((count ?? 0) >= decisions.length) return;

      await this.client.from('mm_ws_decisions').upsert(
        decisions.map((rec) => ({
          decision_id: rec.decisionId,
          case_id: rec.caseId,
          campaign_id: rec.campaignId,
          version_number: rec.versionNumber,
          parent_decision_id: rec.parentDecisionId,
          status: rec.status,
          category: rec.category,
          summary: rec.summary,
          rationale: rec.rationale,
          allocations_json: rec.allocations,
          unallocated_budget_usd: rec.unallocatedBudgetUsd,
          decision_metrics_json: rec.decisionMetrics,
          creative_recommendations_json: rec.creativeRecommendations,
          comparisons_json: rec.comparisons,
          evidence_refs_json: rec.evidenceRefs,
          snapshot_hash: rec.snapshotHash,
          checks_json: rec.checks,
          created_at: rec.createdAt,
        })),
        { onConflict: 'decision_id' },
      );

      if (audits.length > 0) {
        await this.client.from('mm_ws_audit').upsert(
          audits.map((a) => ({
            audit_id: a.auditId,
            decision_id: a.decisionId,
            case_id: a.caseId,
            campaign_id: a.campaignId,
            brand: a.brand,
            version_number: a.versionNumber,
            from_status: a.fromStatus,
            to_status: a.toStatus,
            actor: a.actor,
            event_type: a.eventType,
            reason_code: a.reasonCode,
            reason_text: a.reasonText,
            created_at: a.createdAt,
          })),
          { onConflict: 'audit_id' },
        );
      }
    } catch {
      // Keep local SQLite responsive
    }
  }

  async syncDecisionAndAudit(
    rec: SyncedDecisionPayload,
    audit: SyncedAuditPayload,
  ): Promise<void> {
    if (!this.client) return;
    try {
      await Promise.all([
        this.client.from('mm_ws_decisions').upsert(
          {
            decision_id: rec.decisionId,
            case_id: rec.caseId,
            campaign_id: rec.campaignId,
            version_number: rec.versionNumber,
            parent_decision_id: rec.parentDecisionId,
            status: rec.status,
            category: rec.category,
            summary: rec.summary,
            rationale: rec.rationale,
            allocations_json: rec.allocations,
            unallocated_budget_usd: rec.unallocatedBudgetUsd,
            decision_metrics_json: rec.decisionMetrics,
            creative_recommendations_json: rec.creativeRecommendations,
            comparisons_json: rec.comparisons,
            evidence_refs_json: rec.evidenceRefs,
            snapshot_hash: rec.snapshotHash,
            checks_json: rec.checks,
            created_at: rec.createdAt,
          },
          { onConflict: 'decision_id' },
        ),
        this.client.from('mm_ws_audit').upsert(
          {
            audit_id: audit.auditId,
            decision_id: audit.decisionId,
            case_id: audit.caseId,
            campaign_id: audit.campaignId,
            brand: audit.brand,
            version_number: audit.versionNumber,
            from_status: audit.fromStatus,
            to_status: audit.toStatus,
            actor: audit.actor,
            event_type: audit.eventType,
            reason_code: audit.reasonCode,
            reason_text: audit.reasonText,
            created_at: audit.createdAt,
          },
          { onConflict: 'audit_id' },
        ),
      ]);
    } catch {
      // Never swallow local persistence on transient network drop
    }
  }

  async syncScenario(scenario: SyncedScenarioPayload): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.from('mm_ws_scenarios').upsert(
        {
          scenario_id: scenario.scenarioId,
          case_id: scenario.caseId,
          name: scenario.name,
          scenario_kind: scenario.scenarioKind,
          allocations_json: scenario.allocations,
          unallocated_budget_usd: scenario.unallocatedBudgetUsd,
          notes: scenario.notes,
          created_at: scenario.createdAt,
        },
        { onConflict: 'scenario_id' },
      );
    } catch {
      // ignore network timeout
    }
  }

  async syncOutcome(outcome: SyncedOutcomePayload): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.from('mm_ws_outcomes').upsert(
        {
          outcome_id: outcome.outcomeId,
          decision_id: outcome.decisionId,
          case_id: outcome.caseId,
          observed_spend_usd: outcome.observedSpendUsd,
          qualifying_outcomes: outcome.qualifyingOutcomes,
          observed_primary_value: outcome.observedPrimaryValue,
          observed_secondary_pct: outcome.observedSecondaryPct,
          met_secondary_limit: outcome.metSecondaryLimit,
          window_start: outcome.windowStart,
          window_end: outcome.windowEnd,
          notes: outcome.notes,
          recorded_at: outcome.recordedAt,
        },
        { onConflict: 'outcome_id' },
      );
    } catch {
      // ignore network timeout
    }
  }
}
