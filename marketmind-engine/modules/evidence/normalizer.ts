import {
  ClientBriefRecord,
  EngineConfig,
  EvidenceLedgerEntry,
  MarketingRequest,
  NormalizedPerformanceRecord,
  PerformanceRecord,
} from '../domain/types';
import { RetrievedEvidenceBundle } from '../retrieval/retriever';

export interface NormalizationResult {
  normalizedPerformance: NormalizedPerformanceRecord[];
  activeBrief: ClientBriefRecord | null;
  conflictingBriefs: boolean;
  briefConflictDetails: string[];
  duplicateRecordIds: string[];
  staleRecordIds: string[];
  missingDenominatorRecordIds: string[];
  missingSuccessEventMappingIds: string[];
  provenanceLedger: EvidenceLedgerEntry[];
}

export function daysBetweenIso(startIso: string, endIso: string): number {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  const end = Date.parse(`${endIso}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.round((end - start) / (1000 * 60 * 60 * 24));
}

function makeDedupeKey(rec: PerformanceRecord): string {
  return [
    rec.campaignId,
    rec.adId,
    rec.creativeId,
    rec.market.toLowerCase(),
    rec.reportingStart,
    rec.reportingEnd,
    rec.successEvent,
    rec.spendOriginal,
    rec.confirmedOutcomes,
    rec.secondaryNumerator ?? 'null',
    rec.secondaryDenominator ?? 'null',
  ].join('|');
}

/**
 * STAGE 3: Evidence Normalization, Deduplication, Conflict Detection, and Provenance Ledger.
 */
export function normalizeEvidence(
  bundle: RetrievedEvidenceBundle,
  config: EngineConfig,
  retrievedAtIso?: string,
): NormalizationResult {
  const request: MarketingRequest = bundle.request;
  const timestampRetrieved = retrievedAtIso ?? `${request.asOf}T00:00:00Z`;
  const ledger: EvidenceLedgerEntry[] = [];

  // 1. Check client briefs for conflicts (same effective date or contradictory objective/successEvent)
  const sortedBriefs = [...bundle.briefs].sort((a, b) => {
    const byEff = b.effectiveDate.localeCompare(a.effectiveDate);
    if (byEff !== 0) return byEff;
    return b.publishedAt.localeCompare(a.publishedAt);
  });

  let conflictingBriefs = false;
  const briefConflictDetails: string[] = [];
  const activeBrief = sortedBriefs.length > 0 ? sortedBriefs[0] : null;

  if (sortedBriefs.length >= 2) {
    const latestEff = sortedBriefs[0].effectiveDate;
    const sameEffective = sortedBriefs.filter((b) => b.effectiveDate === latestEff);
    if (sameEffective.length > 1) {
      const objectives = new Set(sameEffective.map((b) => b.objective));
      const events = new Set(sameEffective.map((b) => b.successEvent));
      const markets = new Set(sameEffective.map((b) => [...b.approvedMarkets].sort().join(',')));
      if (objectives.size > 1 || events.size > 1 || markets.size > 1) {
        conflictingBriefs = true;
        briefConflictDetails.push(
          `Multiple client briefs share effective_date=${latestEff} with conflicting objective/successEvent/approvedMarkets (${sameEffective.map((b) => b.recordId).join(', ')}).`,
        );
      }
    }
  }

  for (const brief of sortedBriefs) {
    ledger.push({
      evidenceId: `ev_brief_${brief.recordId}`,
      sourceDataset: bundle.sourceName,
      originalRecordId: brief.recordId,
      clientId: brief.clientId,
      campaignId: brief.campaignId,
      creativeId: null,
      market: brief.approvedMarkets.join(';'),
      reportingPeriod: `${brief.effectiveDate}..${request.asOf}`,
      metric: 'client_brief_scope',
      rawValue: `${brief.objective}:${brief.successEvent}`,
      normalizedValue: `${brief.objective}:${brief.successEvent}`,
      transformationApplied: 'exact_id_temporal_filter',
      comparabilityClassification: 'unassessed',
      timestampRetrieved,
    });
  }

  // 2. Normalize performance records (preserve raw values alongside normalized values)
  const seenKeys = new Set<string>();
  const duplicateRecordIds: string[] = [];
  const staleRecordIds: string[] = [];
  const missingDenominatorRecordIds: string[] = [];
  const missingSuccessEventMappingIds: string[] = [];
  const normalizedPerformance: NormalizedPerformanceRecord[] = [];

  for (const rec of bundle.performance) {
    const notes: string[] = [];
    const dedupeKey = makeDedupeKey(rec);
    const isDuplicate = seenKeys.has(dedupeKey);
    if (isDuplicate) {
      duplicateRecordIds.push(rec.recordId);
      notes.push('Exact duplicate observation excluded from aggregation.');
    } else {
      seenKeys.add(dedupeKey);
    }

    // Currency normalization
    let spendUsd = rec.spendOriginal;
    if (rec.currency.toUpperCase() !== 'USD') {
      if (rec.exchangeRateToUsd && rec.exchangeRateToUsd > 0) {
        spendUsd = Number((rec.spendOriginal * rec.exchangeRateToUsd).toFixed(4));
        notes.push(`Converted ${rec.spendOriginal} ${rec.currency} -> $${spendUsd} USD @ ${rec.exchangeRateToUsd}.`);
      } else {
        notes.push(`Missing FX rate for currency ${rec.currency}; cannot normalize spend.`);
        spendUsd = Number.NaN;
      }
    }

    const reportingWindowDays = Math.max(1, daysBetweenIso(rec.reportingStart, rec.reportingEnd) + 1);
    const staleAgeDays = Math.max(0, daysBetweenIso(rec.reportingEnd, request.asOf));
    const isStale = staleAgeDays > config.statistics.stalenessMaxDays;
    if (isStale) {
      staleRecordIds.push(rec.recordId);
      notes.push(`Evidence ended ${staleAgeDays} days before as_of (threshold: ${config.statistics.stalenessMaxDays}d).`);
    }

    if (rec.successEvent !== request.successEvent) {
      missingSuccessEventMappingIds.push(rec.recordId);
      notes.push(`Record success_event "${rec.successEvent}" does not match requested "${request.successEvent}".`);
    }

    // Strict denominator validation: never calculate a rate when denominator is null, NaN, or <= 0
    const hasValidSecondaryDenominator =
      rec.secondaryMetricName === request.secondaryMetric &&
      rec.secondaryNumerator !== null &&
      rec.secondaryDenominator !== null &&
      Number.isFinite(rec.secondaryNumerator) &&
      Number.isFinite(rec.secondaryDenominator) &&
      rec.secondaryDenominator > 0 &&
      rec.secondaryNumerator >= 0 &&
      rec.secondaryNumerator <= rec.secondaryDenominator;

    if (!hasValidSecondaryDenominator) {
      missingDenominatorRecordIds.push(rec.recordId);
      notes.push(
        `Secondary metric "${request.secondaryMetric}" denominator missing/invalid (record metric="${rec.secondaryMetricName}", num=${rec.secondaryNumerator}, den=${rec.secondaryDenominator}).`,
      );
    }

    const secondaryRatePct = hasValidSecondaryDenominator
      ? Number((((rec.secondaryNumerator as number) / (rec.secondaryDenominator as number)) * 100).toFixed(4))
      : null;

    const costPerOutcomeUsd =
      Number.isFinite(spendUsd) && spendUsd >= 0 && rec.confirmedOutcomes > 0
        ? Number((spendUsd / rec.confirmedOutcomes).toFixed(4))
        : null;

    const outcomesPerDollar =
      Number.isFinite(spendUsd) && spendUsd > 0
        ? Number((rec.confirmedOutcomes / spendUsd).toFixed(6))
        : null;

    const conversionRate =
      rec.eligibleUnits !== undefined && rec.eligibleUnits !== null && rec.eligibleUnits > 0
        ? Number((rec.confirmedOutcomes / rec.eligibleUnits).toFixed(6))
        : null;

    // Effective unit contribution (signed contribution from inline request overrides or record/request value)
    const inlineContrib = request.inlineFacts.signedContributions
      .filter((c) => c.adId === rec.adId && c.effectiveDate <= request.asOf)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];

    const unitValue = inlineContrib?.contributionUsd ?? rec.outcomeValueUsd ?? request.outcomeValueUsd;
    const incentive = request.incentiveCostUsd ?? rec.incentiveCostUsd ?? 0;

    const netValueUsd =
      unitValue !== null && Number.isFinite(spendUsd)
        ? Number((rec.confirmedOutcomes * (unitValue - incentive) - spendUsd).toFixed(4))
        : null;

    normalizedPerformance.push({
      ...rec,
      spendUsd,
      reportingWindowDays,
      isDuplicate,
      isStale,
      staleAgeDays,
      hasValidSecondaryDenominator,
      secondaryRatePct,
      costPerOutcomeUsd,
      outcomesPerDollar,
      conversionRate,
      netValueUsd,
      normalizationNotes: notes,
    });

    ledger.push({
      evidenceId: `ev_perf_${rec.recordId}`,
      sourceDataset: rec.sourceDataset || bundle.sourceName,
      originalRecordId: rec.recordId,
      clientId: rec.clientId,
      campaignId: rec.campaignId,
      creativeId: rec.creativeId,
      market: rec.market,
      reportingPeriod: `${rec.reportingStart}..${rec.reportingEnd}`,
      metric: rec.successEvent,
      rawValue: `${rec.confirmedOutcomes} outcomes / ${rec.spendOriginal} ${rec.currency}`,
      normalizedValue: Number.isFinite(spendUsd)
        ? `${rec.confirmedOutcomes} outcomes / $${spendUsd} USD`
        : 'unnormalizable_currency',
      transformationApplied: notes.length > 0 ? notes.join(' ') : 'identity_validated',
      comparabilityClassification: 'unassessed',
      timestampRetrieved,
    });
  }

  // Record inline request facts in provenance ledger so every inline number is traceable
  if (request.inlineFacts.unresolvedAuditCohort) {
    const c = request.inlineFacts.unresolvedAuditCohort;
    ledger.push({
      evidenceId: `ev_inline_audit_${request.caseId}`,
      sourceDataset: 'marketing_requests.csv',
      originalRecordId: request.caseId,
      clientId: request.clientId,
      campaignId: request.campaignId,
      creativeId: null,
      market: null,
      reportingPeriod: `as_of:${request.asOf}`,
      metric: request.secondaryMetric,
      rawValue: `${c.observedBadEvents}/${c.adjudicatedCount} adjudicated (${c.unresolvedCount} unresolved of ${c.cohortSize})`,
      normalizedValue: `best=${((c.observedBadEvents / c.cohortSize) * 100).toFixed(2)}%, worst=${(((c.observedBadEvents + c.unresolvedCount * c.maxAdditionalPerUnresolved) / c.cohortSize) * 100).toFixed(2)}%`,
      transformationApplied: 'inline_unresolved_cohort_worst_case_bound',
      comparabilityClassification: 'unassessed',
      timestampRetrieved,
    });
  }

  for (const opt of request.inlineFacts.fixedBookingOptions) {
    ledger.push({
      evidenceId: `ev_inline_opt_${request.caseId}_${opt.optionId}`,
      sourceDataset: 'marketing_requests.csv',
      originalRecordId: request.caseId,
      clientId: request.clientId,
      campaignId: request.campaignId,
      creativeId: null,
      market: opt.legs.map((l) => l.market).join('+'),
      reportingPeriod: `as_of:${request.asOf}`,
      metric: request.successEvent,
      rawValue: `${opt.label}: $${opt.totalSpendUsd}`,
      normalizedValue: `${opt.legs.reduce((s, l) => s + l.projectedOutcomes, 0)} projected outcomes for $${opt.totalSpendUsd}`,
      transformationApplied: 'inline_fixed_booking_option_extraction',
      comparabilityClassification: 'unassessed',
      timestampRetrieved,
    });
  }

  return {
    normalizedPerformance,
    activeBrief,
    conflictingBriefs,
    briefConflictDetails,
    duplicateRecordIds,
    staleRecordIds,
    missingDenominatorRecordIds,
    missingSuccessEventMappingIds,
    provenanceLedger: ledger,
  };
}
