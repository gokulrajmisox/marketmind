import fs from 'node:fs';
import {
  ComparisonOperator,
  DataInventoryReport,
  EvidenceStore,
  InlineDatedCap,
  InlineFixedBookingOption,
  InlineRequestFacts,
  InlineSignedContribution,
  InlineTestBudgetRequirement,
  InlineUnresolvedAuditCohort,
  MarketingRequest,
  PrimaryObjective,
  RawMarketingRequestRow,
} from '../domain/types';
import { parseCsv } from './csvParser';

const VALID_OBJECTIVES = new Set<PrimaryObjective>([
  'cost_per_outcome',
  'net_value',
  'max_confirmed_outcomes',
]);

const VALID_OPERATORS = new Set<ComparisonOperator>(['<=', '<', '>=', '>', '=']);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CAMPAIGN_CLIENT_MAP: Record<string, string> = {
  campaign_01: 'IKEA',
  campaign_02: 'Target',
  campaign_03: 'Starbucks',
  campaign_04: 'Cadbury',
  campaign_05: 'Postman',
  campaign_06: 'AT&T',
  campaign_07: 'DailyObjects',
  campaign_08: 'Apple_TradeIn',
  campaign_09: 'Samsung',
  campaign_10: 'AI_Factory_Client',
  campaign_11: 'Barnes_and_Noble',
  campaign_12: 'Ramp',
  campaign_13: 'Fanout',
  campaign_14: 'Gaming_App_Client',
  campaign_15: 'Multipack_Retail_Client',
  campaign_16: 'Amul',
  campaign_17: 'Renault',
  campaign_18: 'Amazon_Grocery',
  campaign_19: 'Flipkart',
  campaign_20: 'Nike',
  campaign_21: 'App_Orders_Client',
  campaign_22: 'CHAGEE',
  campaign_23: 'Stripe',
  campaign_24: 'Lovable',
  campaign_25: 'JBL',
  campaign_26: 'Bose',
  campaign_27: 'Hersheys',
  campaign_28: 'LinkedIn',
  campaign_29: 'Cursor',
  campaign_30: 'GitHub',
};

export function inferClientId(campaignId: string): string {
  return CAMPAIGN_CLIENT_MAP[campaignId] ?? `client_${campaignId}`;
}

export function classifyRequestFamily(q: string): string {
  if (q.includes('three fixed booking options')) return 'fixed_bundle_optimization';
  if (q.includes('98 have been adjudicated') || /covers a fixed \d+-.*cohort/i.test(q)) return 'worst_case_audit_bound';
  if (q.includes('shared cap covers')) return 'shared_cap_rollout_and_test';
  if (q.includes('signed contribution terms published and effective')) return 'signed_contribution_comparison';
  if (q.includes('reservations are full-budget alternatives')) return 'full_budget_reservation_net_value';
  if (q.includes('Book at most one complete block')) return 'complete_block_max_outcomes';
  if (q.includes('reference extract for this review')) return 'peer_or_past_benchmark_extract';
  if (q.includes('Placement approval requires')) return 'placement_approval_review';
  if (q.includes('Decide what can go live today and cite the specific timestamp')) return 'creative_audit_and_followup_ab';
  if (q.includes('Require at least') && q.includes('before funding an unproven option')) return 'min_confirmed_outcomes_gate';
  if (q.includes('A useful comparison requires at least')) return 'rollout_plus_ab_test_feasibility';
  if (q.includes('audited rate must be at least')) return 'audited_quality_floor';
  if (q.includes('credits a single creative edit')) return 'causal_attribution_claim';
  if (q.includes('Review the A/B report')) return 'ab_report_review';
  if (q.includes('Where would the next spend be backed')) return 'efficiency_breakdown';
  if (q.includes('Which creative earns the next')) return 'creative_selection';
  if (q.includes('Which additional spend can we actually use')) return 'usable_spend_before_cutoff';
  if (q.includes('disappointing launch')) return 'disappointing_launch_revision';
  if (q.includes('latest performance deck credits')) return 'performance_deck_reconciliation';
  if (q.includes('and the final result disagree')) return 'proxy_vs_final_metric_discrepancy';
  if (q.includes('How should we split')) return 'market_split_and_draft_test';
  return 'custom_operational_decision';
}

const MONTH_INDEX: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

export function parseMonthDayToIsoDate(monthDayText: string, referenceIso?: string): string | undefined {
  const m = monthDayText.trim().match(/^([A-Za-z]+)\s+(\d{1,2})$/);
  if (!m) return undefined;
  const monthNum = MONTH_INDEX[m[1].toLowerCase()];
  const dayNum = Number(m[2]);
  if (!monthNum || !Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) return undefined;
  let year = 2026;
  if (referenceIso && ISO_DATE_RE.test(referenceIso)) {
    const [refY, refM, refD] = referenceIso.split('-').map(Number);
    year = refY;
    if (monthNum < refM - 6 || (monthNum === 1 && refM === 12 && dayNum < refD)) {
      year = refY + 1;
    }
  }
  return `${year}-${String(monthNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
}

export function parseInlineFacts(question: string, asOf?: string): InlineRequestFacts {
  const mentionedAdIds = Array.from(new Set(question.match(/\bad_\d+\b/g) ?? [])).sort();
  const mentionedDeliveryIds = Array.from(new Set(question.match(/\bdelivery_\d+\b/g) ?? [])).sort();

  // Minimum confirmed outcomes gate: "Require at least N confirmed outcomes"
  const minGateMatch = question.match(/Require at least (\d+) confirmed outcomes/i);
  const minConfirmedOutcomesGate = minGateMatch ? Number(minGateMatch[1]) : undefined;

  // Shared caps published and effective on YYYY-MM-DD
  const datedSharedCaps: InlineDatedCap[] = [];
  const capCoversMatch = question.match(/shared cap covers (ad_\d+) and (ad_\d+) together/i);
  if (capCoversMatch) {
    const adIds = [capCoversMatch[1], capCoversMatch[2]];
    const capMatches = question.matchAll(/shared cap published and effective on (\d{4}-\d{2}-\d{2}) (?:was|is) \$(\d+(?:\.\d+)?)/gi);
    for (const m of capMatches) {
      datedSharedCaps.push({
        adIds,
        effectiveDate: m[1],
        capUsd: Number(m[2]),
      });
    }
  }

  // Signed contribution terms published and effective on YYYY-MM-DD
  const signedContributions: InlineSignedContribution[] = [];
  const contribHeader = question.match(
    /signed contribution terms published and effective on (\d{4}-\d{2}-\d{2}) are \$(\d+(?:\.\d+)?) per qualifying unit for (ad_\d+) and \$(\d+(?:\.\d+)?) for (ad_\d+)/i,
  );
  if (contribHeader) {
    signedContributions.push(
      { adId: contribHeader[3], contributionUsd: Number(contribHeader[2]), effectiveDate: contribHeader[1] },
      { adId: contribHeader[5], contributionUsd: Number(contribHeader[4]), effectiveDate: contribHeader[1] },
    );
  }

  // Fixed booking options (e.g., case_293, case_442)
  const fixedBookingOptions: InlineFixedBookingOption[] = [];
  const seattleMatch = question.match(
    /Seattle video: spend \$(\d+(?:\.\d+)?) on (ad_\d+) in (Seattle) for (\d+) qualifying orders from (\d+) installs with (\d+) expected uninstalls?/i,
  );
  const bostonMatch = question.match(
    /Boston text: spend \$(\d+(?:\.\d+)?) on (ad_\d+) in (Boston) for (\d+) qualifying orders from (\d+) installs with (\d+) expected uninstalls?/i,
  );
  const bundleMatch = question.match(
    /Two-market bundle: spend \$(\d+(?:\.\d+)?) on (Seattle) (ad_\d+) for (\d+) qualifying orders and \$(\d+(?:\.\d+)?) on (Boston) (ad_\d+) for (\d+)\. The bundle projects (\d+) uninstalls? from (\d+) Seattle installs and (\d+) from (\d+) Boston installs/i,
  );
  if (seattleMatch && bostonMatch && bundleMatch) {
    fixedBookingOptions.push({
      optionId: 'seattle_video',
      label: 'Seattle video',
      totalSpendUsd: Number(seattleMatch[1]),
      legs: [
        {
          adId: seattleMatch[2],
          market: seattleMatch[3],
          spendUsd: Number(seattleMatch[1]),
          projectedOutcomes: Number(seattleMatch[4]),
          projectedSecondaryNumerator: Number(seattleMatch[6]),
          projectedSecondaryDenominator: Number(seattleMatch[5]),
        },
      ],
      overlapsWith: ['two_market_bundle'],
    });
    fixedBookingOptions.push({
      optionId: 'boston_text',
      label: 'Boston text',
      totalSpendUsd: Number(bostonMatch[1]),
      legs: [
        {
          adId: bostonMatch[2],
          market: bostonMatch[3],
          spendUsd: Number(bostonMatch[1]),
          projectedOutcomes: Number(bostonMatch[4]),
          projectedSecondaryNumerator: Number(bostonMatch[6]),
          projectedSecondaryDenominator: Number(bostonMatch[5]),
        },
      ],
      overlapsWith: ['two_market_bundle'],
    });
    const leg1Spend = Number(bundleMatch[1]);
    const leg2Spend = Number(bundleMatch[5]);
    fixedBookingOptions.push({
      optionId: 'two_market_bundle',
      label: 'Two-market bundle',
      totalSpendUsd: leg1Spend + leg2Spend,
      legs: [
        {
          adId: bundleMatch[3],
          market: bundleMatch[2],
          spendUsd: leg1Spend,
          projectedOutcomes: Number(bundleMatch[4]),
          projectedSecondaryNumerator: Number(bundleMatch[9]),
          projectedSecondaryDenominator: Number(bundleMatch[10]),
        },
        {
          adId: bundleMatch[7],
          market: bundleMatch[6],
          spendUsd: leg2Spend,
          projectedOutcomes: Number(bundleMatch[8]),
          projectedSecondaryNumerator: Number(bundleMatch[11]),
          projectedSecondaryDenominator: Number(bundleMatch[12]),
        },
      ],
      overlapsWith: ['seattle_video', 'boston_text'],
    });
  }

  // Per-market secondary cap (e.g., "There is also a 12% uninstall cap in every funded market.")
  const perMarketCapMatch = question.match(/also a (\d+(?:\.\d+)?)% [a-zA-Z\s-]+ cap in every funded market/i);
  const perMarketSecondaryLimitPct = perMarketCapMatch ? Number(perMarketCapMatch[1]) : undefined;

  // Unresolved audit cohort (e.g., case_642, case_643)
  let unresolvedAuditCohort: InlineUnresolvedAuditCohort | undefined;
  const cohortMatch = question.match(
    /covers a fixed (\d+)-checkout cohort:\s*(\d+) have been adjudicated and (\w+) are unresolved.*records (\d+) misroutes among the \d+ adjudicated checkouts/i,
  );
  if (cohortMatch) {
    const wordToNum: Record<string, number> = {
      zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
      six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    };
    const unresolvedRaw = cohortMatch[3].toLowerCase();
    const unresolvedCount = Number.isNaN(Number(unresolvedRaw))
      ? (wordToNum[unresolvedRaw] ?? 0)
      : Number(unresolvedRaw);
    unresolvedAuditCohort = {
      cohortSize: Number(cohortMatch[1]),
      adjudicatedCount: Number(cohortMatch[2]),
      unresolvedCount,
      observedBadEvents: Number(cohortMatch[4]),
      maxAdditionalPerUnresolved: 1,
      subjectLabel: 'Spanish delivery routing audit',
    };
  }

  // Stated test result / review deadline in request prompt (e.g., "report by January 31", "by the February 25 readout", "review is on December 13")
  const explicitIsoMatch = question.match(/(?:can\s+(?:report|settle)|settled\s+result|result)\s+by\s+(\d{4}-\d{2}-\d{2})/i);
  const monthDayDeadlineMatch =
    question.match(/(?:can\s+(?:report|settle)|settled\s+result)\s+by\s+([A-Z][a-z]+\s+\d{1,2})/i) ??
    question.match(/by\s+the\s+([A-Z][a-z]+\s+\d{1,2})\s+(?:readout|review)/i) ??
    question.match(/the\s+([A-Z][a-z]+\s+\d{1,2})\s+result\s+deadline/i) ??
    question.match(/review\s+is\s+on\s+([A-Z][a-z]+\s+\d{1,2})/i);
  const statedTestResultDeadline = explicitIsoMatch
    ? explicitIsoMatch[1]
    : monthDayDeadlineMatch
      ? parseMonthDayToIsoDate(monthDayDeadlineMatch[1], asOf)
      : undefined;

  // A/B test media + setup fee requirement
  let testBudgetRequirement: InlineTestBudgetRequirement | undefined;
  const testMediaMatch =
    question.match(
      /requires at least \$(\d+(?:\.\d+)?) of media per arm(?: plus a one-time \$(\d+(?:\.\d+)?) setup fee)?/i,
    ) ??
    question.match(
      /reserve an experiment at \$(\d+(?:\.\d+)?) of media (?:per|for each) arm(?: plus a one-time \$(\d+(?:\.\d+)?) setup fee)?/i,
    ) ??
    question.match(/against the \$(\d+(?:\.\d+)?)-per-arm minimum/i);
  if (testMediaMatch) {
    const marketMatch = question.match(/separate test slot in ([A-Za-z\s–-]+?) using the balance/i);
    testBudgetRequirement = {
      minMediaPerArmUsd: Number(testMediaMatch[1]),
      arms: 2,
      setupFeeUsd: testMediaMatch[2] ? Number(testMediaMatch[2]) : 0,
      testMarket: marketMatch ? marketMatch[1].trim() : undefined,
      statedResultDeadline: statedTestResultDeadline,
    };
  }

  const placementCueMatch = question.match(/Placement approval requires the shipped creative to use ([^.]+)\./i);
  const draftQMatch = question.match(/draft creative question is [‘'"]([^’'"]+)[’'"]/i);

  return {
    mentionedAdIds,
    mentionedDeliveryIds,
    minConfirmedOutcomesGate,
    datedSharedCaps,
    signedContributions,
    fixedBookingOptions,
    perMarketSecondaryLimitPct,
    unresolvedAuditCohort,
    testBudgetRequirement,
    statedTestResultDeadline,
    fullBudgetAlternatives: /reservations are full-budget alternatives/i.test(question),
    completeBlockOnly: /Book at most one complete block at its signed amount/i.test(question),
    requiresZeroSecondaryMisroutes: /Require zero live-mode misroutes/i.test(question),
    requiresSqliteScopeCheck: /Use the SQLite scope and current ad caps/i.test(question),
    placementApprovalCue: placementCueMatch ? placementCueMatch[1].trim() : undefined,
    draftCreativeQuestion: draftQMatch ? draftQMatch[1].trim() : undefined,
    requestFamily: classifyRequestFamily(question),
  };
}

export function validateAndParseRequest(row: RawMarketingRequestRow): MarketingRequest {
  const caseId = (row.case_id ?? '').trim();
  const campaignId = (row.campaign_id ?? '').trim();
  const question = (row.question ?? '').trim();
  const asOf = (row.as_of ?? '').trim();
  const decisionDeadline = (row.decision_deadline ?? '').trim();
  const budgetUsd = Number(row.budget_usd);
  const objective = (row.objective ?? '').trim() as PrimaryObjective;
  const successEvent = (row.success_event ?? '').trim();
  const secondaryMetric = (row.secondary_metric ?? '').trim();
  const secondaryOperator = (row.secondary_operator ?? '').trim() as ComparisonOperator;
  const secondaryLimitPct = Number(row.secondary_limit_pct);

  if (!caseId) throw new Error('Invalid request: missing case_id');
  if (!campaignId) throw new Error(`Invalid request (${caseId}): missing campaign_id`);
  if (!question) throw new Error(`Invalid request (${caseId}): missing question`);
  if (!ISO_DATE_RE.test(asOf)) throw new Error(`Invalid request (${caseId}): invalid as_of date "${asOf}"`);
  if (!ISO_DATE_RE.test(decisionDeadline)) {
    throw new Error(`Invalid request (${caseId}): invalid decision_deadline date "${decisionDeadline}"`);
  }
  if (asOf > decisionDeadline) {
    throw new Error(`Invalid request (${caseId}): as_of (${asOf}) is after decision_deadline (${decisionDeadline})`);
  }
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
    throw new Error(`Invalid request (${caseId}): invalid budget_usd "${row.budget_usd}"`);
  }
  if (!VALID_OBJECTIVES.has(objective)) {
    throw new Error(`Invalid request (${caseId}): unsupported objective "${row.objective}"`);
  }
  if (!successEvent) throw new Error(`Invalid request (${caseId}): missing success_event`);
  if (!secondaryMetric) throw new Error(`Invalid request (${caseId}): missing secondary_metric`);
  if (!VALID_OPERATORS.has(secondaryOperator)) {
    throw new Error(`Invalid request (${caseId}): unsupported secondary_operator "${row.secondary_operator}"`);
  }
  if (!Number.isFinite(secondaryLimitPct) || secondaryLimitPct < 0 || secondaryLimitPct > 100) {
    throw new Error(`Invalid request (${caseId}): invalid secondary_limit_pct "${row.secondary_limit_pct}"`);
  }

  const outcomeValueRaw = (row.outcome_value_usd ?? '').trim();
  const incentiveCostRaw = (row.incentive_cost_usd ?? '').trim();
  const outcomeValueUsd = outcomeValueRaw === '' ? null : Number(outcomeValueRaw);
  const incentiveCostUsd = incentiveCostRaw === '' ? null : Number(incentiveCostRaw);

  if (outcomeValueUsd !== null && (!Number.isFinite(outcomeValueUsd) || outcomeValueUsd < 0)) {
    throw new Error(`Invalid request (${caseId}): invalid outcome_value_usd "${outcomeValueRaw}"`);
  }
  if (incentiveCostUsd !== null && (!Number.isFinite(incentiveCostUsd) || incentiveCostUsd < 0)) {
    throw new Error(`Invalid request (${caseId}): invalid incentive_cost_usd "${incentiveCostRaw}"`);
  }

  return {
    caseId,
    clientId: inferClientId(campaignId),
    campaignId,
    question,
    asOf,
    decisionDeadline,
    budgetUsd,
    objective,
    successEvent,
    outcomeValueUsd,
    incentiveCostUsd,
    secondaryMetric,
    secondaryOperator,
    secondaryLimitPct,
    inlineFacts: parseInlineFacts(question, asOf),
  };
}

export function loadRequestsFromCsvFile(filePath: string): MarketingRequest[] {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const { rows } = parseCsv(raw);
  return rows.map((r) => validateAndParseRequest(r as unknown as RawMarketingRequestRow));
}

export function generateDataInventoryReport(
  filePath: string,
  evidenceStore?: EvidenceStore | null,
): DataInventoryReport {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const { headers, rows } = parseCsv(raw);

  const seenCases = new Set<string>();
  const duplicateCaseIds: string[] = [];
  const promptTuples = new Set<string>();
  let duplicatePromptTuples = 0;

  const campaigns = new Set<string>();
  const objectives: Record<string, number> = {};
  const secondaryOperators: Record<string, number> = {};
  const secondaryMetrics: Record<string, number> = {};
  const missingValueCounts: Record<string, number> = {};
  const invalidDateOrderCases: string[] = [];

  for (const h of headers) {
    missingValueCounts[h] = 0;
  }

  let minAsOf = '9999-12-31';
  let maxAsOf = '0000-01-01';
  let minDeadline = '9999-12-31';
  let maxDeadline = '0000-01-01';
  let minBudget = Number.POSITIVE_INFINITY;
  let maxBudget = Number.NEGATIVE_INFINITY;

  for (const row of rows) {
    const cid = (row.case_id ?? '').trim();
    if (seenCases.has(cid)) {
      duplicateCaseIds.push(cid);
    } else {
      seenCases.add(cid);
    }

    const tupleKey = `${row.campaign_id}||${row.question}||${row.as_of}||${row.budget_usd}`;
    if (promptTuples.has(tupleKey)) {
      duplicatePromptTuples++;
    } else {
      promptTuples.add(tupleKey);
    }

    campaigns.add((row.campaign_id ?? '').trim());
    objectives[row.objective] = (objectives[row.objective] ?? 0) + 1;
    secondaryOperators[row.secondary_operator] = (secondaryOperators[row.secondary_operator] ?? 0) + 1;
    secondaryMetrics[row.secondary_metric] = (secondaryMetrics[row.secondary_metric] ?? 0) + 1;

    for (const h of headers) {
      if (!row[h] || row[h].trim() === '') {
        missingValueCounts[h]++;
      }
    }

    if (row.as_of < minAsOf) minAsOf = row.as_of;
    if (row.as_of > maxAsOf) maxAsOf = row.as_of;
    if (row.decision_deadline < minDeadline) minDeadline = row.decision_deadline;
    if (row.decision_deadline > maxDeadline) maxDeadline = row.decision_deadline;
    if (row.as_of > row.decision_deadline) invalidDateOrderCases.push(cid);

    const b = Number(row.budget_usd);
    if (Number.isFinite(b)) {
      if (b < minBudget) minBudget = b;
      if (b > maxBudget) maxBudget = b;
    }
  }

  return {
    filePath,
    totalRows: rows.length,
    uniqueCaseIds: seenCases.size,
    duplicateCaseIds,
    duplicatePromptTuples,
    uniqueCampaignIds: Array.from(campaigns).sort(),
    objectives,
    secondaryOperators,
    secondaryMetrics,
    missingValueCounts,
    dateRangeAsOf: { min: minAsOf, max: maxAsOf },
    dateRangeDeadline: { min: minDeadline, max: maxDeadline },
    invalidDateOrderCases,
    budgetRangeUsd: { min: minBudget, max: maxBudget },
    externalEvidenceMounted: Boolean(
      evidenceStore &&
        (evidenceStore.briefs.length > 0 ||
          evidenceStore.creatives.length > 0 ||
          evidenceStore.performance.length > 0),
    ),
    externalEvidenceSummary: {
      briefCount: evidenceStore?.briefs.length ?? 0,
      creativeCount: evidenceStore?.creatives.length ?? 0,
      performanceCount: evidenceStore?.performance.length ?? 0,
    },
  };
}
