import test from "node:test";
import assert from "node:assert/strict";
import {
  describeConstraint,
  describeObjective,
  formatCategoryLabel,
  formatInteger,
  formatPct,
  formatStatusLabel,
  formatUsd,
  humanizeToken,
} from "../src/lib/utils";
import {
  getBrandMonogram,
  groupComparisonArms,
  isEditableKeyboardTarget,
  paginateItems,
  parseScopeArmIdentifier,
  summarizeIdentifierHeavyText,
} from "../src/lib/formatters";

test("formatUsd formats finite currency values cleanly and handles nullish inputs", () => {
  assert.equal(formatUsd(18610), "$18,610");
  assert.equal(formatUsd(6, 2), "$6.00");
  assert.equal(formatUsd(null), "—");
  assert.equal(formatUsd(undefined), "—");
  assert.equal(formatUsd(Number.NaN), "—");
});

test("formatPct and formatInteger guard against null/NaN", () => {
  assert.equal(formatPct(12.345), "12.35%");
  assert.equal(formatPct(4, 1), "4.0%");
  assert.equal(formatPct(null), "—");
  assert.equal(formatInteger(537.4), "537");
  assert.equal(formatInteger(undefined), "—");
});

test("describeObjective translates internal tokens into plain-English marketer goals", () => {
  assert.equal(describeObjective("cost_per_outcome").title, "Lower cost per verified result");
  assert.equal(describeObjective("net_value").title, "Maximize net campaign return");
  assert.equal(
    describeObjective("max_confirmed_outcomes").title,
    "Maximize verified outcomes",
  );
  assert.equal(describeObjective("custom_metric").title, "Custom Metric");
});

test("describeConstraint formats all operators clearly", () => {
  assert.equal(
    describeConstraint("seven_day_uninstall_rate", "<=", 10),
    "Keep seven day uninstall rate at or below 10%",
  );
  assert.equal(
    describeConstraint("retention_rate", ">=", 75),
    "Keep retention rate at or above 75%",
  );
  assert.equal(describeConstraint(null, null, null), "Standard quality limit");
});

test("formatCategoryLabel, formatStatusLabel, and humanizeToken avoid leaking raw enum tokens", () => {
  assert.equal(formatCategoryLabel("increase_budget"), "Fund placement");
  assert.equal(formatCategoryLabel("insufficient_evidence"), "Hold — awaiting evidence");
  assert.equal(formatStatusLabel("pending_review"), "Needs review");
  assert.equal(formatStatusLabel("implemented"), "Confirmed live");
  assert.equal(humanizeToken("outcome_recorded"), "Outcome Recorded");
});

test("currency & percentage edge cases never return NaN or Infinity strings", () => {
  assert.equal(formatUsd(Infinity), "—");
  assert.equal(formatUsd(-Infinity), "—");
  assert.equal(formatPct(Number.NaN), "—");
  assert.equal(formatInteger(Infinity), "—");
  assert.equal(formatUsd(123456.78, 0), "$123,457");
});

test("getBrandMonogram creates clean 2-character monograms for single and multi-word brands", () => {
  assert.equal(getBrandMonogram("Starbucks"), "ST");
  assert.equal(getBrandMonogram("Barnes & Noble"), "BN");
  assert.equal(getBrandMonogram("Red Bull"), "RB");
  assert.equal(getBrandMonogram("AT&T"), "AT");
  assert.equal(getBrandMonogram(""), "MM");
});

test("parseScopeArmIdentifier parses ad_XX__Market (scope_YY) strings cleanly", () => {
  const parsed = parseScopeArmIdentifier("ad_09__Twin Cities (scope_1125)");
  assert.equal(parsed.adId, "ad_09");
  assert.equal(parsed.market, "Twin Cities");
  assert.equal(parsed.scopeId, "scope_1125");

  const fallback = parseScopeArmIdentifier("plain arm description");
  assert.equal(fallback.adId, null);
  assert.equal(fallback.market, "plain arm description");
  assert.equal(fallback.scopeId, null);
});

test("groupComparisonArms aggregates multi-scope lists by market and ad while preserving raw IDs", () => {
  const arms = [
    "ad_09__Twin Cities (scope_1125)",
    "ad_09__Twin Cities (scope_1126)",
    "ad_10__Twin Cities (scope_1127)",
    "ad_09__Chicago (scope_1128)",
    "ad_10__Seattle (scope_1129)",
  ];
  const grouped = groupComparisonArms(arms);
  assert.equal(grouped.totalEntries, 5);
  assert.equal(grouped.isMultiScope, true);
  assert.equal(grouped.marketGroups.length, 3);
  assert.equal(grouped.marketGroups[0].market, "Twin Cities");
  assert.equal(grouped.marketGroups[0].count, 3);
  assert.deepEqual(grouped.marketGroups[0].adIds, ["ad_09", "ad_10"]);
  assert.equal(grouped.marketGroups[0].rawEntries.length, 3);
  assert.match(grouped.summaryText, /5 placement scopes/);
});

test("summarizeIdentifierHeavyText condenses long multi-scope rationale strings while preserving original text", () => {
  const raw =
    "Hold budget while evaluating ad_01__Boston (scope_10), ad_02__Boston (scope_11), ad_03__Seattle (scope_12), ad_04__Chicago (scope_13), ad_05__Denver (scope_14) before reallocation.";
  const result = summarizeIdentifierHeavyText(raw);
  assert.equal(result.hasCondensedIdentifiers, true);
  assert.equal(result.originalText, raw);
  assert.ok(result.grouped);
  assert.equal(result.grouped.totalEntries, 5);
  assert.ok(result.conciseText.length < raw.length);

  const shortText = "Fund Boston text up to its $55 ad cap and hold $15 unallocated.";
  const unchanged = summarizeIdentifierHeavyText(shortText);
  assert.equal(unchanged.hasCondensedIdentifiers, false);
  assert.equal(unchanged.conciseText, shortText);
});

test("paginateItems clamps out-of-range pages and computes exact 1-based ranges", () => {
  const items = Array.from({ length: 537 }, (_, i) => `case_${i + 1}`);
  const first = paginateItems(items, 1, 25);
  assert.equal(first.totalItems, 537);
  assert.equal(first.totalPages, 22);
  assert.equal(first.currentPage, 1);
  assert.equal(first.startIndex, 1);
  assert.equal(first.endIndex, 25);
  assert.equal(first.items.length, 25);
  assert.equal(first.hasPrev, false);
  assert.equal(first.hasNext, true);

  const last = paginateItems(items, 99, 25);
  assert.equal(last.currentPage, 22);
  assert.equal(last.startIndex, 526);
  assert.equal(last.endIndex, 537);
  assert.equal(last.items.length, 12);
  assert.equal(last.hasPrev, true);
  assert.equal(last.hasNext, false);

  const empty = paginateItems([], 1, 25);
  assert.equal(empty.totalItems, 0);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.startIndex, 0);
  assert.equal(empty.endIndex, 0);
});

test("isEditableKeyboardTarget protects inputs, textareas, selects, and contenteditable elements", () => {
  assert.equal(isEditableKeyboardTarget(null), false);
  assert.equal(isEditableKeyboardTarget({ tagName: "INPUT" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "textarea" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "SELECT" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(
    isEditableKeyboardTarget({ tagName: "DIV", getAttribute: () => "true" }),
    true,
  );
  assert.equal(isEditableKeyboardTarget({ tagName: "BUTTON" }), false);
  assert.equal(isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: false }), false);
});
