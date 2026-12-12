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
