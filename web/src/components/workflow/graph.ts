import type { WorkflowEvent, WorkflowNodeId } from "@/lib/types";

export type NodeKind = "stage" | "agent" | "tool";

export interface FlowNodeDef {
  id: WorkflowNodeId;
  kind: NodeKind;
  title: string;
  blurb: string;
  index?: string;
  x: number;
  y: number;
  w: number;
}

const SPINE_W = 268;
const AGENT_W = 316;
const TOOL_W = 262;
const TOOL_X = 400;
const centre = (w: number) => (AGENT_W - w) / 2;

export const NODES: FlowNodeDef[] = [
  { id: "sensor_monitoring", kind: "stage", title: "Sensor monitoring", blurb: "Live telemetry, one reading per tick", x: centre(SPINE_W), y: 0, w: SPINE_W },
  { id: "anomaly_detection", kind: "stage", title: "Anomaly detection", blurb: "Statistical chart on model residuals. Not an agent.", x: centre(SPINE_W), y: 92, w: SPINE_W },
  { id: "investigation_agent", kind: "agent", index: "Agent 01", title: "Leak Investigation Agent", blurb: "Finds the most plausible fault and decides which evidence is worth its cost.", x: 0, y: 198, w: AGENT_W },
  { id: "hypothesis_simulator", kind: "tool", title: "Hydraulic hypothesis simulator", blurb: "EPANET runs of candidate faults, scored against readings", x: TOOL_X, y: 180, w: TOOL_W },
  { id: "evidence_selection", kind: "tool", title: "Evidence selection", blurb: "Expected information gain per unread point", x: TOOL_X, y: 264, w: TOOL_W },
  { id: "response_agent", kind: "agent", index: "Agent 02", title: "Response Planning Agent", blurb: "Recommends the safest, most efficient response.", x: 0, y: 386, w: AGENT_W },
  { id: "intervention_simulator", kind: "tool", title: "Intervention simulator", blurb: "Valve and pump actions run over the repair horizon", x: TOOL_X, y: 368, w: TOOL_W },
  { id: "optimizer", kind: "tool", title: "Water–energy optimiser", blurb: "Water, energy and disruption compared; Pareto set", x: TOOL_X, y: 452, w: TOOL_W },
  { id: "safety_validation", kind: "stage", title: "Safety validation", blurb: "Deterministic hard constraints. Agents cannot override it.", x: centre(SPINE_W), y: 574, w: SPINE_W },
  { id: "human_approval", kind: "stage", title: "Human approval", blurb: "Nothing runs until the operator approves", x: centre(SPINE_W), y: 666, w: SPINE_W },
  { id: "twin_execution", kind: "stage", title: "Digital twin execution", blurb: "The action is applied to the simulation only", x: centre(SPINE_W), y: 758, w: SPINE_W },
  { id: "verification", kind: "stage", title: "Verification and reporting", blurb: "Observed outcome checked against the prediction", x: centre(SPINE_W), y: 850, w: SPINE_W },
];

export const NODE_BY_ID = new Map(NODES.map((n) => [n.id, n]));

export interface FlowEdgeDef {
  id: string;
  source: WorkflowNodeId;
  target: WorkflowNodeId;
  sourceHandle: string;
  targetHandle: string;
  two?: boolean;
  loop?: boolean;
  label?: string;
}

const spine = (a: WorkflowNodeId, b: WorkflowNodeId): FlowEdgeDef => ({ id: `${a}>${b}`, source: a, target: b, sourceHandle: "b", targetHandle: "t" });
const tool = (a: WorkflowNodeId, b: WorkflowNodeId): FlowEdgeDef => ({ id: `${a}>${b}`, source: a, target: b, sourceHandle: "r", targetHandle: "l", two: true });

export const EDGES: FlowEdgeDef[] = [
  spine("sensor_monitoring", "anomaly_detection"),
  spine("anomaly_detection", "investigation_agent"),
  tool("investigation_agent", "hypothesis_simulator"),
  tool("investigation_agent", "evidence_selection"),
  spine("investigation_agent", "response_agent"),
  tool("response_agent", "intervention_simulator"),
  tool("response_agent", "optimizer"),
  spine("response_agent", "safety_validation"),
  { id: "safety_validation>response_agent", source: "safety_validation", target: "response_agent", sourceHandle: "l", targetHandle: "l", loop: true, label: "rejected, revise" },
  spine("safety_validation", "human_approval"),
  spine("human_approval", "twin_execution"),
  spine("twin_execution", "verification"),
];

export function edgeIdFor(pair: [WorkflowNodeId, WorkflowNodeId] | null): string | null {
  if (!pair) return null;
  const [a, b] = pair;
  const direct = EDGES.find((e) => e.source === a && e.target === b);
  if (direct) return direct.id;
  // tool results travel back along the same two-way edge
  const back = EDGES.find((e) => e.two && e.source === b && e.target === a);
  return back?.id ?? null;
}

export interface NodeState {
  visited: boolean;
  active: boolean;
  status: "idle" | "running" | "ok" | "failed" | "rejected";
  events: number;
  calls: number;
  rejected: number;
  totalMs: number;
  last: WorkflowEvent | null;
}

/** Tool use by one agent, across every node it called. */
export interface AgentWork {
  calls: number;
  ms: number;
}

export interface GraphState {
  nodes: Record<string, NodeState>;
  agents: Record<string, AgentWork>;
  activeEdge: string | null;
  doneEdges: Set<string>;
  current: WorkflowEvent | null;
}

const blank = (): NodeState => ({ visited: false, active: false, status: "idle", events: 0, calls: 0, rejected: 0, totalMs: 0, last: null });

/** Everything the diagram shows is folded from the recorded events, nothing else. */
export function deriveGraph(events: WorkflowEvent[]): GraphState {
  const nodes: Record<string, NodeState> = Object.fromEntries(NODES.map((n) => [n.id, blank()]));
  const agents: Record<string, AgentWork> = {};
  const doneEdges = new Set<string>();
  for (const ev of events) {
    if (ev.type === "tool_call" || ev.type === "tool_result") {
      const work = (agents[ev.actor] ??= { calls: 0, ms: 0 });
      if (ev.type === "tool_call") work.calls++;
      else if (ev.duration_ms) work.ms += ev.duration_ms;
    }
    const s = nodes[ev.node];
    if (!s) continue;
    s.visited = true;
    s.events++;
    s.last = ev;
    if (ev.type === "tool_call") {
      s.calls++;
      s.status = "running";
    } else if (ev.status === "rejected") {
      s.rejected++;
      s.status = "rejected";
    } else if (ev.status === "failed") s.status = "failed";
    else if (ev.status === "running") s.status = "running";
    else s.status = "ok";
    if (ev.duration_ms) s.totalMs += ev.duration_ms;
    const id = edgeIdFor(ev.edge);
    if (id) doneEdges.add(id);
  }
  const current = events[events.length - 1] ?? null;
  if (current && nodes[current.node]) nodes[current.node].active = true;
  // a tool node rests once its result is in; only the node of the latest event stays lit
  for (const [id, s] of Object.entries(nodes)) if (s.status === "running" && current?.node !== id) s.status = "ok";
  return { nodes, agents, activeEdge: edgeIdFor(current?.edge ?? null), doneEdges, current };
}

export const ACTOR_LABEL: Record<WorkflowEvent["actor"], string> = {
  system: "System",
  detector: "Detector",
  investigation_agent: "Investigation Agent",
  response_agent: "Response Agent",
  operator: "Operator",
};
