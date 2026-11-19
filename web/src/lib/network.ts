import type { NetNode, Network, Pipe, Sensor, TwinState, Valve, Vec3 } from "./types";

/** Lookup tables over the static network definition. Built once per network. */
export interface NetIndex {
  net: Network;
  pipe: Map<string, Pipe>;
  node: Map<string, NetNode>;
  valve: Map<string, Valve>;
  sensor: Map<string, Sensor>;
  pipeIdx: Map<string, number>;
  nodeIdx: Map<string, number>;
  /** pipes touching each node */
  adj: Map<string, Pipe[]>;
  valvesOnPipe: Map<string, Valve[]>;
  sensorsOn: Map<string, Sensor[]>;
}

const indexCache = new WeakMap<Network, NetIndex>();

export function indexNetwork(net: Network): NetIndex {
  const hit = indexCache.get(net);
  if (hit) return hit;
  const idx: NetIndex = {
    net,
    pipe: new Map(net.pipes.map((p) => [p.id, p])),
    node: new Map(net.nodes.map((n) => [n.id, n])),
    valve: new Map(net.valves.map((v) => [v.id, v])),
    sensor: new Map(net.sensors.map((s) => [s.id, s])),
    pipeIdx: new Map(net.pipes.map((p, i) => [p.id, i])),
    nodeIdx: new Map(net.nodes.map((n, i) => [n.id, i])),
    adj: new Map(),
    valvesOnPipe: new Map(),
    sensorsOn: new Map(),
  };
  for (const p of net.pipes) {
    for (const end of [p.from, p.to]) {
      if (!idx.adj.has(end)) idx.adj.set(end, []);
      idx.adj.get(end)!.push(p);
    }
  }
  for (const v of net.valves) {
    if (!idx.valvesOnPipe.has(v.pipe)) idx.valvesOnPipe.set(v.pipe, []);
    idx.valvesOnPipe.get(v.pipe)!.push(v);
  }
  for (const s of net.sensors) {
    if (!idx.sensorsOn.has(s.target.id)) idx.sensorsOn.set(s.target.id, []);
    idx.sensorsOn.get(s.target.id)!.push(s);
  }
  indexCache.set(net, idx);
  return idx;
}

export function pipeFlow(idx: NetIndex, twin: TwinState | null, id: string) {
  const i = idx.pipeIdx.get(id);
  if (!twin || i === undefined) return null;
  const p = idx.pipe.get(id)!;
  const a = idx.nodeIdx.get(p.from);
  const b = idx.nodeIdx.get(p.to);
  const pa = a !== undefined ? twin.node_p[a] : NaN;
  const pb = b !== undefined ? twin.node_p[b] : NaN;
  return {
    q: twin.pipe_q[i],
    v: twin.pipe_v[i],
    p_from: pa,
    p_to: pb,
    p_mean: (pa + pb) / 2,
    closed: twin.closed_pipes.includes(id),
  };
}

/**
 * The route water takes from the pump to an element, following the direction
 * of the simulated flow upstream at every junction (largest inflow first).
 * Returns pipe ids ordered from the source to the target.
 */
export function traceSupply(idx: NetIndex, twin: TwinState | null, targetNode: string): string[] {
  if (!twin) return [];
  const route: string[] = [];
  const seen = new Set<string>();
  let node = targetNode;
  for (let guard = 0; guard < 80; guard++) {
    seen.add(node);
    let best: { pipe: Pipe; q: number; next: string } | null = null;
    for (const p of idx.adj.get(node) ?? []) {
      const q = twin.pipe_q[idx.pipeIdx.get(p.id)!] ?? 0;
      // flow arrives at `node` when it runs from→to into it, or to→from out of it reversed
      const inflow = p.to === node ? q : -q;
      const next = p.to === node ? p.from : p.to;
      if (inflow > 1e-6 && !seen.has(next) && (!best || inflow > best.q)) best = { pipe: p, q: inflow, next };
    }
    if (!best) break;
    route.unshift(best.pipe.id);
    node = best.next;
    if (idx.node.get(node)?.kind === "reservoir" || node === "J-POUT") break;
  }
  return route;
}

/**
 * The pipes that carry water from the pump outlet to a pipe, by the shortest route through normally
 * open pipes, ending with the pipe itself. Uses the static layout, so the route stays the same after a
 * valve closes and the flow along it stops.
 */
export function supplyPath(idx: NetIndex, pipeId: string, from = "J-POUT"): string[] {
  const target = idx.pipe.get(pipeId);
  if (!target) return [];
  const shut = new Set(idx.net.valves.filter((v) => v.normal === "closed").map((v) => v.pipe));
  const prev = new Map<string, { node: string; pipe: string } | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const node = queue.shift()!;
    if (node === target.from || node === target.to) {
      const out = [pipeId];
      for (let at = prev.get(node); at; at = prev.get(at.node)) out.unshift(at.pipe);
      return out;
    }
    for (const p of idx.adj.get(node) ?? []) {
      if (p.id === pipeId || shut.has(p.id)) continue;
      const next = p.from === node ? p.to : p.from;
      if (prev.has(next)) continue;
      prev.set(next, { node, pipe: p.id });
      queue.push(next);
    }
  }
  return [pipeId];
}

/** A node id to trace to for any selectable element. */
export function anchorNode(idx: NetIndex, type: string, id: string): string | null {
  if (type === "node") return id;
  if (type === "pipe") return idx.pipe.get(id)?.to ?? null;
  if (type === "valve") return idx.pipe.get(idx.valve.get(id)?.pipe ?? "")?.to ?? null;
  if (type === "sensor") {
    const s = idx.sensor.get(id);
    if (!s) return null;
    return s.target.type === "node" ? s.target.id : (idx.pipe.get(s.target.id)?.to ?? null);
  }
  if (type === "pump") return "J-POUT";
  return null;
}

export function elementPos(idx: NetIndex, type: string, id: string): Vec3 | null {
  if (type === "pipe") return idx.pipe.get(id)?.mid ?? null;
  if (type === "node") return idx.node.get(id)?.pos ?? null;
  if (type === "valve") return idx.valve.get(id)?.pos ?? null;
  if (type === "sensor") return idx.sensor.get(id)?.pos ?? null;
  if (type === "pump") return idx.net.pumps[0]?.pos ?? null;
  return null;
}

export function elementLabel(idx: NetIndex, type: string, id: string): string {
  if (type === "pipe") return idx.pipe.get(id)?.label ?? id;
  if (type === "node") return idx.node.get(id)?.label ?? id;
  if (type === "valve") return idx.valve.get(id)?.label ?? id;
  if (type === "sensor") return idx.sensor.get(id)?.label ?? id;
  if (type === "pump") return idx.net.pumps[0]?.label ?? id;
  return id;
}

/** Find what kind of element an id refers to (hypotheses name pipes or demand nodes). */
export function kindOf(idx: NetIndex, id: string): "pipe" | "node" | "valve" | "sensor" | "pump" | null {
  if (idx.pipe.has(id)) return "pipe";
  if (idx.node.has(id)) return "node";
  if (idx.valve.has(id)) return "valve";
  if (idx.sensor.has(id)) return "sensor";
  if (idx.net.pumps.some((p) => p.id === id)) return "pump";
  return null;
}
