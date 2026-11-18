// The workflow diagram must show only what the recorded events say. These tests pin that folding.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveGraph, edgeIdFor, EDGES, NODES } from "../src/components/workflow/graph.ts";

let seq = 0;
const ev = (over: Record<string, unknown>) => ({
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
});

test("every edge joins two defined nodes and node ids are unique", () => {
  const ids = NODES.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const e of EDGES) {
    assert.ok(ids.includes(e.source), `${e.id} source`);
    assert.ok(ids.includes(e.target), `${e.id} target`);
  }
  assert.equal(NODES.filter((n) => n.kind === "agent").length, 2, "exactly two agents");
});

test("an empty session leaves every node idle", () => {
  const g = deriveGraph([]);
  assert.equal(g.activeEdge, null);
  assert.equal(g.current, null);
  assert.ok(Object.values(g.nodes).every((n) => !n.visited && n.status === "idle"));
});

test("a tool call lights its node and edge; the result travels back on the same edge", () => {
  const call = ev({ node: "hypothesis_simulator", type: "tool_call", tool: "simulate_leak_candidate", status: "running", edge: ["investigation_agent", "hypothesis_simulator"] });
  let g = deriveGraph([call] as never);
  assert.equal(g.nodes.hypothesis_simulator.status, "running");
  assert.equal(g.nodes.hypothesis_simulator.calls, 1);
  assert.equal(g.activeEdge, "investigation_agent>hypothesis_simulator");

  const result = ev({ node: "hypothesis_simulator", type: "tool_result", tool: "simulate_leak_candidate", duration_ms: 42.5, edge: ["hypothesis_simulator", "investigation_agent"] });
  g = deriveGraph([call, result] as never);
  assert.equal(g.nodes.hypothesis_simulator.status, "ok");
  assert.equal(g.nodes.hypothesis_simulator.totalMs, 42.5);
  assert.equal(g.activeEdge, "investigation_agent>hypothesis_simulator");
  assert.ok(g.doneEdges.has("investigation_agent>hypothesis_simulator"));
});

test("a safety rejection is counted and shown as rejected", () => {
  const g = deriveGraph([ev({ node: "safety_validation", actor: "response_agent", type: "tool_result", tool: "validate_safety", status: "rejected", edge: ["safety_validation", "response_agent"] })] as never);
  assert.equal(g.nodes.safety_validation.status, "rejected");
  assert.equal(g.nodes.safety_validation.rejected, 1);
  assert.equal(g.activeEdge, "safety_validation>response_agent");
});

test("only the node of the latest event stays active", () => {
  const g = deriveGraph([
    ev({ node: "hypothesis_simulator", type: "tool_call", status: "running" }),
    ev({ node: "evidence_selection", type: "tool_call", status: "running" }),
  ] as never);
  assert.equal(g.nodes.hypothesis_simulator.active, false);
  assert.equal(g.nodes.hypothesis_simulator.status, "ok");
  assert.equal(g.nodes.evidence_selection.active, true);
});

test("an agent's tool use is tallied across every node it called", () => {
  const g = deriveGraph([
    ev({ node: "hypothesis_simulator", type: "tool_call", status: "running" }),
    ev({ node: "hypothesis_simulator", type: "tool_result", duration_ms: 40 }),
    ev({ node: "evidence_selection", type: "tool_call", status: "running" }),
    ev({ node: "evidence_selection", type: "tool_result", duration_ms: 2.5 }),
    ev({ node: "optimizer", actor: "response_agent", type: "tool_call", status: "running" }),
    ev({ node: "investigation_agent", type: "decision" }),
  ] as never);
  assert.deepEqual(g.agents.investigation_agent, { calls: 2, ms: 42.5 });
  assert.deepEqual(g.agents.response_agent, { calls: 1, ms: 0 });
  assert.equal(g.agents.operator, undefined);
});

test("unknown node pairs map to no edge", () => {
  assert.equal(edgeIdFor(["sensor_monitoring", "verification"]), null);
  assert.equal(edgeIdFor(null), null);
});
