export interface ParsedScopeArm {
  raw: string;
  adId: string | null;
  market: string;
  scopeId: string | null;
}

export interface GroupedMarketScope {
  market: string;
  adIds: string[];
  scopeIds: string[];
  count: number;
  rawEntries: string[];
}

export interface GroupedComparisonArms {
  isMultiScope: boolean;
  totalEntries: number;
  uniqueMarkets: string[];
  uniqueAds: string[];
  marketGroups: GroupedMarketScope[];
  summaryText: string;
}

export interface FormattedIdentifierText {
  hasCondensedIdentifiers: boolean;
  conciseText: string;
  originalText: string;
  grouped: GroupedComparisonArms | null;
}

export interface PaginationResult<T> {
  items: T[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
  pageSize: number;
  startIndex: number;
  endIndex: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/**
 * Produces a deterministic 1-2 character editorial monogram for a brand name.
 * Never fabricates imagery; used purely as a typographic brand mark on neutral fallback surfaces.
 */
export function getBrandMonogram(brand: string | null | undefined): string {
  const cleaned = (brand ?? "").trim();
  if (!cleaned) return "MM";

  const words = cleaned
    .replace(/[&/+-]+/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter(Boolean);

  if (words.length === 0) return cleaned.slice(0, 2).toUpperCase();
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

const SCOPE_ARM_REGEX = /^(ad_[a-zA-Z0-9_-]+)__(.+?)\s*\((scope_[a-zA-Z0-9_-]+)\)$/;

/**
 * Parses a raw comparison arm identifier like "ad_09__Twin Cities (scope_1125)"
 * into structured market, ad, and scope fields while preserving the original string.
 */
export function parseScopeArmIdentifier(raw: string): ParsedScopeArm {
  const trimmed = raw.trim();
  const match = trimmed.match(SCOPE_ARM_REGEX);
  if (match) {
    return {
      raw: trimmed,
      adId: match[1],
      market: match[2].trim(),
      scopeId: match[3],
    };
  }
  return {
    raw: trimmed,
    adId: null,
    market: trimmed,
    scopeId: null,
  };
}

/**
 * Groups multi-scope arm arrays by Market and Ad ID so long lists of 10-80 scope IDs
 * read cleanly as structured summaries with expandable raw provenance records.
 */
export function groupComparisonArms(arms: string[]): GroupedComparisonArms {
  const parsed = arms.filter(Boolean).map(parseScopeArmIdentifier);
  const structuredCount = parsed.filter((p) => p.scopeId !== null).length;
  const isMultiScope = structuredCount >= 2;

  const marketMap = new Map<
    string,
    { adIds: Set<string>; scopeIds: Set<string>; rawEntries: string[] }
  >();
  const allAds = new Set<string>();

  for (const item of parsed) {
    const entry = marketMap.get(item.market) ?? {
      adIds: new Set<string>(),
      scopeIds: new Set<string>(),
      rawEntries: [],
    };
    if (item.adId) {
      entry.adIds.add(item.adId);
      allAds.add(item.adId);
    }
    if (item.scopeId) {
      entry.scopeIds.add(item.scopeId);
    }
    entry.rawEntries.push(item.raw);
    marketMap.set(item.market, entry);
  }

  const marketGroups: GroupedMarketScope[] = Array.from(marketMap.entries())
    .map(([market, data]) => ({
      market,
      adIds: Array.from(data.adIds).sort(),
      scopeIds: Array.from(data.scopeIds).sort(),
      count: data.rawEntries.length,
      rawEntries: data.rawEntries,
    }))
    .sort((a, b) => b.count - a.count || a.market.localeCompare(b.market));

  const uniqueMarkets = marketGroups.map((g) => g.market);
  const uniqueAds = Array.from(allAds).sort();

  let summaryText = "";
  if (isMultiScope) {
    const marketPreview =
      uniqueMarkets.length <= 3
        ? uniqueMarkets.join(", ")
        : `${uniqueMarkets.slice(0, 3).join(", ")} +${uniqueMarkets.length - 3} more`;
    const adPart =
      uniqueAds.length > 0
        ? ` across ${uniqueAds.length} ad variant${uniqueAds.length === 1 ? "" : "s"}`
        : "";
    summaryText = `${marketGroups.length} market${marketGroups.length === 1 ? "" : "s"} (${marketPreview})${adPart} — ${parsed.length} placement scope${parsed.length === 1 ? "" : "s"}`;
  } else {
    summaryText = parsed.map((p) => p.raw).join(" vs. ");
  }

  return {
    isMultiScope,
    totalEntries: parsed.length,
    uniqueMarkets,
    uniqueAds,
    marketGroups,
    summaryText,
  };
}

const INLINE_SCOPE_LIST_REGEX =
  /(?:ad_[a-zA-Z0-9_-]+__[^,.;()\n]+?\s*\(scope_[a-zA-Z0-9_-]+\)(?:,\s*)?){3,}/g;

const SINGLE_SCOPE_TOKEN_REGEX =
  /ad_[a-zA-Z0-9_-]+__[^,.;()\n]+?\s*\(scope_[a-zA-Z0-9_-]+\)/g;

/**
 * Replaces dense inline runs of 3+ raw "ad_XX__Market (scope_YY)" identifiers inside prose
 * (such as recommendation rationale or comparison findings) with a concise market/ad summary,
 * while returning the full grouped structure so users can inspect every original scope ID.
 */
export function summarizeIdentifierHeavyText(text: string): FormattedIdentifierText {
  const originalText = text ?? "";
  const matches = originalText.match(INLINE_SCOPE_LIST_REGEX);
  if (!matches || matches.length === 0) {
    return {
      hasCondensedIdentifiers: false,
      conciseText: originalText,
      originalText,
      grouped: null,
    };
  }

  const allTokens: string[] = [];
  const conciseText = originalText.replace(INLINE_SCOPE_LIST_REGEX, (segment) => {
    const tokens = segment.match(SINGLE_SCOPE_TOKEN_REGEX) ?? [];
    if (tokens.length < 3) return segment;
    allTokens.push(...tokens);
    const grouped = groupComparisonArms(tokens);
    return grouped.summaryText;
  });

  if (allTokens.length < 3) {
    return {
      hasCondensedIdentifiers: false,
      conciseText: originalText,
      originalText,
      grouped: null,
    };
  }

  return {
    hasCondensedIdentifiers: true,
    conciseText,
    originalText,
    grouped: groupComparisonArms(allTokens),
  };
}

/**
 * Pure pagination helper with safe clamping so UI components never render out-of-range pages
 * or mount hundreds of rows simultaneously into the DOM.
 */
export function paginateItems<T>(
  allItems: T[],
  requestedPage: number,
  pageSize: number,
): PaginationResult<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const currentPage = Math.min(Math.max(1, Math.floor(requestedPage)), totalPages);
  const startOffset = (currentPage - 1) * safePageSize;
  const items = allItems.slice(startOffset, startOffset + safePageSize);
  const startIndex = totalItems === 0 ? 0 : startOffset + 1;
  const endIndex = totalItems === 0 ? 0 : startOffset + items.length;

  return {
    items,
    totalItems,
    totalPages,
    currentPage,
    pageSize: safePageSize,
    startIndex,
    endIndex,
    hasPrev: currentPage > 1,
    hasNext: currentPage < totalPages,
  };
}

/**
 * Returns true if the keyboard event originated inside an interactive text input,
 * textarea, select, or contenteditable element where global shortcuts should not hijack typing.
 */
export function isEditableKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce !== null && ce !== "false") return true;
    const role = el.getAttribute("role");
    if (role === "textbox" || role === "searchbox" || role === "combobox") return true;
  }
  if (typeof el.closest === "function") {
    if (el.closest('[contenteditable="true"], [contenteditable=""]')) return true;
  }
  return false;
}
