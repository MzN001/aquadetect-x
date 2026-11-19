// The Agent Workflow page shows only what the recorded events say. These tests pin that folding,
// on synthetic events and on the real run the site ships as its example.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { beat, callRows, foldStory, linkOf, PARENT, route } from "../src/components/workflow/story.ts";

let seq = 0;
const ev = (over: Record<string, unknown>) =>
  ({
    id: `e${++seq}`,
    session_id: "s1",
    seq,
    ts: "2026-01-01T00:00:00.000Z",
    t_ms: seq * 100,
    sim_time_min: 600,
    node: "investigation_agent",
    actor: "investigation_agent",
    type: "status",
    tool: null,
    title: "",
    detail: null,
    data: null,
    duration_ms: null,
    status: "ok",
    edge: null,
    ...over,
  }) as never;

const example = JSON.parse(readFileSync(new URL("../public/data/example-incident.json", import.meta.url), "utf8")).events;

test("every role but the orchestrator hangs off one parent, and routes follow the tree", () => {
  const roots = Object.entries(PARENT).filter(([, p]) => p === null);
  assert.deepEqual(roots.map(([r]) => r), ["orchestrator"]);
  // siblings talk through the orchestrator
  assert.deepEqual(route("investigation", "response"), [
    { from: "investigation", to: "orchestrator" },
    { from: "orchestrator", to: "response" },
  ]);
  // a tool and its agent talk directly
  assert.deepEqual(route("simulator", "investigation"), [{ from: "simulator", to: "investigation" }]);
  // each hop names the link it lights by its lower end
  assert.deepEqual(route("safety", "you").map(linkOf), ["safety", "response", "you"]);
});

test("an empty run shows the detector watching and every agent not reached", () => {
  const s = foldStory([]);
  assert.equal(s.stage, "idle");
  assert.equal(s.from, "detector");
  assert.equal(s.to, null);
  assert.deepEqual(s.hops, []);
  for (const r of ["investigation", "simulator", "response", "safety", "you"] as const) assert.equal(s.roles[r].state, "idle", r);
  assert.equal(s.suspects.tested, 0);
});

test("the alarm travels from the detector to the orchestrator", () => {
  const s = foldStory([ev({ node: "anomaly_detection", actor: "detector", type: "observation", title: "Anomaly detected: score 58.4 above threshold 24.4", sim_time_min: 585 })]);
  assert.equal(s.stage, "alarm");
  assert.deepEqual([s.from, s.to, s.tag], ["detector", "orchestrator", "alarm"]);
  assert.equal(s.roles.detector.text, "Raised the alarm at 09:45");
});

test("each ranking narrows the suspects to about two to the power of the entropy", () => {
  const base = [
    ev({ node: "hypothesis_simulator", type: "tool_result", title: "Topology returned: 224 candidate pipes, 98 fixture groups" }),
    ev({ node: "hypothesis_simulator", type: "tool_result", title: "Hydraulic simulator ran 704 solves; 88 hypotheses simulated so far" }),
  ];
  assert.deepEqual(foldStory(base).suspects, { total: 224, tested: 88, possible: 88, found: 0 });
  const ranked = [...base, ev({ node: "hypothesis_simulator", type: "tool_result", title: "Ranking: Leak on L02 cross-connection 0.26; entropy 3.56 bits" })];
  assert.equal(foldStory(ranked).suspects.possible, 12);
  const read = [...ranked, ev({ node: "evidence_selection", type: "tool_result", title: "L02 feed meter A read 0.316 L/s (no-fault 0.039); entropy 3.56 to 2.37 bits" })];
  assert.equal(foldStory(read).suspects.possible, 5);
});

test("a rejected plan stops the run with nothing changed", () => {
  const s = foldStory([
    ev({ node: "human_approval", actor: "system", title: "Waiting for operator approval" }),
    ev({ node: "human_approval", actor: "operator", type: "decision", status: "rejected", title: "Operator rejected the plan" }),
  ]);
  assert.equal(s.stage, "done");
  assert.equal(s.twin.approved, false);
  assert.equal(s.roles.you.text, "Rejected the plan");
  assert.deepEqual([s.from, s.to, s.tag], ["you", "orchestrator", "rejected"]);
});

test("the shipped example reads end to end: leak found, one option blocked, plan approved and verified", () => {
  assert.ok(example.length > 40);
  const half = foldStory(example.slice(0, example.findIndex((e: { title: string }) => e.title === "Waiting for operator approval") + 1));
  assert.equal(half.stage, "approval");
  assert.equal(half.roles.you.state, "ask");
  assert.deepEqual([half.from, half.to], ["orchestrator", "you"]);

  const s = foldStory(example);
  assert.equal(s.stage, "done");
  assert.deepEqual(s.suspects, { total: 224, tested: s.suspects.tested, possible: 1, found: 1 });
  assert.ok(s.suspects.tested > 1);
  assert.equal(s.roles.investigation.text, "Found the leak");
  const chosen = s.options.filter((o) => o.state === "chosen");
  assert.equal(chosen.length, 1);
  assert.ok(s.options.some((o) => o.state === "blocked") && s.blocked);
  assert.equal(s.twin.approved, true);
  assert.equal(s.twin.verified, true);
  assert.ok(s.twin.actions.length > 0);
});

test("the call log lists every agent tool call with what came back, in order", () => {
  const rows = callRows(example);
  const calls = example.filter((e: { type: string; actor: string }) => e.type === "tool_call" && e.actor.endsWith("_agent"));
  assert.equal(rows.length, calls.length);
  assert.ok(rows.every((r) => r.returned !== null), "every recorded call has its result");
  assert.ok(rows.every((r, i) => i === 0 || r.t >= rows[i - 1].t), "rows are in time order");
  assert.ok(rows.some((r) => r.tool === "validate_safety" && r.status === "rejected"), "the safety rejection shows");
  assert.equal(rows[0].agent, "investigation");
  assert.equal(rows.at(-1)!.agent, "response");
  // a call whose result has not arrived yet is still running
  const open = callRows([ev({ type: "tool_call", tool: "rank_leak_candidates", title: "Investigation Agent asked for the hypothesis ranking" })]);
  assert.deepEqual([open[0].asked, open[0].returned, open[0].ms], ["Asked for the hypothesis ranking", null, null]);
});

test("the loop holds the moments that matter and moves briskly through the rest", () => {
  const wait = ev({ node: "human_approval", actor: "system", title: "Waiting for operator approval" });
  const call = ev({ node: "evidence_selection", type: "tool_call", title: "x" });
  assert.ok(beat(wait, call) >= 2000);
  const next = { ...call, t_ms: call.t_ms + 600 } as never;
  assert.ok(beat(call, next) < 600);
  assert.ok(beat(call, undefined) >= 4000, "the last event is held before the loop restarts");
});
