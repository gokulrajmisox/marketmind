import { compareOperator } from '../constraints/constraintEngine';
import { MarketingRequest } from '../domain/types';
import {
  AbTestCatalogItem,
  AdLimitCatalogItem,
  CreativeAssetItem,
  DeliveryCatalogItem,
  MountedHackerrankDataset,
  OutcomeCatalogItem,
  SecondaryCatalogItem,
} from '../ingestion/hackerrankBridge';
import { parseMonthDayToIsoDate } from '../ingestion/requestParser';
import { roundTo } from '../statistics/mathUtils';

export interface AnalyzedAbComparisonEntry {
  status: 'analyzed';
  comparison_id: string;
  arms: string[];
  varied: string[];
  held_fixed: string[];
  finding: string;
}

export interface ProposedComparisonEntry {
  status: 'proposed';
  comparison_id: null;
  arms: string[];
  varied: string[];
  held_fixed: string[];
  estimated_cost_usd?: number;
  available_for_test_usd?: number;
  fits_budget?: boolean;
  fits_deadline?: boolean;
  decision_rule: string;
}

export interface AnalyzedAbBundle {
  comparisons: AnalyzedAbComparisonEntry[];
  evidenceRefs: Array<{ source_id: string; detail: string }>;
}

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseCountToken(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  return WORD_NUMBERS[cleaned] ?? null;
}

function addUtcDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Normalizes any scope reference ("Twin Cities (scope_1379)" or "ad_09__scope_1379")
 * strictly to its canonical `scope_id` matching `case_scopes.sqlite` and `allocations_json`.
 */
export function extractCanonicalScopeId(value: string, fallbackOptionId?: string): string {
  const trimmed = (value ?? '').trim();
  if (/^scope_[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
  const parensMatch = trimmed.match(/\((scope_[A-Za-z0-9_-]+)\)/);
  if (parensMatch) return parensMatch[1];
  const inlineMatch = trimmed.match(/\b(scope_\d+)\b/);
  if (inlineMatch) return inlineMatch[1];
  if (fallbackOptionId) {
    const parts = fallbackOptionId.split('__');
    const second = (parts[1] ?? '').trim();
    const fallbackMatch = second.match(/\b(scope_[A-Za-z0-9_-]+)\b/);
    if (fallbackMatch) return fallbackMatch[1];
    if (second) return second;
  }
  return trimmed || 'scope_unknown';
}

function selectLatestOutcome(
  outcomes: OutcomeCatalogItem[],
  deliveryId: string,
  successEvent: string,
  asOf: string,
): OutcomeCatalogItem | null {
  const matches = outcomes
    .filter(
      (o) =>
        o.deliveryId === deliveryId &&
        o.stage === 'outcome' &&
        o.event === successEvent &&
        o.reportedOn <= asOf,
    )
    .sort((a, b) => {
      const cmp = b.reportedOn.localeCompare(a.reportedOn);
      if (cmp !== 0) return cmp;
      const aSettled = a.count !== null && (!a.settlesOn || a.settlesOn <= asOf) ? 1 : 0;
      const bSettled = b.count !== null && (!b.settlesOn || b.settlesOn <= asOf) ? 1 : 0;
      return bSettled - aSettled;
    });
  return matches[0] ?? null;
}

function selectLatestSecondary(
  secondaries: SecondaryCatalogItem[],
  deliveryId: string,
  secondaryMetric: string,
  asOf: string,
): SecondaryCatalogItem | null {
  const matches = secondaries
    .filter(
      (s) =>
        s.deliveryId === deliveryId &&
        s.metric === secondaryMetric &&
        s.reportedOn <= asOf,
    )
    .sort((a, b) => {
      const cmp = b.reportedOn.localeCompare(a.reportedOn);
      if (cmp !== 0) return cmp;
      const aSettled =
        a.numerator !== null &&
        a.denominator !== null &&
        (!a.settlesOn || a.settlesOn <= asOf)
          ? 1
          : 0;
      const bSettled =
        b.numerator !== null &&
        b.denominator !== null &&
        (!b.settlesOn || b.settlesOn <= asOf)
          ? 1
          : 0;
      return bSettled - aSettled;
    });
  return matches[0] ?? null;
}

function cleanChangedSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => {
      if (!s) return false;
      if (/^This is the .+ (?:control|treatment)\b/i.test(s)) return false;
      if (/^The caption opens with\b/i.test(s)) return false;
      if (/^The button reads\b/i.test(s)) return false;
      if (/^The ad has no CTA label\.?$/i.test(s)) return false;
      if (/^Arm [AB] contains the change\.?$/i.test(s)) return false;
      if (/^The incumbent retains the original first sentence\.?$/i.test(s)) return false;
      if (/^Use the (?:served )?ad catalog\b/i.test(s)) return false;
      return true;
    })
    .map((s) => s.replace(/\.$/, '').trim());
}

function extractVariedAndHeldFixed(
  armRowsMap: Map<string, Array<{ ab: AbTestCatalogItem; del: DeliveryCatalogItem; ad?: CreativeAssetItem }>>,
  armIds: string[],
): { varied: string[]; heldFixed: string[] } {
  const variedSet = new Set<string>();

  for (const armId of armIds) {
    const entries = armRowsMap.get(armId) ?? [];
    for (const { ab } of entries) {
      for (const s of cleanChangedSentences(ab.changedElement)) {
        if (/The caption adds “[^”]+” before the original first sentence/i.test(s)) {
          variedSet.add(s.replace(/^The caption adds /, 'Added opening line ').replace(/ before the original first sentence$/i, ''));
        } else if (/^Added an opening line to the existing ad copy$/i.test(s)) {
          variedSet.add('Added an opening line to the existing ad copy');
        } else if (/^Primary ad copy language/i.test(s)) {
          variedSet.add(s);
        } else if (/^The (?:CTA|attachment) changed/i.test(s)) {
          variedSet.add(s);
        } else if (/^The handoff confirms/i.test(s) || /^The traffic handoff/i.test(s) || /^The two captions/i.test(s)) {
          variedSet.add(s);
        } else if (!/^The planned comparison changed the presentation$/i.test(s)) {
          variedSet.add(s);
        }
      }
    }
  }

  // Cross-check creative differences from ads.sqlite when 2 arms exist
  if (armIds.length >= 2) {
    const adA = armRowsMap.get(armIds[0])?.[0]?.ad;
    const adB = armRowsMap.get(armIds[1])?.[0]?.ad;
    if (adA && adB && adA.adId !== adB.adId) {
      if ((adA.cta ?? '') !== (adB.cta ?? '')) {
        variedSet.add(`CTA (${adA.cta ?? 'none'} vs ${adB.cta ?? 'none'})`);
      }
      if (adA.mediaType !== adB.mediaType || adA.mediaPaths.join('|') !== adB.mediaPaths.join('|')) {
        variedSet.add(`Creative media (${adA.adId} vs ${adB.adId})`);
      }
      if (variedSet.size === 0 && (adA.adCopy ?? '') !== (adB.adCopy ?? '')) {
        variedSet.add(`Ad copy variant (${adA.adId} vs ${adB.adId})`);
      }
    }
  }

  if (variedSet.size === 0) {
    variedSet.add('Creative presentation / copy variant between arms');
  }

  // Parse held_fixed concisely from the recorded control statements
  const heldSet = new Set<string>();
  const firstEntry = armRowsMap.get(armIds[0])?.[0]?.ab;
  if (firstEntry) {
    const hfText = firstEntry.heldFixed;
    const sharedClause =
      hfText.match(/(?:Both arms shared|matched conditions were|the test kept|Design controls and observed settings:|Same)\s+([^.]+)/i)?.[1] ??
      hfText.split('.')[0];
    const normalizedClause = sharedClause.replace(/\bfixed$/i, '').trim();
    const parts = normalizedClause
      .split(/,\s*(?:and\s+)?|\s+and\s+/i)
      .map((p) => p.replace(/^same\s+/i, '').trim())
      .filter((p) => p.length > 1 && !/^the\s+[A-Z]/i.test(p));
    for (const p of parts) {
      heldSet.add(p);
    }
  }
  if (heldSet.size === 0) {
    heldSet.add('audience');
    heldSet.add('placement');
    heldSet.add('delivery dates');
    heldSet.add('total arm spend');
  }

  return {
    varied: Array.from(variedSet).slice(0, 4),
    heldFixed: Array.from(heldSet).slice(0, 10),
  };
}

/**
 * Joins `ab_tests.sqlite` -> `delivery_report.sqlite` -> `case_scopes.sqlite` filtered by
 * `reported_on <= as_of`, pooling multi-delivery arms and citing `comparison_id` in evidence refs.
 */
export function buildAnalyzedAbComparisonsForRequest(
  dataset: MountedHackerrankDataset,
  request: MarketingRequest,
): AnalyzedAbBundle {
  const caseScopeIds = new Set(
    dataset.scopes.filter((s) => s.caseId === request.caseId).map((s) => s.scopeId),
  );
  if (caseScopeIds.size === 0 || dataset.abTests.length === 0) {
    return { comparisons: [], evidenceRefs: [] };
  }

  const deliveryById = new Map<string, DeliveryCatalogItem>();
  for (const d of dataset.deliveries) {
    if (caseScopeIds.has(d.scopeId) && d.deliveryDate <= request.asOf) {
      deliveryById.set(d.deliveryId, d);
    }
  }
  const adById = new Map<string, CreativeAssetItem>(
    dataset.creatives.map((c) => [c.adId, c]),
  );

  // Filter ab_tests strictly by case deliveries and reportedOn <= request.asOf
  const byComparison = new Map<
    string,
    Array<{ ab: AbTestCatalogItem; del: DeliveryCatalogItem; ad?: CreativeAssetItem }>
  >();

  for (const ab of dataset.abTests) {
    if (ab.reportedOn > request.asOf) continue;
    const del = deliveryById.get(ab.deliveryId);
    if (!del) continue;
    const arr = byComparison.get(ab.comparisonId) ?? [];
    arr.push({ ab, del, ad: adById.get(del.adId) });
    byComparison.set(ab.comparisonId, arr);
  }

  if (byComparison.size === 0) {
    return { comparisons: [], evidenceRefs: [] };
  }

  const comparisons: AnalyzedAbComparisonEntry[] = [];
  const evidenceRefs: Array<{ source_id: string; detail: string }> = [];

  for (const compId of Array.from(byComparison.keys()).sort()) {
    const items = byComparison.get(compId)!;
    const byArm = new Map<
      string,
      Array<{ ab: AbTestCatalogItem; del: DeliveryCatalogItem; ad?: CreativeAssetItem }>
    >();
    for (const item of items) {
      const list = byArm.get(item.ab.armId) ?? [];
      list.push(item);
      byArm.set(item.ab.armId, list);
    }
    const armIds = Array.from(byArm.keys()).sort();
    const { varied, heldFixed } = extractVariedAndHeldFixed(byArm, armIds);

    interface ArmSummary {
      armId: string;
      adIds: string[];
      deliveryIds: string[];
      spendUsd: number;
      outcomeStatus: 'confirmed' | 'pending' | 'unavailable';
      totalOutcomes: number | null;
      pendingOutcomeDate: string | null;
      cpaUsd: number | null;
      netValueUsd: number | null;
      secondaryStatus: 'confirmed' | 'pending' | 'unavailable';
      secNumerator: number | null;
      secDenominator: number | null;
      secRatePct: number | null;
      meetsLimit: boolean | null;
      pendingSecondaryDate: string | null;
      summaryText: string;
    }

    const armSummaries: ArmSummary[] = [];

    for (const armId of armIds) {
      const armEntries = (byArm.get(armId) ?? []).sort((a, b) =>
        a.del.deliveryId.localeCompare(b.del.deliveryId),
      );
      const deliveryIds = armEntries.map((e) => e.del.deliveryId);
      const adIds = Array.from(new Set(armEntries.map((e) => e.del.adId)));
      const spendUsd = roundTo(
        armEntries.reduce((s, e) => s + e.del.spendUsd, 0),
        2,
      );

      let allOutcomesSettled = armEntries.length > 0;
      let hasOutcomeRow = false;
      let outcomeSum = 0;
      let pendingOutcomeDate: string | null = null;

      let allSecSettled = armEntries.length > 0;
      let hasSecRow = false;
      let secNumSum = 0;
      let secDenSum = 0;
      let pendingSecondaryDate: string | null = null;

      for (const { del } of armEntries) {
        const out = selectLatestOutcome(
          dataset.outcomes,
          del.deliveryId,
          request.successEvent,
          request.asOf,
        );
        if (!out) {
          allOutcomesSettled = false;
        } else {
          hasOutcomeRow = true;
          if (out.count !== null && (!out.settlesOn || out.settlesOn <= request.asOf)) {
            outcomeSum += out.count;
          } else {
            allOutcomesSettled = false;
            if (out.settlesOn) pendingOutcomeDate = out.settlesOn;
          }
        }

        const sec = selectLatestSecondary(
          dataset.secondaries,
          del.deliveryId,
          request.secondaryMetric,
          request.asOf,
        );
        if (!sec) {
          allSecSettled = false;
        } else {
          hasSecRow = true;
          if (
            sec.numerator !== null &&
            sec.denominator !== null &&
            sec.denominator > 0 &&
            (!sec.settlesOn || sec.settlesOn <= request.asOf)
          ) {
            secNumSum += sec.numerator;
            secDenSum += sec.denominator;
          } else {
            allSecSettled = false;
            if (sec.denominator !== null) secDenSum += sec.denominator;
            if (sec.settlesOn) pendingSecondaryDate = sec.settlesOn;
          }
        }
      }

      const outcomeStatus: ArmSummary['outcomeStatus'] = allOutcomesSettled
        ? 'confirmed'
        : hasOutcomeRow
          ? 'pending'
          : 'unavailable';
      const totalOutcomes = outcomeStatus === 'confirmed' ? outcomeSum : null;
      const cpaUsd =
        totalOutcomes !== null && totalOutcomes > 0
          ? roundTo(spendUsd / totalOutcomes, 2)
          : null;
      const unitNet =
        request.outcomeValueUsd !== null
          ? request.outcomeValueUsd - (request.incentiveCostUsd ?? 0)
          : null;
      const netValueUsd =
        totalOutcomes !== null && unitNet !== null
          ? roundTo(totalOutcomes * unitNet - spendUsd, 2)
          : null;

      const secondaryStatus: ArmSummary['secondaryStatus'] =
        allSecSettled && secDenSum > 0
          ? 'confirmed'
          : hasSecRow
            ? 'pending'
            : 'unavailable';
      const secRatePct =
        secondaryStatus === 'confirmed'
          ? roundTo((secNumSum / secDenSum) * 100, 2)
          : null;
      const meetsLimit =
        secRatePct !== null
          ? compareOperator(secRatePct, request.secondaryOperator, request.secondaryLimitPct)
          : null;

      const delTag =
        deliveryIds.length > 1
          ? ` (pooled ${deliveryIds.join('+')})`
          : ` (${deliveryIds[0]})`;

      let primaryPart = '';
      if (outcomeStatus === 'confirmed' && totalOutcomes !== null) {
        if (request.objective === 'net_value' && netValueUsd !== null) {
          primaryPart = `${totalOutcomes} ${request.successEvent} (CPA $${cpaUsd?.toFixed(2) ?? 'N/A'}, net value $${netValueUsd.toFixed(2)})`;
        } else if (request.objective === 'max_confirmed_outcomes') {
          primaryPart = `${totalOutcomes} ${request.successEvent}${cpaUsd !== null ? ` ($${cpaUsd.toFixed(2)}/outcome)` : ''}`;
        } else {
          primaryPart = `${totalOutcomes} ${request.successEvent} ($${cpaUsd?.toFixed(2) ?? 'N/A'} ${request.objective})`;
        }
      } else if (outcomeStatus === 'pending') {
        primaryPart = `${request.successEvent} pending${pendingOutcomeDate ? ` (settles ${pendingOutcomeDate})` : ' at cutoff'}`;
      } else {
        primaryPart = `${request.successEvent} unavailable at cutoff`;
      }

      let secPart = '';
      if (secondaryStatus === 'confirmed' && secRatePct !== null) {
        secPart = `${request.secondaryMetric} ${secRatePct}% (${secNumSum}/${secDenSum}, ${meetsLimit ? 'meets' : 'misses'} ${request.secondaryOperator} ${request.secondaryLimitPct}% limit)`;
      } else if (secondaryStatus === 'pending') {
        secPart = `${request.secondaryMetric} pending${pendingSecondaryDate ? ` (settles ${pendingSecondaryDate})` : ''} vs ${request.secondaryOperator} ${request.secondaryLimitPct}% limit`;
      } else {
        secPart = `${request.secondaryMetric} unavailable at cutoff`;
      }

      armSummaries.push({
        armId,
        adIds,
        deliveryIds,
        spendUsd,
        outcomeStatus,
        totalOutcomes,
        pendingOutcomeDate,
        cpaUsd,
        netValueUsd,
        secondaryStatus,
        secNumerator: secondaryStatus === 'confirmed' ? secNumSum : null,
        secDenominator: secDenSum > 0 ? secDenSum : null,
        secRatePct,
        meetsLimit,
        pendingSecondaryDate,
        summaryText: `${armId} [${adIds.join(',')}${delTag}] spent $${spendUsd.toFixed(2)}: ${primaryPart}; ${secPart}`,
      });
    }

    // Add concise comparison verdict sentence
    let verdict = '';
    const compliantConfirmed = armSummaries.filter(
      (a) => a.outcomeStatus === 'confirmed' && a.meetsLimit === true,
    );
    const pendingAny = armSummaries.filter(
      (a) => a.outcomeStatus === 'pending' || a.secondaryStatus === 'pending',
    );
    const failedArms = armSummaries.filter((a) => a.meetsLimit === false);
    if (pendingAny.length > 0) {
      verdict = `Verdict: ${pendingAny.map((a) => a.armId).join(', ')} still pending full settlement at ${request.asOf}.`;
    } else if (compliantConfirmed.length > 0) {
      const winner = [...compliantConfirmed].sort((a, b) => {
        if (request.objective === 'net_value' && a.netValueUsd !== null && b.netValueUsd !== null) {
          return b.netValueUsd - a.netValueUsd;
        }
        if (request.objective === 'max_confirmed_outcomes') {
          return (b.totalOutcomes ?? 0) - (a.totalOutcomes ?? 0);
        }
        return (a.cpaUsd ?? Number.POSITIVE_INFINITY) - (b.cpaUsd ?? Number.POSITIVE_INFINITY);
      })[0];
      verdict =
        failedArms.length > 0
          ? `Verdict: ${failedArms.map((a) => a.armId).join(', ')} violated ${request.secondaryMetric}; ${winner.armId} is the compliant winner.`
          : `Verdict: ${winner.armId} leads within the ${request.secondaryOperator} ${request.secondaryLimitPct}% limit.`;
    } else if (failedArms.length === armSummaries.length && armSummaries.length > 0) {
      verdict = `Verdict: neither arm satisfied ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%.`;
    }

    const finding = [...armSummaries.map((a) => a.summaryText), verdict]
      .filter(Boolean)
      .join('. ')
      .replace(/\.\./g, '.');

    comparisons.push({
      status: 'analyzed',
      comparison_id: compId,
      arms: armIds,
      varied,
      held_fixed: heldFixed,
      finding,
    });

    evidenceRefs.push({
      source_id: compId,
      detail: finding,
    });
  }

  return { comparisons, evidenceRefs };
}

interface SlotSchedule {
  name: string;
  startDate: string;
  totalCostUsd: number;
  requiredPerArm: number;
  availablePerArm: number;
  dailyRatePerArm: number;
  reviewDays: number;
  deliveryDays: number;
  resultDate: string;
  rosterOk: boolean;
}

function parseSlotScheduleFromLimits(
  dataset: MountedHackerrankDataset,
  request: MarketingRequest,
): {
  estimatedCostUsd: number;
  statedDeadline?: string;
  fitsDeadline?: boolean;
  scheduleSummary: string;
  testMarket?: string;
  variedLabel?: string;
  adLimitId?: string;
} | null {
  const caseScopeIds = new Set(
    dataset.scopes.filter((s) => s.caseId === request.caseId).map((s) => s.scopeId),
  );
  if (caseScopeIds.size === 0) return null;

  const activeLimits = dataset.adLimits
    .filter(
      (l) =>
        caseScopeIds.has(l.scopeId) &&
        l.effectiveOn <= request.asOf &&
        l.reportedOn <= request.asOf,
    )
    .sort((a, b) => {
      const effCmp = b.effectiveOn.localeCompare(a.effectiveOn);
      if (effCmp !== 0) return effCmp;
      return b.reportedOn.localeCompare(a.reportedOn);
    });

  // 1. Multi-slot quote (e.g. case_433 / case_459 Standard vs Accelerated)
  const multiSlotLim = activeLimits.find(
    (l) => /Standard costs \$\d+/i.test(l.reason) && /Accelerated costs \$\d+/i.test(l.reason),
  );
  if (multiSlotLim) {
    const startMd = multiSlotLim.reason.match(/Start\s+([A-Z][a-z]+\s+\d{1,2})/i)?.[1];
    const startDate = (startMd ? parseMonthDayToIsoDate(startMd, request.asOf) : undefined) ?? request.asOf;
    const reviewWord = multiSlotLim.reason.match(/allow\s+(\w+)\s+more\s+days\s+after\s+delivery/i)?.[1];
    const reviewDays = parseCountToken(reviewWord) ?? 2;

    const stdMatch = multiSlotLim.reason.match(
      /Standard costs \$(\d+(?:\.\d+)?) total,\s*needs (\d+) assigned users per arm,\s*has (\d+) available per arm in total,\s*and delivers (\d+) per arm per day/i,
    );
    const accMatch = multiSlotLim.reason.match(
      /Accelerated costs \$(\d+(?:\.\d+)?) total,\s*needs (\d+) per arm,\s*can deliver (\d+) per arm per day,\s*and has (\d+) approved unique users per arm/i,
    );
    const slots: SlotSchedule[] = [];
    if (stdMatch) {
      const reqArm = Number(stdMatch[2]);
      const availArm = Number(stdMatch[3]);
      const dailyArm = Number(stdMatch[4]);
      const deliveryDays = Math.ceil(reqArm / Math.max(1, dailyArm));
      slots.push({
        name: 'Standard',
        startDate,
        totalCostUsd: Number(stdMatch[1]),
        requiredPerArm: reqArm,
        availablePerArm: availArm,
        dailyRatePerArm: dailyArm,
        reviewDays,
        deliveryDays,
        resultDate: addUtcDays(startDate, deliveryDays + reviewDays),
        rosterOk: availArm >= reqArm,
      });
    }
    if (accMatch) {
      const reqArm = Number(accMatch[2]);
      const dailyArm = Number(accMatch[3]);
      const availArm = Number(accMatch[4]);
      const deliveryDays = Math.ceil(reqArm / Math.max(1, dailyArm));
      slots.push({
        name: 'Accelerated',
        startDate,
        totalCostUsd: Number(accMatch[1]),
        requiredPerArm: reqArm,
        availablePerArm: availArm,
        dailyRatePerArm: dailyArm,
        reviewDays,
        deliveryDays,
        resultDate: addUtcDays(startDate, deliveryDays + reviewDays),
        rosterOk: availArm >= reqArm,
      });
    }

    if (slots.length > 0) {
      const deadline = request.inlineFacts.statedTestResultDeadline;
      const feasibleSlots = slots.filter(
        (s) => s.rosterOk && (!deadline || s.resultDate <= deadline),
      );
      const chosen =
        feasibleSlots.length > 0
          ? feasibleSlots.sort((a, b) => b.requiredPerArm - a.requiredPerArm)[0]
          : (slots.find((s) => s.rosterOk) ?? slots[0]);
      const fitsDeadline = deadline
        ? feasibleSlots.length > 0
        : undefined;
      const slotNotes = slots
        .map(
          (s) =>
            `${s.name}: $${s.totalCostUsd} total (${s.availablePerArm}/${s.requiredPerArm} per arm roster, result ${s.resultDate})`,
        )
        .join('; ');
      return {
        estimatedCostUsd: roundTo(chosen.totalCostUsd, 2),
        statedDeadline: deadline,
        fitsDeadline,
        scheduleSummary: `${chosen.name} selected (${slotNotes})`,
        testMarket: 'US',
        adLimitId: multiSlotLim.limitId,
      };
    }
  }

  // 2. Single-slot signed placement quote with pricing + delivery/review schedule (e.g. case_50, 88, 138, 426)
  const pricedLim = activeLimits.find(
    (l) =>
      /(?:media floor is|Media is)\s+\$\d+/i.test(l.reason) &&
      /(?:per arm|for each arm)/i.test(l.reason),
  );
  if (pricedLim) {
    const mediaPerArm = Number(
      pricedLim.reason.match(/(?:media floor is|Media is)\s+\$(\d+(?:\.\d+)?)/i)?.[1] ?? 0,
    );
    const setupMatch = pricedLim.reason.match(/setup (?:is|charge is)\s+\$(\d+(?:\.\d+)?)/i);
    const setupFee = setupMatch ? Number(setupMatch[1]) : 0;
    const totalCost = roundTo(mediaPerArm * 2 + setupFee, 2);

    const isoStart = pricedLim.reason.match(/begins\s+(\d{4}-\d{2}-\d{2})/i)?.[1];
    const mdStart = pricedLim.reason.match(/test slot is\s+([A-Z][a-z]+\s+\d{1,2})/i)?.[1];
    const startDate =
      isoStart ?? (mdStart ? parseMonthDayToIsoDate(mdStart, request.asOf) : undefined) ?? request.asOf;

    const reqArm = Number(
      pricedLim.reason.match(/(?:must book|takes)\s+(\d+)\s+(?:distinct|unique)/i)?.[1] ?? 0,
    );
    const availArm = Number(
      pricedLim.reason.match(/(\d+)\s+available per arm/i)?.[1] ?? reqArm,
    );
    const dailyRate = Number(
      pricedLim.reason.match(/(?:assigned|assign)\s+(\d+)\s+per arm/i)?.[1] ?? reqArm,
    );
    const reviewWord = pricedLim.reason.match(/Allow\s+(\w+)\s+days?\s+after\s+delivery/i)?.[1];
    const reviewDays = parseCountToken(reviewWord) ?? 2;

    const deliveryDays = dailyRate > 0 && reqArm > 0 ? Math.ceil(reqArm / dailyRate) : 1;
    const resultDate = addUtcDays(startDate, deliveryDays + reviewDays);
    const rosterOk = availArm >= reqArm;
    const deadline = request.inlineFacts.statedTestResultDeadline;
    const fitsDeadline = deadline ? rosterOk && resultDate <= deadline : undefined;

    return {
      estimatedCostUsd: totalCost,
      statedDeadline: deadline,
      fitsDeadline,
      scheduleSummary: `$${mediaPerArm}/arm + $${setupFee} setup = $${totalCost}; start ${startDate} + ${deliveryDays}d delivery + ${reviewDays}d review = result ${resultDate}${deadline ? ` vs ${deadline} deadline` : ''}`,
      adLimitId: pricedLim.limitId,
    };
  }

  return null;
}

/**
 * Evaluates test cost, post-rollout available balance (`unallocated_budget_usd`), `fits_budget`,
 * and (strictly when a result deadline is specified) `fits_deadline` for `status: "proposed"` comparisons.
 */
export function buildProposedTestFeasibilityComparison(params: {
  dataset: MountedHackerrankDataset | null;
  request: MarketingRequest;
  availableForTestUsd: number;
  baseComparison?: Record<string, unknown> | null;
}): ProposedComparisonEntry | null {
  const { dataset, request, availableForTestUsd, baseComparison } = params;
  const limitSpec = dataset ? parseSlotScheduleFromLimits(dataset, request) : null;
  const reqTest = request.inlineFacts.testBudgetRequirement;

  if (!limitSpec && !reqTest) {
    return null;
  }

  const estimatedCostUsd = limitSpec
    ? limitSpec.estimatedCostUsd
    : roundTo(reqTest!.minMediaPerArmUsd * reqTest!.arms + reqTest!.setupFeeUsd, 2);
  const availUsd = roundTo(availableForTestUsd, 2);
  const fitsBudget = availUsd + 1e-6 >= estimatedCostUsd;
  const statedDeadline = limitSpec?.statedDeadline ?? reqTest?.statedResultDeadline ?? request.inlineFacts.statedTestResultDeadline;
  const fitsDeadline = limitSpec?.fitsDeadline;

  const marketLabel =
    limitSpec?.testMarket ??
    reqTest?.testMarket ??
    'target test market';

  const qFirstSentence = request.question.split(/(?<=[.!?])\s+/)[0] ?? request.question;
  const variedText =
    request.inlineFacts.draftCreativeQuestion
      ? request.inlineFacts.draftCreativeQuestion
      : limitSpec
        ? `Opening copy / overlay timing test in ${marketLabel === 'target test market' ? 'approved test market' : marketLabel}`
        : `Single-variable A/B test (${qFirstSentence.slice(0, 90)})`;

  const arms = [
    `A: incumbent rollout creative (${marketLabel})`,
    `B: single-variable proposed edit (${marketLabel})`,
  ];
  const heldFixed = [
    marketLabel !== 'target test market' ? `${marketLabel} audience` : 'target audience',
    'placement',
    'CTA',
    'offer',
    'equal arm spend',
  ];

  const budgetNote = fitsBudget
    ? `$${estimatedCostUsd} required <= $${availUsd} remaining balance`
    : `$${estimatedCostUsd} required exceeds $${availUsd} remaining balance by $${roundTo(estimatedCostUsd - availUsd, 2)}`;
  const deadlineNote =
    fitsDeadline !== undefined && statedDeadline
      ? `; deadline ${statedDeadline}: ${fitsDeadline ? 'fits schedule' : 'cannot settle in time'} (${limitSpec?.scheduleSummary ?? ''})`
      : '';

  const entry: ProposedComparisonEntry = {
    status: 'proposed',
    comparison_id: null,
    arms,
    varied: [variedText],
    held_fixed: heldFixed,
    estimated_cost_usd: estimatedCostUsd,
    available_for_test_usd: availUsd,
    fits_budget: fitsBudget,
    ...(fitsDeadline !== undefined ? { fits_deadline: fitsDeadline } : {}),
    decision_rule: `Switch only if both arms settle by cutoff, improve ${request.objective}, and satisfy ${request.secondaryMetric} ${request.secondaryOperator} ${request.secondaryLimitPct}%. Feasibility: ${budgetNote}${deadlineNote}.`,
  };

  return entry;
}

/**
 * Condenses multi-scope `arms` and preserves analyzed + proposed comparisons concisely
 * without dumping dozens of raw placement IDs.
 */
export function mergeAndEnrichComparisonsForRequest(params: {
  dataset: MountedHackerrankDataset | null;
  request: MarketingRequest;
  availableForTestUsd: number;
  rawEngineProposed?: Array<Record<string, unknown>>;
}): {
  comparisons: Array<Record<string, unknown>>;
  analyzedEvidenceRefs: Array<{ source_id: string; detail: string }>;
} {
  const { dataset, request, availableForTestUsd, rawEngineProposed = [] } = params;
  const analyzedBundle = dataset
    ? buildAnalyzedAbComparisonsForRequest(dataset, request)
    : { comparisons: [], evidenceRefs: [] };

  const existingProposed = rawEngineProposed.find((c) => c.status === 'proposed') ?? null;
  const pricedProposed = buildProposedTestFeasibilityComparison({
    dataset,
    request,
    availableForTestUsd,
    baseComparison: existingProposed,
  });

  const finalProposed: Array<Record<string, unknown>> = [];
  if (pricedProposed) {
    finalProposed.push(pricedProposed as unknown as Record<string, unknown>);
  } else if (existingProposed) {
    const rawArms = Array.isArray(existingProposed.arms)
      ? existingProposed.arms.map((a) => String(a))
      : [];
    const summarizedArms =
      rawArms.length > 4
        ? [...rawArms.slice(0, 3).map((a) => a.split('__')[0]), `(+${rawArms.length - 3} placements)`]
        : rawArms.map((a) => extractCanonicalScopeId(a, a) !== a ? a.replace(/\s*\([^)]+\)/, '') : a);
    finalProposed.push({
      ...existingProposed,
      arms: Array.from(new Set(summarizedArms)).slice(0, 4),
    });
  }

  return {
    comparisons: [
      ...analyzedBundle.comparisons.map((c) => c as unknown as Record<string, unknown>),
      ...finalProposed,
    ],
    analyzedEvidenceRefs: analyzedBundle.evidenceRefs,
  };
}
