import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ClientBriefRecord,
  CreativeRecord,
  EvidenceStore,
  MarketingRequest,
  PerformanceRecord,
  PrimaryObjective,
} from '../domain/types';
import { parseCsv } from './csvParser';
import { inferClientId, validateAndParseRequest } from './requestParser';

export interface CampaignCatalogItem {
  campaignId: string;
  clientId: string;
  brand: string;
  title: string;
  briefSummary: string;
  briefMarkdown: string;
  objectiveSummary: string;
  qualifyingOutcomeDefinition: string;
  totalBudgetUsd: number | null;
  testingAllowanceUsd: number | null;
  decisionDeadlineRule: string | null;
  sourceFile: string;
}

export interface CreativeAssetItem {
  adId: string;
  campaignId: string;
  adSource: 'campaign' | 'peer';
  brand: string;
  adCopy: string | null;
  cta: string | null;
  mediaType: 'image' | 'video' | 'carousel' | 'text_only';
  mediaPaths: string[];
}

export interface ScopeCatalogItem {
  scopeId: string;
  caseId: string | null;
  country: string;
  region: string | null;
  audience: string;
  platform: string;
  channel: string;
  device: string | null;
  os: string | null;
  language: string | null;
  ageBand: string | null;
  eligible: boolean | null;
  maxSpendUsd: number | null;
}

export interface DeliveryCatalogItem {
  deliveryId: string;
  scopeId: string;
  adId: string;
  deliveryDate: string;
  impressions: number;
  clicks: number;
  interactions: number | null;
  videoStarts: number | null;
  spendUsd: number;
}

export interface OutcomeCatalogItem {
  reportId: string;
  deliveryId: string;
  event: string;
  stage: 'funnel' | 'outcome';
  count: number | null;
  reportedOn: string;
  settlesOn: string | null;
  measurementDefinition: string | null;
}

export interface SecondaryCatalogItem {
  reportId: string;
  deliveryId: string;
  metric: string;
  numerator: number | null;
  denominator: number | null;
  windowDays: number;
  reportedOn: string;
  settlesOn: string | null;
}

export interface AbTestCatalogItem {
  comparisonId: string;
  armId: string;
  deliveryId: string;
  assignmentMethod: string;
  changedElement: string;
  heldFixed: string;
  reportedOn: string;
}

export interface AdLimitCatalogItem {
  limitId: string;
  scopeId: string;
  adId: string;
  maxSpendUsd: number | null;
  remainingCapacity: number | null;
  effectiveOn: string;
  reportedOn: string;
  reason: string;
}

export interface VideoSegmentCatalogItem {
  segmentReportId: string;
  deliveryId: string;
  segmentStartMs: number;
  segmentEndMs: number;
  playbacksAtStart: number;
  playbacksAtEnd: number;
  ctaClicks: number | null;
  reportedOn: string;
}

export interface WorkedSamplePlan {
  caseId: string;
  allocations: Array<{ adVariantId: string; scopeId: string; allocationUsd: number }>;
  unallocatedBudgetUsd: number;
  decisionMetrics: Array<Record<string, unknown>>;
  creativeRecommendations: Array<Record<string, unknown>>;
  comparisons: Array<Record<string, unknown>>;
  evidenceRefs: Array<{ source_id: string; detail: string }>;
  rationale: string;
}

export interface MountedHackerrankDataset {
  datasetDir: string;
  campaigns: CampaignCatalogItem[];
  creatives: CreativeAssetItem[];
  scopes: ScopeCatalogItem[];
  deliveries: DeliveryCatalogItem[];
  outcomes: OutcomeCatalogItem[];
  secondaries: SecondaryCatalogItem[];
  abTests: AbTestCatalogItem[];
  adLimits: AdLimitCatalogItem[];
  videoSegments: VideoSegmentCatalogItem[];
  sampleRequests: MarketingRequest[];
  scoredRequests: MarketingRequest[];
  workedPlans: Map<string, WorkedSamplePlan>;
  evidenceStore: EvidenceStore;
}

export function resolveHackerrankDatasetDir(workspaceRoot: string): string | null {
  const candidates = [
    process.env.MARKETMIND_DATASET_DIR,
    path.resolve(workspaceRoot, '../hackerrank-orchestrate-december26/dataset'),
    path.resolve(workspaceRoot, 'dataset'),
    path.resolve('C:/Users/gokul/.gemini/antigravity/scratch/hackerrank-orchestrate-december26/dataset'),
  ].filter((c): c is string => Boolean(c && c.trim()));

  for (const cand of candidates) {
    if (fs.existsSync(path.join(cand, 'ads.sqlite')) && fs.existsSync(path.join(cand, 'campaign_briefs'))) {
      return cand;
    }
  }
  return null;
}

function parseBriefFile(filePath: string): CampaignCatalogItem | null {
  const md = fs.readFileSync(filePath, 'utf-8');
  const lines = md.split(/\r?\n/).map((l) => l.trim());
  const titleLine = lines.find((l) => l.startsWith('# ')) ?? '';
  const title = titleLine.replace(/^#\s*/, '').trim() || path.basename(filePath, '.md');
  const brand = title.split('·')[0].trim();
  const cidLine = lines.find((l) => l.includes('Campaign ID') && l.includes('`'));
  const campaignId = cidLine?.split('`')[1]?.trim() ?? '';
  if (!campaignId) return null;

  let section = '';
  const about: string[] = [];
  let primaryMetric = '';
  let qualifying = '';
  let totalBudget: number | null = null;
  let testingAllowance: number | null = null;
  let deadlineRule: string | null = null;

  for (const l of lines) {
    if (l.startsWith('## ')) {
      section = l.replace(/^##\s*/, '').trim();
      continue;
    }
    if (!l) continue;
    if (section.toLowerCase() === 'what the campaign is about') {
      about.push(l);
    } else if (l.includes('**Primary metric**')) {
      primaryMetric = l.replace('- **Primary metric**', '').trim();
    } else if (l.includes('**Qualifying outcome**')) {
      qualifying = l.replace('- **Qualifying outcome**', '').trim();
    } else if (l.includes('**Total budget**')) {
      const m = l.match(/USD\s*([\d,.]+)/i);
      if (m) totalBudget = Number(m[1].replace(/,/g, ''));
    } else if (l.includes('**Testing allowance**')) {
      const m = l.match(/USD\s*([\d,.]+)/i);
      if (m) testingAllowance = Number(m[1].replace(/,/g, ''));
    } else if (l.includes('**Decision deadline**')) {
      deadlineRule = l.replace('- **Decision deadline**', '').trim();
    }
  }

  return {
    campaignId,
    clientId: inferClientId(campaignId),
    brand,
    title,
    briefSummary: about.join(' '),
    briefMarkdown: md,
    objectiveSummary: primaryMetric,
    qualifyingOutcomeDefinition: qualifying,
    totalBudgetUsd: totalBudget,
    testingAllowanceUsd: testingAllowance,
    decisionDeadlineRule: deadlineRule,
    sourceFile: `campaign_briefs/${path.basename(filePath)}`,
  };
}

function loadRequestsCsv(csvPath: string): MarketingRequest[] {
  if (!fs.existsSync(csvPath)) return [];
  const { rows } = parseCsv(fs.readFileSync(csvPath, 'utf-8'));
  const parsed: MarketingRequest[] = [];
  for (const row of rows) {
    try {
      parsed.push(
        validateAndParseRequest({
          case_id: row.case_id ?? '',
          campaign_id: row.campaign_id ?? '',
          question: row.question ?? '',
          as_of: row.as_of ?? '',
          decision_deadline: row.decision_deadline ?? '',
          budget_usd: row.budget_usd ?? '',
          objective: row.objective ?? '',
          success_event: row.success_event ?? '',
          outcome_value_usd: row.outcome_value_usd ?? '',
          incentive_cost_usd: row.incentive_cost_usd ?? '',
          secondary_metric: row.secondary_metric ?? '',
          secondary_operator: row.secondary_operator ?? '',
          secondary_limit_pct: row.secondary_limit_pct ?? '',
        }),
      );
    } catch {
      // Malformed rows never silently fabricate data; skip invalid row from catalog
    }
  }
  return parsed;
}

export async function loadMountedHackerrankDataset(workspaceRoot: string): Promise<MountedHackerrankDataset | null> {
  const datasetDir = resolveHackerrankDatasetDir(workspaceRoot);
  if (!datasetDir) return null;

  const sqliteMod = await import('node:sqlite');
  const openRead = (name: string) =>
    new sqliteMod.DatabaseSync(path.join(datasetDir, name), { readOnly: true });

  // 1. Campaign briefs
  const briefsDir = path.join(datasetDir, 'campaign_briefs');
  const campaigns: CampaignCatalogItem[] = fs
    .readdirSync(briefsDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parseBriefFile(path.join(briefsDir, f)))
    .filter((c): c is CampaignCatalogItem => c !== null)
    .sort((a, b) => a.campaignId.localeCompare(b.campaignId));

  // 2. Ads & Creatives
  const adsDb = openRead('ads.sqlite');
  const rawAds = adsDb
    .prepare('SELECT ad_id, campaign_id, ad_copy, cta, media_path, ad_source, brand FROM ads')
    .all() as Array<{
    ad_id: string;
    campaign_id: string;
    ad_copy: string | null;
    cta: string | null;
    media_path: string;
    ad_source: 'campaign' | 'peer';
    brand: string;
  }>;
  adsDb.close();

  const creatives: CreativeAssetItem[] = rawAds.map((a) => {
    const mediaPaths = (a.media_path ?? '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const mediaType: CreativeAssetItem['mediaType'] =
      mediaPaths.length === 0
        ? 'text_only'
        : mediaPaths.length > 1
          ? 'carousel'
          : mediaPaths[0].toLowerCase().endsWith('.mp4')
            ? 'video'
            : 'image';
    return {
      adId: a.ad_id,
      campaignId: a.campaign_id,
      adSource: a.ad_source,
      brand: a.brand,
      adCopy: a.ad_copy,
      cta: a.cta,
      mediaType,
      mediaPaths,
    };
  });

  // 3. Scopes
  const scopesDb = openRead('case_scopes.sqlite');
  const rawScopes = scopesDb
    .prepare(
      'SELECT scope_id, case_id, country, region, audience, platform, channel, device, os, language, age_band, eligible, max_spend_usd FROM case_scopes',
    )
    .all() as Array<Record<string, unknown>>;
  scopesDb.close();

  const scopes: ScopeCatalogItem[] = rawScopes.map((s) => ({
    scopeId: String(s.scope_id),
    caseId: s.case_id ? String(s.case_id) : null,
    country: String(s.country),
    region: s.region ? String(s.region) : null,
    audience: String(s.audience),
    platform: String(s.platform),
    channel: String(s.channel),
    device: s.device ? String(s.device) : null,
    os: s.os ? String(s.os) : null,
    language: s.language ? String(s.language) : null,
    ageBand: s.age_band ? String(s.age_band) : null,
    eligible: s.eligible === null || s.eligible === undefined ? null : Number(s.eligible) === 1,
    maxSpendUsd:
      s.max_spend_usd === null || s.max_spend_usd === undefined ? null : Number(s.max_spend_usd),
  }));

  // 4. Deliveries
  const delDb = openRead('delivery_report.sqlite');
  const rawDeliveries = delDb
    .prepare(
      'SELECT delivery_id, scope_id, delivery_date, impressions, clicks, interactions, video_starts, spend_usd, ad_id FROM delivery_report',
    )
    .all() as Array<Record<string, unknown>>;
  delDb.close();
  const deliveries: DeliveryCatalogItem[] = rawDeliveries.map((d) => ({
    deliveryId: String(d.delivery_id),
    scopeId: String(d.scope_id),
    adId: String(d.ad_id),
    deliveryDate: String(d.delivery_date),
    impressions: Number(d.impressions),
    clicks: Number(d.clicks),
    interactions: d.interactions === null || d.interactions === undefined ? null : Number(d.interactions),
    videoStarts: d.video_starts === null || d.video_starts === undefined ? null : Number(d.video_starts),
    spendUsd: Number(d.spend_usd),
  }));

  // 5. Outcomes
  const outDb = openRead('outcome_reports.sqlite');
  const rawOutcomes = outDb
    .prepare(
      'SELECT report_id, delivery_id, event, stage, count, reported_on, settles_on, measurement_definition FROM outcome_reports',
    )
    .all() as Array<Record<string, unknown>>;
  outDb.close();
  const outcomes: OutcomeCatalogItem[] = rawOutcomes.map((o) => ({
    reportId: String(o.report_id),
    deliveryId: String(o.delivery_id),
    event: String(o.event),
    stage: String(o.stage) as 'funnel' | 'outcome',
    count: o.count === null || o.count === undefined ? null : Number(o.count),
    reportedOn: String(o.reported_on),
    settlesOn: o.settles_on ? String(o.settles_on) : null,
    measurementDefinition: o.measurement_definition ? String(o.measurement_definition) : null,
  }));

  // 6. Secondary reports
  const secDb = openRead('secondary_reports.sqlite');
  const rawSec = secDb
    .prepare(
      'SELECT report_id, delivery_id, metric, numerator, denominator, window_days, reported_on, settles_on FROM secondary_reports',
    )
    .all() as Array<Record<string, unknown>>;
  secDb.close();
  const secondaries: SecondaryCatalogItem[] = rawSec.map((s) => ({
    reportId: String(s.report_id),
    deliveryId: String(s.delivery_id),
    metric: String(s.metric),
    numerator: s.numerator === null || s.numerator === undefined ? null : Number(s.numerator),
    denominator: s.denominator === null || s.denominator === undefined ? null : Number(s.denominator),
    windowDays: Number(s.window_days),
    reportedOn: String(s.reported_on),
    settlesOn: s.settles_on ? String(s.settles_on) : null,
  }));

  // 7. A/B Tests
  const abDb = openRead('ab_tests.sqlite');
  const rawAb = abDb
    .prepare(
      'SELECT comparison_id, arm_id, delivery_id, assignment_method, changed_element, held_fixed, reported_on FROM ab_tests',
    )
    .all() as Array<Record<string, unknown>>;
  abDb.close();
  const abTests: AbTestCatalogItem[] = rawAb.map((t) => ({
    comparisonId: String(t.comparison_id),
    armId: String(t.arm_id),
    deliveryId: String(t.delivery_id),
    assignmentMethod: String(t.assignment_method),
    changedElement: String(t.changed_element),
    heldFixed: String(t.held_fixed),
    reportedOn: String(t.reported_on),
  }));

  // 8. Ad limits
  const limDb = openRead('ad_limits.sqlite');
  const rawLimits = limDb
    .prepare(
      'SELECT limit_id, scope_id, ad_id, max_spend_usd, remaining_capacity, effective_on, reported_on, reason FROM ad_limits',
    )
    .all() as Array<Record<string, unknown>>;
  limDb.close();
  const adLimits: AdLimitCatalogItem[] = rawLimits.map((l) => ({
    limitId: String(l.limit_id),
    scopeId: String(l.scope_id),
    adId: String(l.ad_id),
    maxSpendUsd:
      l.max_spend_usd === null || l.max_spend_usd === undefined ? null : Number(l.max_spend_usd),
    remainingCapacity:
      l.remaining_capacity === null || l.remaining_capacity === undefined
        ? null
        : Number(l.remaining_capacity),
    effectiveOn: String(l.effective_on),
    reportedOn: String(l.reported_on),
    reason: String(l.reason),
  }));

  // 9. Video segments
  const vidDb = openRead('video_segment_metrics.sqlite');
  const rawVids = vidDb
    .prepare(
      'SELECT segment_report_id, delivery_id, segment_start_ms, segment_end_ms, playbacks_at_start, playbacks_at_end, cta_clicks, reported_on FROM video_segment_metrics',
    )
    .all() as Array<Record<string, unknown>>;
  vidDb.close();
  const videoSegments: VideoSegmentCatalogItem[] = rawVids.map((v) => ({
    segmentReportId: String(v.segment_report_id),
    deliveryId: String(v.delivery_id),
    segmentStartMs: Number(v.segment_start_ms),
    segmentEndMs: Number(v.segment_end_ms),
    playbacksAtStart: Number(v.playbacks_at_start),
    playbacksAtEnd: Number(v.playbacks_at_end),
    ctaClicks: v.cta_clicks === null || v.cta_clicks === undefined ? null : Number(v.cta_clicks),
    reportedOn: String(v.reported_on),
  }));

  // 10. Requests + Worked Plans
  const sampleRequests = loadRequestsCsv(path.join(datasetDir, 'sample_marketing_requests.csv'));
  const scoredRequests = loadRequestsCsv(path.join(datasetDir, 'marketing_requests.csv'));

  const workedPlans = new Map<string, WorkedSamplePlan>();
  for (const outPath of [
    path.join(datasetDir, 'sample_output.csv'),
    path.resolve(datasetDir, '../output.csv'),
  ]) {
    if (!fs.existsSync(outPath)) continue;
    const { rows } = parseCsv(fs.readFileSync(outPath, 'utf-8'));
    for (const r of rows) {
      const caseId = (r.case_id ?? '').trim();
      if (!caseId || workedPlans.has(caseId)) continue;
      let allocs: Array<{ adVariantId: string; scopeId: string; allocationUsd: number }> = [];
      try {
        const rawAllocs = JSON.parse(r.allocations_json || '[]') as Array<{
          ad_variant_id?: string;
          scope?: { scope_id?: string };
          allocation_usd?: number;
        }>;
        allocs = rawAllocs
          .filter((a) => a.ad_variant_id && a.scope?.scope_id)
          .map((a) => ({
            adVariantId: String(a.ad_variant_id),
            scopeId: String(a.scope?.scope_id),
            allocationUsd: Number(a.allocation_usd ?? 0),
          }));
      } catch {
        allocs = [];
      }
      const parseArr = <T>(raw: string | undefined): T[] => {
        try {
          const v = JSON.parse(raw || '[]');
          return Array.isArray(v) ? (v as T[]) : [];
        } catch {
          return [];
        }
      };
      workedPlans.set(caseId, {
        caseId,
        allocations: allocs,
        unallocatedBudgetUsd: Number(r.unallocated_budget_usd ?? 0),
        decisionMetrics: parseArr<Record<string, unknown>>(r.decision_metrics_json),
        creativeRecommendations: parseArr<Record<string, unknown>>(r.creative_recommendations_json),
        comparisons: parseArr<Record<string, unknown>>(r.comparisons_json),
        evidenceRefs: parseArr<{ source_id: string; detail: string }>(r.evidence_refs_json),
        rationale: r.rationale ?? '',
      });
    }
  }

  // 11. Build EvidenceStore compatible with marketmind-engine
  const allReqs = [...sampleRequests, ...scoredRequests];
  const reqByCaseId = new Map(allReqs.map((r) => [r.caseId, r]));
  const reqByCampaign = new Map<string, MarketingRequest>();
  for (const r of allReqs) {
    if (!reqByCampaign.has(r.campaignId)) reqByCampaign.set(r.campaignId, r);
  }
  const adById = new Map(creatives.map((c) => [c.adId, c]));
  const scopeById = new Map(scopes.map((s) => [s.scopeId, s]));
  const limitByKey = new Map<string, AdLimitCatalogItem>();
  for (const l of adLimits) {
    limitByKey.set(`${l.scopeId}__${l.adId}`, l);
  }
  const abByDelivery = new Map<string, AbTestCatalogItem>();
  for (const t of abTests) {
    abByDelivery.set(t.deliveryId, t);
  }
  const secByDelivery = new Map<string, SecondaryCatalogItem[]>();
  for (const s of secondaries) {
    const arr = secByDelivery.get(s.deliveryId) ?? [];
    arr.push(s);
    secByDelivery.set(s.deliveryId, arr);
  }
  const outByDelivery = new Map<string, OutcomeCatalogItem[]>();
  for (const o of outcomes) {
    const arr = outByDelivery.get(o.deliveryId) ?? [];
    arr.push(o);
    outByDelivery.set(o.deliveryId, arr);
  }

  const briefRecords: ClientBriefRecord[] = campaigns.map((c) => {
    const sampleReq = reqByCampaign.get(c.campaignId);
    const campScopes = scopes.filter((s) => {
      const req = s.caseId ? reqByCaseId.get(s.caseId) : undefined;
      return req?.campaignId === c.campaignId && s.eligible === true;
    });
    const approvedMarkets = Array.from(
      new Set(campScopes.map((s) => s.region ?? s.country)),
    );
    return {
      recordId: `brief_${c.campaignId}`,
      clientId: c.clientId,
      campaignId: c.campaignId,
      objective: (sampleReq?.objective ?? 'cost_per_outcome') as PrimaryObjective,
      successEvent: sampleReq?.successEvent ?? 'confirmed_outcome',
      approvedMarkets: approvedMarkets.length > 0 ? approvedMarkets : ['US'],
      publishedAt: '2026-01-01',
      effectiveDate: '2026-01-01',
      notes: c.briefSummary,
    };
  });

  const creativeRecords: CreativeRecord[] = creatives.map((c) => ({
    recordId: `cr_${c.adId}`,
    creativeId: c.adId,
    campaignId: c.campaignId,
    clientId: inferClientId(c.campaignId),
    version: 'v1',
    format: c.mediaType === 'text_only' ? 'text' : c.mediaType,
    cueTags: c.cta ? [c.cta] : [],
    placementApproved: c.adSource === 'campaign',
    effectiveDate: '2026-01-01',
  }));

  const performanceRecords: PerformanceRecord[] = [];
  for (const d of deliveries) {
    const ad = adById.get(d.adId);
    const scope = scopeById.get(d.scopeId);
    if (!ad || !scope) continue;
    if (scope.eligible === false) continue;
    const req = scope.caseId ? reqByCaseId.get(scope.caseId) : reqByCampaign.get(ad.campaignId);
    const delOutcomes = outByDelivery.get(d.deliveryId) ?? [];
    const primaryOutcome =
      delOutcomes.find((o) => o.stage === 'outcome' && (!req || o.event === req.successEvent)) ??
      delOutcomes.find((o) => o.stage === 'outcome');
    const delSec = (secByDelivery.get(d.deliveryId) ?? [])[0];
    const ab = abByDelivery.get(d.deliveryId);
    const lim = limitByKey.get(`${d.scopeId}__${d.adId}`);

    const isPending =
      (primaryOutcome && (primaryOutcome.count === null || primaryOutcome.settlesOn !== null)) ||
      (delSec && (delSec.numerator === null || delSec.denominator === null || delSec.settlesOn !== null));

    const settledAt = primaryOutcome?.reportedOn ?? delSec?.reportedOn ?? d.deliveryDate;
    const marketLabel = scope.region ? `${scope.region} (${scope.scopeId})` : `${scope.country} (${scope.scopeId})`;

    performanceRecords.push({
      recordId: d.deliveryId,
      sourceDataset: 'hackerrank_orchestrate_dec26',
      clientId: inferClientId(ad.campaignId),
      campaignId: ad.campaignId,
      adId: d.adId,
      creativeId: d.adId,
      creativeVersion: 'v1',
      market: marketLabel,
      audience: scope.audience,
      objective: (req?.objective ?? 'cost_per_outcome') as PrimaryObjective,
      successEvent: primaryOutcome?.event ?? req?.successEvent ?? 'confirmed_outcome',
      attributionMethod: 'dataset_cohort',
      attributionWindowDays: delSec?.windowDays ?? 7,
      reportingStart: d.deliveryDate,
      reportingEnd: settledAt,
      settledAt,
      status: isPending ? 'pending' : 'settled',
      currency: 'USD',
      spendOriginal: d.spendUsd,
      impressions: d.impressions,
      clicks: d.clicks,
      confirmedOutcomes: primaryOutcome?.count ?? 0,
      secondaryMetricName: delSec?.metric ?? req?.secondaryMetric ?? 'secondary_rate',
      secondaryNumerator: delSec?.numerator ?? null,
      secondaryDenominator: delSec?.denominator ?? null,
      outcomeValueUsd: req?.outcomeValueUsd ?? undefined,
      incentiveCostUsd: req?.incentiveCostUsd ?? undefined,
      adBudgetCapUsd: lim?.maxSpendUsd ?? undefined,
      marketBudgetCapUsd: scope.maxSpendUsd ?? undefined,
      experimentId: ab?.comparisonId,
      experimentArm: ab ? (ab.armId.endsWith('01') ? 'control' : 'treatment') : undefined,
      randomized: Boolean(ab),
      assignmentAuditClean: Boolean(ab),
    });
  }

  return {
    datasetDir,
    campaigns,
    creatives,
    scopes,
    deliveries,
    outcomes,
    secondaries,
    abTests,
    adLimits,
    videoSegments,
    sampleRequests,
    scoredRequests,
    workedPlans,
    evidenceStore: {
      sourceName: 'hackerrank_orchestrate_dec26',
      briefs: briefRecords,
      creatives: creativeRecords,
      performance: performanceRecords,
    },
  };
}

export function hashEvidencePayload(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}
