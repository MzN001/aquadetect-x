// The 3D twin and the hydraulic model share one network definition. These tests check the
// copy the browser loads and the supply-route tracing that reads simulated flow directions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { anchorNode, indexNetwork, kindOf, traceSupply } from "../src/lib/network.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const net = read("../public/data/network.json");
const shared = read("../../shared/network.json");
const idx = indexNetwork(net);

test("the browser copy is the shared network definition", () => {
  assert.deepEqual(net, shared);
});

test("ids are unique and every reference resolves", () => {
  const ids = [...net.nodes, ...net.pipes, ...net.valves, ...net.sensors, ...net.pumps].map((e: { id: string }) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of net.pipes) assert.ok(idx.node.has(p.from) && idx.node.has(p.to), p.id);
  for (const v of net.valves) assert.ok(idx.pipe.has(v.pipe), v.id);
  for (const s of net.sensors) assert.ok(s.target.type === "pipe" ? idx.pipe.has(s.target.id) : idx.node.has(s.target.id), s.id);
});

test("every pipe has drawable geometry that matches its stated length", () => {
  for (const p of net.pipes) {
    assert.ok(p.path.length >= 2, p.id);
    let len = 0;
    for (let i = 0; i < p.path.length - 1; i++) len += Math.hypot(...p.path[i].map((v: number, j: number) => p.path[i + 1][j] - v));
    assert.ok(Math.abs(len - p.length) < 0.01, `${p.id}: ${len} vs ${p.length}`);
  }
});

test("supply tracing follows the flow from the pump to a fixture group", () => {
  const route = ["P-HDR", "P-HA", "P-RA-00", "P-RA-01", "P-01-CA", "P-01-D1"];
  const q = net.pipes.map((p: { id: string }) => (route.includes(p.id) ? 0.2 : 0));
  const twin = { pipe_q: q, pipe_v: q, node_p: net.nodes.map(() => 30), closed_pipes: [] };
  assert.deepEqual(traceSupply(idx, twin as never, "D-01-1"), route);
  assert.deepEqual(traceSupply(idx, null, "D-01-1"), []);
});

test("tracing copes with reversed flow and stops where there is none", () => {
  const q = net.pipes.map((p: { id: string }) => (p.id === "P-XT-B" ? 0.1 : p.id === "P-RB-RF" ? -0.1 : 0));
  const twin = { pipe_q: q, pipe_v: q, node_p: net.nodes.map(() => 30), closed_pipes: [] };
  // roof services fed from riser B's head; riser B's top segment is running downwards here, so the trace ends
  assert.deepEqual(traceSupply(idx, twin as never, "D-RF"), ["P-XT-B"]);
});

test("selection helpers resolve every element kind", () => {
  assert.equal(kindOf(idx, "P-07-D3"), "pipe");
  assert.equal(kindOf(idx, "D-07-3"), "node");
  assert.equal(kindOf(idx, "V-07-CA"), "valve");
  assert.equal(kindOf(idx, "FT-MAIN"), "sensor");
  assert.equal(kindOf(idx, "PU-1"), "pump");
  assert.equal(kindOf(idx, "nope"), null);
  assert.equal(anchorNode(idx, "valve", "V-07-CA"), "N-07-A");
});
