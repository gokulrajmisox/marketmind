import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import {
  CreativeAssetItem,
  MountedHackerrankDataset,
  VideoSegmentCatalogItem,
} from '../ingestion/hackerrankBridge';
import { resolveSafeWorkspacePath } from '../ingestion/evidenceLoader';
import { MarketingRequest, StructuredDecision } from '../domain/types';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';

/**
 * Published API list pricing estimates (USD per 1M tokens) used solely for transparent
 * cost reporting when exact billing invoices are unavailable from runtime metadata.
 */
const MODEL_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  'gemini-3.8-flash': { input: 0.3, output: 1.2 },
  'gemini-3.5-flash-lite': { input: 0.075, output: 0.3 },
  'gemini-3.1-flash-lite': { input: 0.075, output: 0.3 },
  'gemini-4-argon': { input: 1.25, output: 5.0 },
  'gemini-4-carbon': { input: 2.5, output: 10.0 },
};

const FORBIDDEN_CAUSAL_PATTERNS = [
  /\bwill guarantee\b/i,
  /\bguaranteed to increase\b/i,
  /\bproven to cause\b/i,
  /\bcauses a \d+%/i,
  /\bdefinitely increases\b/i,
  /\bproves causality\b/i,
];

export interface GeminiModelUsageRow {
  callsCompleted: number;
  multimodalImageCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface GeminiUsageLedger {
  provider: string;
  modelName: string;
  apiConfigured: boolean;
  callsAttempted: number;
  callsCompleted: number;
  multimodalImageCalls: number;
  fallbackCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  byModel: Record<string, GeminiModelUsageRow>;
  lastUpdatedAt: string;
  errors: string[];
}

export interface GenAiGenerateResponse {
  text?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface GenAiClientLike {
  models: {
    generateContent: (params: {
      model: string;
      contents: unknown;
      config?: Record<string, unknown>;
    }) => Promise<GenAiGenerateResponse>;
  };
}

export interface CreativeRecommendationSynthesis {
  ad_variant_id: string;
  element: string;
  reference: string;
  proposed_change: string;
  reason: string;
  source_id: string;
}

export interface GenAiSynthesisResult {
  usedGenAi: boolean;
  usedMultimodalMedia: boolean;
  modelUsed?: string;
  rationale: string;
  creativeRecommendations: CreativeRecommendationSynthesis[] | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  fallbackReason?: string;
}

function resolveConfiguredApiKeys(envSource: NodeJS.ProcessEnv = process.env): string[] {
  const raw = [
    ...(envSource.GEMINI_API_KEYS ?? '').split(','),
    envSource.GEMINI_API_KEY ?? '',
    envSource.GOOGLE_API_KEY ?? '',
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function createGeminiUsageLedger(
  envSource: NodeJS.ProcessEnv = process.env,
): GeminiUsageLedger {
  const keys = resolveConfiguredApiKeys(envSource);
  const modelName = (envSource.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  return {
    provider: keys.length > 0 ? 'google-gemini' : 'local_deterministic_planner',
    modelName: keys.length > 0 ? modelName : 'deterministic-v2.1',
    apiConfigured: keys.length > 0,
    callsAttempted: 0,
    callsCompleted: 0,
    multimodalImageCalls: 0,
    fallbackCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    byModel: {},
    lastUpdatedAt: new Date().toISOString(),
    errors: [],
  };
}

export function computeModelTokenCostUsd(
  modelName: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing =
    MODEL_PRICING_PER_1M_USD[modelName] ?? MODEL_PRICING_PER_1M_USD[DEFAULT_GEMINI_MODEL];
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * pricing.input +
    (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function containsForbiddenCausalClaims(text: string): boolean {
  return FORBIDDEN_CAUSAL_PATTERNS.some((re) => re.test(text));
}

function getImageMimeType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return null;
}

const imageBase64Cache = new Map<string, string>();

function loadSafeCreativeImages(params: {
  datasetDir: string;
  creatives: CreativeAssetItem[];
  maxImages?: number;
  maxBytesEach?: number;
}): Array<{
  adId: string;
  relativePath: string;
  mimeType: string;
  base64Data: string;
}> {
  const maxImages = params.maxImages ?? 1;
  const maxBytesEach = params.maxBytesEach ?? 3_500_000;
  const out: Array<{
    adId: string;
    relativePath: string;
    mimeType: string;
    base64Data: string;
  }> = [];

  for (const cr of params.creatives) {
    if (out.length >= maxImages) break;
    for (const rel of cr.mediaPaths) {
      if (out.length >= maxImages) break;
      const mimeType = getImageMimeType(rel);
      if (!mimeType) continue;
      try {
        const resolved = resolveSafeWorkspacePath(params.datasetDir, rel);
        let base64Data = imageBase64Cache.get(resolved);
        if (!base64Data) {
          if (!fs.existsSync(resolved)) continue;
          const stat = fs.statSync(resolved);
          if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytesEach) continue;
          base64Data = fs.readFileSync(resolved).toString('base64');
          imageBase64Cache.set(resolved, base64Data);
        }
        out.push({
          adId: cr.adId,
          relativePath: rel,
          mimeType,
          base64Data,
        });
      } catch {
        // Ignore invalid/escaped paths safely
      }
    }
  }
  return out;
}

const slotCooldownUntil = new Map<string, number>();
let slotRoundRobinCursor = 0;

function parseRetryDelayMs(errMsg: string): number {
  const retryIn = errMsg.match(/retry\s+in\s+([0-9]+(?:\.[0-9]+)?)s/i);
  if (retryIn) return Math.ceil(Number(retryIn[1]) * 1000) + 500;
  const retryDelay = errMsg.match(/"retryDelay"\s*:\s*"([0-9]+)s"/i);
  if (retryDelay) return Number(retryDelay[1]) * 1000 + 500;
  return 15_000;
}

async function acquireNextSlot(keys: string[], models: string[]): Promise<{ key: string; model: string; slotId: string }> {
  const candidates: Array<{ key: string; model: string; slotId: string }> = [];
  for (const model of models) {
    for (let ki = 0; ki < keys.length; ki++) {
      candidates.push({ key: keys[ki], model, slotId: `${ki}:${model}` });
    }
  }
  const now = Date.now();
  for (let offset = 0; offset < candidates.length; offset++) {
    const idx = (slotRoundRobinCursor + offset) % candidates.length;
    const c = candidates[idx];
    if ((slotCooldownUntil.get(c.slotId) ?? 0) <= now) {
      slotRoundRobinCursor = (idx + 1) % candidates.length;
      return c;
    }
  }
  // All slots currently cooling: wait briefly for earliest slot
  let earliest = candidates[0];
  let earliestTime = slotCooldownUntil.get(earliest.slotId) ?? now;
  for (const c of candidates) {
    const t = slotCooldownUntil.get(c.slotId) ?? now;
    if (t < earliestTime) {
      earliest = c;
      earliestTime = t;
    }
  }
  const waitMs = Math.max(250, Math.min(62_000, earliestTime - now));
  await new Promise((r) => setTimeout(r, waitMs));
  return earliest;
}

/**
 * Calls @google/genai (Gemini) for multimodal creative inspection (verified image assets,
 * video segment timestamps, ad copy) and evidence-grounded narrative rationale synthesis.
 *
 * CRITICAL INVARIANT:
 * Numerical spend allocations, caps, and hard secondary constraint verdicts MUST already
 * be deterministically verified prior to calling this helper and cannot be altered here.
 */
export async function synthesizeCreativeAndRationaleWithGenAi(params: {
  request: MarketingRequest;
  decision: StructuredDecision;
  dataset: MountedHackerrankDataset | null;
  tracker: GeminiUsageLedger;
  client?: GenAiClientLike | null;
  envSource?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<GenAiSynthesisResult> {
  const envSource = params.envSource ?? process.env;
  const apiKeys = resolveConfiguredApiKeys(envSource);
  const primaryModel =
    (envSource.GEMINI_MODEL ?? params.tracker.modelName ?? DEFAULT_GEMINI_MODEL).trim() ||
    DEFAULT_GEMINI_MODEL;
  const candidateModels =
    primaryModel === FALLBACK_GEMINI_MODEL
      ? [primaryModel]
      : [primaryModel, FALLBACK_GEMINI_MODEL];
  const timeoutMs = params.timeoutMs ?? 20_000;

  if (!params.client && apiKeys.length === 0) {
    params.tracker.fallbackCalls += 1;
    params.tracker.lastUpdatedAt = new Date().toISOString();
    return {
      usedGenAi: false,
      usedMultimodalMedia: false,
      rationale: params.decision.explanation.summary,
      creativeRecommendations: null,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      fallbackReason: 'GEMINI_API_KEY not configured',
    };
  }

  const clientByKey = new Map<string, GenAiClientLike>();
  const getClient = (key: string): GenAiClientLike => {
    if (params.client) return params.client;
    let c = clientByKey.get(key);
    if (!c) {
      c = new GoogleGenAI({ apiKey: key }) as unknown as GenAiClientLike;
      clientByKey.set(key, c);
    }
    return c;
  };

  const prioritizedAdIds = new Set([
    ...params.decision.allocations.map((a) => a.adId),
    ...params.decision.optionEvaluations.slice(0, 4).map((e) => e.adId),
  ]);

  const relevantCreatives: CreativeAssetItem[] = params.dataset
    ? params.dataset.creatives
        .filter(
          (c) =>
            c.campaignId === params.request.campaignId &&
            (prioritizedAdIds.size === 0 || prioritizedAdIds.has(c.adId)),
        )
        .slice(0, 4)
    : [];

  const relevantMediaImages =
    params.dataset && relevantCreatives.length > 0
      ? loadSafeCreativeImages({
          datasetDir: params.dataset.datasetDir,
          creatives: relevantCreatives,
          maxImages: 2,
        })
      : [];

  const relevantVideoSegments: VideoSegmentCatalogItem[] = params.dataset
    ? params.dataset.videoSegments
        .filter((v) => v.reportedOn <= params.request.asOf)
        .slice(0, 4)
    : [];

  const verifiedFacts = {
    case_id: params.request.caseId,
    campaign_id: params.request.campaignId,
    as_of: params.request.asOf,
    objective: params.request.objective,
    budget_usd: params.request.budgetUsd,
    secondary_constraint: `${params.request.secondaryMetric} ${params.request.secondaryOperator} ${params.request.secondaryLimitPct}%`,
    question: params.request.question,
    verified_allocations: params.decision.allocations.map((a) => ({
      ad_id: a.adId,
      market: a.market,
      allocated_usd: a.allocatedUsd,
    })),
    unallocated_usd: params.decision.unallocatedUsd,
    abstained: params.decision.abstention.abstained,
    abstention_reasons: params.decision.abstention.reasons,
    evaluated_options: params.decision.optionEvaluations.slice(0, 5).map((ev) => ({
      ad_id: ev.adId,
      market: ev.market,
      eligible: ev.eligibleForAllocation,
      primary_value: ev.primaryMetric.value,
      primary_unit: ev.primaryMetric.unit,
      secondary_value_pct: ev.secondaryMetric.value,
      secondary_status:
        ev.constraintCheck.verdict === 'unresolved_insufficient_evidence' ? 'pending' : 'confirmed',
      feasibility_class: ev.constraintCheck.feasibilityClass,
      posterior_compliance_prob: ev.constraintCheck.posteriorComplianceProbability,
      ineligibility_reasons: ev.ineligibilityReasons.slice(0, 2),
    })),
    creatives: relevantCreatives.map((c) => ({
      ad_id: c.adId,
      ad_source: c.adSource,
      cta: c.cta,
      ad_copy: c.adCopy,
      media_paths: c.mediaPaths,
    })),
    video_segments: relevantVideoSegments.map((v) => ({
      segment_report_id: v.segmentReportId,
      delivery_id: v.deliveryId,
      start_ms: v.segmentStartMs,
      end_ms: v.segmentEndMs,
      completion_rate:
        v.playbacksAtStart > 0 ? Math.round((v.playbacksAtEnd / v.playbacksAtStart) * 1000) / 1000 : null,
      cta_clicks: v.ctaClicks,
    })),
    deterministic_summary: params.decision.explanation.summary,
  };

  const instruction = [
    'You are MarketMind, a disciplined marketing decision analyst.',
    'Given strictly verified pre-cutoff facts and attached creative images, synthesize:',
    '1) "rationale": A crisp 2-3 sentence executive summary citing the exact verified USD allocations (never invent numbers, never claim guaranteed causality, never contradict verified_allocations or abstained status).',
    '2) "creativeRecommendations": An array (0 to 2 items) of concrete creative next steps grounded ONLY in the inspected ad_copy, media assets, or video_segments provided.',
    'Return ONLY strict JSON matching: {"rationale": string, "creativeRecommendations": [{"ad_variant_id": string, "element": string, "reference": string, "proposed_change": string, "reason": string, "source_id": string}]}.',
  ].join('\n');

  const parts: Array<Record<string, unknown>> = [
    { text: `${instruction}\n\nVERIFIED_FACTS:\n${JSON.stringify(verifiedFacts)}` },
  ];
  for (const img of relevantMediaImages) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64Data,
      },
    });
  }

  params.tracker.callsAttempted += 1;
  params.tracker.provider = 'google-gemini';
  params.tracker.modelName = primaryModel;
  params.tracker.apiConfigured = true;

  let activeModelUsed = primaryModel;
  try {
    let resp: GenAiGenerateResponse | null = null;
    let lastErr: unknown = null;
    const maxAttempts = params.client ? 2 : Math.min(8, Math.max(4, apiKeys.length * candidateModels.length + 2));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const slot = params.client
        ? { key: 'mock', model: primaryModel, slotId: 'mock' }
        : await acquireNextSlot(apiKeys, candidateModels);
      activeModelUsed = slot.model;
      const activeClient = getClient(slot.key);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const responsePromise = activeClient.models.generateContent({
          model: slot.model,
          contents: [{ role: 'user', parts }],
          config: {
            responseMimeType: 'application/json',
            temperature: 0.1,
            maxOutputTokens: 512,
          },
        });
        resp = await Promise.race([
          responsePromise,
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () =>
              reject(new Error(`Gemini request timed out after ${timeoutMs}ms`)),
            );
          }),
        ]);
        break;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (/429|RESOURCE_EXHAUSTED|503|rate|timed out/i.test(msg)) {
          if (!params.client) {
            const delayMs = /429|RESOURCE_EXHAUSTED/i.test(msg) ? parseRetryDelayMs(msg) : 4000;
            slotCooldownUntil.set(slot.slotId, Date.now() + delayMs);
          }
          if (attempt + 1 < maxAttempts) {
            continue;
          }
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!resp) throw lastErr ?? new Error('Empty Gemini response');

    const inputTokens = resp.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = resp.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = resp.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens;
    const costUsd = computeModelTokenCostUsd(activeModelUsed, inputTokens, outputTokens);

    params.tracker.callsCompleted += 1;
    if (relevantMediaImages.length > 0) {
      params.tracker.multimodalImageCalls += 1;
    }
    params.tracker.inputTokens += inputTokens;
    params.tracker.outputTokens += outputTokens;
    params.tracker.totalTokens += totalTokens;
    params.tracker.estimatedCostUsd =
      Math.round((params.tracker.estimatedCostUsd + costUsd) * 1_000_000) / 1_000_000;
    const prevModelRow = params.tracker.byModel[activeModelUsed] ?? {
      callsCompleted: 0,
      multimodalImageCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
    params.tracker.byModel[activeModelUsed] = {
      callsCompleted: prevModelRow.callsCompleted + 1,
      multimodalImageCalls: prevModelRow.multimodalImageCalls + (relevantMediaImages.length > 0 ? 1 : 0),
      inputTokens: prevModelRow.inputTokens + inputTokens,
      outputTokens: prevModelRow.outputTokens + outputTokens,
      totalTokens: prevModelRow.totalTokens + totalTokens,
      estimatedCostUsd:
        Math.round((prevModelRow.estimatedCostUsd + costUsd) * 1_000_000) / 1_000_000,
    };
    params.tracker.lastUpdatedAt = new Date().toISOString();

    const rawText = (resp.text ?? '').trim();
    const cleanedJson = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const parsed = JSON.parse(cleanedJson) as {
      rationale?: unknown;
      creativeRecommendations?: unknown;
    };

    const candidateRationale =
      typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 12
        ? parsed.rationale.trim()
        : params.decision.explanation.summary;

    const safeRationale = containsForbiddenCausalClaims(candidateRationale)
      ? params.decision.explanation.summary
      : candidateRationale;

    let creativeRecs: CreativeRecommendationSynthesis[] | null = null;
    if (Array.isArray(parsed.creativeRecommendations)) {
      const validIds = new Set(relevantCreatives.map((c) => c.adId));
      const sanitized = parsed.creativeRecommendations
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          ad_variant_id: String(item.ad_variant_id ?? relevantCreatives[0]?.adId ?? ''),
          element: String(item.element ?? 'creative_copy'),
          reference: String(item.reference ?? ''),
          proposed_change: String(item.proposed_change ?? ''),
          reason: String(item.reason ?? ''),
          source_id: String(item.source_id ?? ''),
        }))
        .filter(
          (item) =>
            item.ad_variant_id &&
            (validIds.size === 0 || validIds.has(item.ad_variant_id)) &&
            item.proposed_change.trim().length > 0 &&
            !containsForbiddenCausalClaims(`${item.proposed_change} ${item.reason}`),
        )
        .slice(0, 3);
      if (sanitized.length > 0) creativeRecs = sanitized;
    }

    return {
      usedGenAi: true,
      usedMultimodalMedia: relevantMediaImages.length > 0,
      modelUsed: activeModelUsed,
      rationale: safeRationale,
      creativeRecommendations: creativeRecs,
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: costUsd,
    };
  } catch (err) {
    params.tracker.fallbackCalls += 1;
    params.tracker.lastUpdatedAt = new Date().toISOString();
    const msg = err instanceof Error ? err.message : String(err);
    if (params.tracker.errors.length < 25) {
      params.tracker.errors.push(`${params.request.caseId}: ${msg}`);
    }
    return {
      usedGenAi: false,
      usedMultimodalMedia: false,
      modelUsed: activeModelUsed,
      rationale: params.decision.explanation.summary,
      creativeRecommendations: null,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      fallbackReason: msg,
    };
  }
}

export function renderUsageReportMarkdown(params: {
  ledger: GeminiUsageLedger;
  requestsProcessed: number;
  notes?: string[];
}): string {
  const { ledger, requestsProcessed, notes = [] } = params;
  const denom = Math.max(1, requestsProcessed);
  const avgInput = Math.round((ledger.inputTokens / denom) * 100) / 100;
  const avgOutput = Math.round((ledger.outputTokens / denom) * 100) / 100;
  const avgTotal = Math.round((ledger.totalTokens / denom) * 100) / 100;
  const avgCost = Math.round((ledger.estimatedCostUsd / denom) * 1_000_000) / 1_000_000;
  const pricing =
    MODEL_PRICING_PER_1M_USD[ledger.modelName] ?? MODEL_PRICING_PER_1M_USD[DEFAULT_GEMINI_MODEL];

  const lines = [
    '# MarketMind Model Usage & Cost Report',
    '',
    `- **Generated at:** ${ledger.lastUpdatedAt}`,
    `- **Provider:** ${ledger.provider}`,
    `- **Model:** ${ledger.modelName}`,
    `- **Requests processed:** ${requestsProcessed}`,
    `- **Total LLM calls attempted:** ${ledger.callsAttempted}`,
    `- **Completed LLM calls:** ${ledger.callsCompleted}`,
    `- **Multimodal image-grounded calls:** ${ledger.multimodalImageCalls}`,
    `- **Deterministic fallback calls:** ${ledger.fallbackCalls}`,
    `- **Input tokens:** ${ledger.inputTokens}`,
    `- **Output tokens:** ${ledger.outputTokens}`,
    `- **Total tokens:** ${ledger.totalTokens}`,
    `- **Estimated total cost:** $${ledger.estimatedCostUsd.toFixed(6)}`,
    '',
    '## Per-Model Breakdown',
    '',
    '| Provider | Model | Calls | Multimodal Calls | Input Tokens | Output Tokens | Total Tokens | Avg Tokens / Request | Estimated Cost (USD) | Avg Cost / Request (USD) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...(Object.keys(ledger.byModel).length > 0
      ? Object.entries(ledger.byModel).map(([mName, row]) => {
          const mAvgTok = Math.round((row.totalTokens / Math.max(1, row.callsCompleted)) * 100) / 100;
          const mAvgCost = Math.round((row.estimatedCostUsd / Math.max(1, row.callsCompleted)) * 1_000_000) / 1_000_000;
          return `| ${ledger.provider} | ${mName} | ${row.callsCompleted} | ${row.multimodalImageCalls} | ${row.inputTokens} | ${row.outputTokens} | ${row.totalTokens} | ${mAvgTok} | $${row.estimatedCostUsd.toFixed(6)} | $${mAvgCost.toFixed(6)} |`;
        })
      : [
          `| ${ledger.provider} | ${ledger.modelName} | ${ledger.callsCompleted} | ${ledger.multimodalImageCalls} | ${ledger.inputTokens} | ${ledger.outputTokens} | ${ledger.totalTokens} | ${avgTotal} | $${ledger.estimatedCostUsd.toFixed(6)} | $${avgCost.toFixed(6)} |`,
        ]),
    '',
    '## Per-Request Averages & Rate Assumptions',
    '',
    `- Average input tokens / request: **${avgInput}**`,
    `- Average output tokens / request: **${avgOutput}**`,
    `- Average total tokens / request: **${avgTotal}**`,
    `- Reference rate assumption for \`${ledger.modelName}\`: **$${pricing.input}/1M input**, **$${pricing.output}/1M output**`,
    `- Architecture guarantee: **All dollar allocations, caps, and hard secondary constraint checks remain 100% deterministic and audited by the 12-point independent auditor regardless of LLM invocation.**`,
  ];

  if (notes.length > 0) {
    lines.push('', '## Execution Notes', '', ...notes.map((n) => `- ${n}`));
  }
  return lines.join('\n') + '\n';
}
