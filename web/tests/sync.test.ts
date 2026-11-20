// A reconnecting page must not let an older or foreign snapshot wipe the plan it is showing.
// These tests pin the rules that decide what a snapshot may fill in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fillFromSnapshot, mergeEvents, missingEvents, nothingSeen, outOfStep } from "../src/lib/sync.ts";

const sim = (phase: string) => ({ phase }) as never;
const incident = (session_id: string, phase = "awaiting_approval") => ({ id: "INC-1", session_id, phase }) as never;
const twin = (t: number) => ({ sim_time_min: t }) as never;
const ev = (id: string, seq: number, session_id = "s1") => ({ id, seq, session_id }) as never;

test("a snapshot from a copy that knows nothing of the run cannot wipe a plan the stream delivered", () => {
  // the hang seen on the live site: the plan waits for approval, the stream reconnects, and a
  // second backend copy answers the state request with "idle, no incident"
  const page = { sim: sim("awaiting_approval"), twin: twin(635), incident: incident("s1") };
  const foreign = { sim: sim("idle"), twin: twin(540), incident: null };
  const out = fillFromSnapshot(page, foreign, { sim: true, twin: true, incident: true });
  assert.deepEqual(out, page);
});

test("a snapshot fills whatever the stream has not delivered yet", () => {
  const page = { sim: null, twin: null, incident: null };
  const snap = { sim: sim("awaiting_approval"), twin: twin(635), incident: incident("s1") };
  assert.deepEqual(fillFromSnapshot(page, snap, nothingSeen()), snap);
  // the stream spoke about the clock and the twin only: the incident still comes from the snapshot
  const partly = fillFromSnapshot({ sim: sim("verifying"), twin: twin(640), incident: null }, snap, { sim: true, twin: true, incident: false });
  assert.equal((partly.sim as { phase: string }).phase, "verifying");
  assert.equal((partly.twin as { sim_time_min: number }).sim_time_min, 640);
  assert.equal(partly.incident, snap.incident);
});

test("the stream's own 'no incident' stands: a reset while the page was away clears the old one", () => {
  const out = fillFromSnapshot({ sim: sim("idle"), twin: twin(540), incident: null }, { sim: sim("resolved"), twin: twin(700), incident: incident("old") }, { sim: true, twin: true, incident: true });
  assert.equal(out.incident, null);
});

test("fetched and streamed events merge into one ordered record of the same run", () => {
  const fetched = [ev("a", 1), ev("b", 2), ev("c", 3)];
  const live = [ev("c", 3), ev("d", 4), ev("x", 1, "other-run")];
  assert.deepEqual(mergeEvents(fetched, live, "s1").map((e) => e.id), ["a", "b", "c", "d"]);
  // out of order on the wire, in order on the page
  assert.deepEqual(mergeEvents([ev("c", 3), ev("a", 1)], [ev("b", 2)], "s1").map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(mergeEvents([], [], "s1"), []);
});

test("the page knows when it has fallen out of step with the backend", () => {
  assert.equal(outOfStep(sim("awaiting_approval"), null), true);
  assert.equal(outOfStep(sim("resolved"), null), true);
  assert.equal(outOfStep(sim("awaiting_approval"), incident("s1")), false);
  assert.equal(outOfStep(sim("monitoring"), null), false);
  assert.equal(outOfStep(sim("idle"), null), false);
  assert.equal(outOfStep(null, null), false);
});

test("a run whose events are not on the page is noticed, so Replay can be offered after a reload", () => {
  assert.equal(missingEvents(incident("s1"), []), true);
  assert.equal(missingEvents(incident("s2"), [ev("a", 1, "s1")]), true);
  assert.equal(missingEvents(incident("s1"), [ev("a", 1, "s1")]), false);
  assert.equal(missingEvents(null, []), false);
});
