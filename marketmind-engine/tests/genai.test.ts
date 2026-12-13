import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMountedHackerrankDataset, buildCaseEvidenceStore } from '../modules/ingestion/hackerrankBridge';
import { loadDefaultConfig, runDecisionEngine } from '../modules/decision/engine';
import {
  createGeminiUsageLedger,
  GenAiClientLike,
  renderUsageReportMarkdown,
  synthesizeCreativeAndRationaleWithGenAi,
} from '../modules/llm/geminiClient';

test('@google/genai falls back gracefully with 0 tokens when GEMINI_API_KEY is unset', async () => {
  const dataset = await loadMountedHackerrankDataset(process.cwd());
  assert.ok(dataset);
  const req = dataset.scoredRequests.find((r) => r.caseId === 'case_64') ?? dataset.scoredRequests[0];
  const cfg = loadDefaultConfig();
  const decision = runDecisionEngine(req, buildCaseEvidenceStore(dataset, req), {
    statistics: { ...cfg.statistics, stalenessMaxDays: 3650 },
  });

  const ledger = createGeminiUsageLedger({});
  const result = await synthesizeCreativeAndRationaleWithGenAi({
    request: req,
    decision,
    dataset,
    tracker: ledger,
    envSource: {},
  });

  assert.equal(result.usedGenAi, false);
  assert.equal(result.totalTokens, 0);
  assert.equal(ledger.totalTokens, 0);
  assert.equal(ledger.fallbackCalls, 1);
  assert.equal(result.rationale, decision.explanation.summary);
});

test('@google/genai inspects multimodal creative image, tracks tokens/cost, and rejects forbidden causal claims', async () => {
  const dataset = await loadMountedHackerrankDataset(process.cwd());
  assert.ok(dataset);
  // case_64 has real JPEG images under dataset/media/linkedin/
  const req = dataset.scoredRequests.find((r) => r.caseId === 'case_64')!;
  const cfg = loadDefaultConfig();
  const decision = runDecisionEngine(req, buildCaseEvidenceStore(dataset, req), {
    statistics: { ...cfg.statistics, stalenessMaxDays: 3650 },
  });

  const capturedRequests: Array<{ model: string; contents: unknown }> = [];
  const mockClient: GenAiClientLike = {
    models: {
      generateContent: async (params) => {
        capturedRequests.push({ model: params.model, contents: params.contents });
        return {
          text: JSON.stringify({
            rationale:
              'Allocate $120 to ad_134 in Texas based on 135 verified outcomes inside the 10% failure limit.',
            creativeRecommendations: [
              {
                ad_variant_id: 'ad_134',
                element: 'visual_headline',
                reference: 'media/linkedin/views-without-conversions-1132163459198338.jpg',
                proposed_change: 'Keep the views-without-conversions image headline visible at top.',
                reason: 'Matched placement cue requirements using verified pre-cutoff outcomes.',
                source_id: 'cr_ad_134',
              },
            ],
          }),
          usageMetadata: {
            promptTokenCount: 1200,
            candidatesTokenCount: 180,
            totalTokenCount: 1380,
          },
        };
      },
    },
  };

  const ledger = createGeminiUsageLedger({ GEMINI_API_KEY: 'test_key_redacted', GEMINI_MODEL: 'gemini-3.8-flash' });
  const res = await synthesizeCreativeAndRationaleWithGenAi({
    request: req,
    decision,
    dataset,
    tracker: ledger,
    client: mockClient,
    envSource: { GEMINI_API_KEY: 'test_key_redacted', GEMINI_MODEL: 'gemini-3.8-flash' },
  });

  assert.equal(res.usedGenAi, true);
  assert.equal(res.usedMultimodalMedia, true);
  assert.equal(ledger.callsCompleted, 1);
  assert.equal(ledger.multimodalImageCalls, 1);
  assert.equal(ledger.inputTokens, 1200);
  assert.equal(ledger.outputTokens, 180);
  assert.equal(ledger.totalTokens, 1380);
  assert.ok(ledger.estimatedCostUsd > 0);
  assert.equal(res.creativeRecommendations?.[0]?.ad_variant_id, 'ad_134');

  // Verify multimodal inlineData part was actually sent
  const firstContents = capturedRequests[0].contents as Array<{ parts: Array<Record<string, unknown>> }>;
  assert.ok(firstContents[0].parts.some((p) => 'inlineData' in p));

  // Verify forbidden causal wording is caught and scrubbed back to deterministic summary
  const causalMock: GenAiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          rationale: 'This allocation is guaranteed to increase conversions by 25%.',
          creativeRecommendations: [],
        }),
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
      }),
    },
  };
  const unsafeRes = await synthesizeCreativeAndRationaleWithGenAi({
    request: req,
    decision,
    dataset,
    tracker: ledger,
    client: causalMock,
    envSource: { GEMINI_API_KEY: 'test_key_redacted' },
  });
  assert.equal(unsafeRes.rationale, decision.explanation.summary);

  const reportMd = renderUsageReportMarkdown({ ledger, requestsProcessed: 500 });
  assert.ok(reportMd.includes('**Total tokens:** 1500'));
  assert.ok(reportMd.includes('gemini-3.8-flash'));
});
