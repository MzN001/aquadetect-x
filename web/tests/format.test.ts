// Formatting helpers decide how numbers and outcomes are worded on every screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { num, pct, phaseLabel, prose, signed, simClock } from "../src/lib/format.ts";

test("missing values print as a dash, never as NaN or undefined", () => {
  for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(num(v as never, 2), "—");
    assert.equal(pct(v as never), "—");
  }
});

test("percentages and signed numbers keep the precision they are asked for", () => {
  assert.equal(pct(0.9429, 1), "94.3%");
  assert.equal(pct(1), "100%");
  assert.equal(signed(-1.118, 2), "−1.12");
  assert.equal(signed(0.5, 1), "+0.5");
});

test("the simulated clock reads as weekday and time", () => {
  assert.equal(simClock(540), "Mon 09:00");
  assert.equal(simClock(24 * 60 + 5), "Tue 00:05");
  assert.equal(simClock(null), "—");
});

test("a partial verification is named for what is left to do, not as a failure", () => {
  assert.equal(phaseLabel("not_resolved", { status: "partial" }), "Needs repair");
  assert.equal(phaseLabel("not_resolved", { status: "partial" }, true), "Reduced, needs repair");
  assert.equal(phaseLabel("not_resolved", { status: "not_resolved" }), "Not resolved");
  assert.equal(phaseLabel("resolved", { status: "verified" }), "Resolved");
  assert.equal(phaseLabel("awaiting_approval", null), "Awaiting approval");
  assert.equal(phaseLabel(undefined), "Idle");
  assert.equal(phaseLabel("something_new"), "Idle");
});

test("backend sentences get true minus signs without touching hyphens in words or IDs", () => {
  assert.equal(prose("went from +0.253 to -0.050 L/s (predicted -0.1)"), "went from +0.253 to −0.050 L/s (predicted −0.1)");
  assert.equal(prose("P-02-CA back-feed, 2-way valve, L02-A"), "P-02-CA back-feed, 2-way valve, L02-A");
  assert.equal(prose(null), "");
});
