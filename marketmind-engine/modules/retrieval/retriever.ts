import {
  ClientBriefRecord,
  CreativeRecord,
  EvidenceStore,
  MarketingRequest,
  PerformanceRecord,
} from '../domain/types';

export interface RetrievedEvidenceBundle {
  request: MarketingRequest;
  briefs: ClientBriefRecord[];
  creatives: CreativeRecord[];
  performance: PerformanceRecord[];
  blockedFutureRecords: {
    briefs: string[];
    creatives: string[];
    performance: string[];
  };
  excludedUnrelatedCampaignRecords: number;
  excludedUnsettledPendingRecords: string[];
  excludedOperationalExports: string[];
  sourceName: string;
}

/**
 * STAGE 2: Evidence Retrieval with exact identifier matching and strict temporal cutoff enforcement.
 * Never leaks data published, settled, or ending after request.asOf.
 * Never substitutes unrelated campaigns based on name similarity.
 */
export function retrieveEvidenceForRequest(
  request: MarketingRequest,
  store: EvidenceStore,
): RetrievedEvidenceBundle {
  const cutoff = request.asOf;
  const blockedFutureBriefs: string[] = [];
  const blockedFutureCreatives: string[] = [];
  const blockedFuturePerformance: string[] = [];
  const excludedPending: string[] = [];
  const excludedOperational: string[] = [];
  let excludedUnrelated = 0;

  const briefs: ClientBriefRecord[] = [];
  for (const brief of store.briefs) {
    if (brief.campaignId !== request.campaignId) {
      excludedUnrelated++;
      continue;
    }
    if (brief.publishedAt > cutoff || brief.effectiveDate > cutoff) {
      blockedFutureBriefs.push(brief.recordId);
      continue;
    }
    briefs.push(brief);
  }

  const creatives: CreativeRecord[] = [];
  for (const creative of store.creatives) {
    if (creative.campaignId !== request.campaignId) {
      excludedUnrelated++;
      continue;
    }
    if (creative.effectiveDate > cutoff) {
      blockedFutureCreatives.push(creative.recordId);
      continue;
    }
    creatives.push(creative);
  }

  const performance: PerformanceRecord[] = [];
  for (const rec of store.performance) {
    if (rec.campaignId !== request.campaignId) {
      excludedUnrelated++;
      continue;
    }
    // Strict temporal anti-leakage: reportingEnd and settledAt must both be <= asOf
    if (rec.reportingEnd > cutoff || rec.settledAt > cutoff) {
      blockedFuturePerformance.push(rec.recordId);
      continue;
    }
    if (rec.status === 'operational_export') {
      excludedOperational.push(rec.recordId);
      continue;
    }
    if (rec.status === 'pending') {
      excludedPending.push(rec.recordId);
      continue;
    }
    performance.push(rec);
  }

  return {
    request,
    briefs,
    creatives,
    performance,
    blockedFutureRecords: {
      briefs: blockedFutureBriefs,
      creatives: blockedFutureCreatives,
      performance: blockedFuturePerformance,
    },
    excludedUnrelatedCampaignRecords: excludedUnrelated,
    excludedUnsettledPendingRecords: excludedPending,
    excludedOperationalExports: excludedOperational,
    sourceName: store.sourceName,
  };
}
