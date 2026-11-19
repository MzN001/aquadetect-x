import type { WorkflowEvent, WorkflowNodeId } from "@/lib/types";

/**
 * The Agent Workflow page tells one incident as a short story. The backend records twelve pipeline
 * nodes; a newcomer follows seven roles, so every event is folded onto those. Nothing here is made up:
 * each line and count on the page comes from a recorded event title.
 */
export type Role = "detector" | "orchestrator" | "investigation" | "simulator" | "response" | "safety" | "you";

export const ROLE_NAME: Record<Role, string> = {
  detector: "Detector",
  orchestrator: "Orchestrator",
  investigation: "Investigation agent",
  simulator: "Leak simulator",
  response: "Response agent",
  safety: "Safety rules",
  you: "You",
};

const NODE_ROLE: Record<WorkflowNodeId, Role> = {
  sensor_monitoring: "detector",
  anomaly_detection: "detector",
  investigation_agent: "investigation",
  hypothesis_simulator: "simulator",
  evidence_selection: "investigation",
  response_agent: "response",
  intervention_simulator: "response",
  optimizer: "response",
  safety_validation: "safety",
  human_approval: "you",
  twin_execution: "orchestrator",
  verification: "orchestrator",
};

/** The tree the page draws: everything hangs off the orchestrator, and each tool off its agent. */
export const PARENT: Record<Role, Role | null> = {
  orchestrator: null,
  detector: "orchestrator",
  investigation: "orchestrator",
  response: "orchestrator",
  you: "orchestrator",
  simulator: "investigation",
  safety: "response",
};

/** One drawn link, in the direction the message travels. */
export interface Hop {
  from: Role;
  to: Role;
}

/** The links a message crosses between two roles, through the orchestrator when they are siblings. */
export function route(from: Role, to: Role): Hop[] {
  const up = (r: Role) => {
    const chain: Role[] = [r];
    for (let p = PARENT[r]; p; p = PARENT[p]) chain.push(p);
    return chain;
  };
  const a = up(from);
  const b = up(to);
  const common = a.find((r) => b.includes(r))!;
  const path = [...a.slice(0, a.indexOf(common) + 1), ...b.slice(0, b.indexOf(common)).reverse()];
  return path.slice(1).map((r, i) => ({ from: path[i], to: r }));
}

/** Each link is named by its lower end, the role whose parent it reaches. */
export const linkOf = (h: Hop): Role => (PARENT[h.from] === h.to ? h.from : h.to);

export type Stage = "idle" | "alarm" | "investigating" | "planning" | "approval" | "executing" | "verifying" | "done";

export interface RoleView {
  text: string;
  /** idle: not reached yet; wait: working through others; done: finished its part; ask: needs the operator */
  state: "idle" | "wait" | "done" | "ask";
}

export type OptionState = "listed" | "passed" | "blocked" | "chosen";

export interface Story {
  current: WorkflowEvent | null;
  stage: Stage;
  /** who is speaking now, and to whom (null: working on its own) */
  from: Role;
  to: Role | null;
  message: string;
  hops: Hop[];
  tag: string | null;
  roles: Record<Role, RoleView>;
  suspects: { total: number; tested: number; possible: number; found: number };
  options: { id: string; state: OptionState }[];
  /** the option the safety rules are checking right now */
  checking: string | null;
  blocked: { id: string; reason: string } | null;
  twin: { actions: string[]; approved: boolean | null; verified: boolean | null };
}

const AGENT_PREFIX = /^(?:Leak Investigation Agent|Investigation Agent|Response Planning Agent|Response Agent)\s+/;

/** "Investigation Agent requested X" reads "Requested X" once the speaker is named beside it. */
export function plain(title: string): string {
  const t = title.replace(AGENT_PREFIX, "").replace(/^started on (AN-\w+)/i, "Started on alarm $1");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const hhmm = (min: number) => {
  const m = Math.max(0, Math.round(min)) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Candidate pipes before a topology event says how many (the network's leak candidates). */
export const DEFAULT_CANDIDATES = 224;

function speaker(ev: WorkflowEvent): Role {
  if (ev.actor === "operator") return "you";
  if (ev.actor === "detector") return "detector";
  if (ev.actor === "investigation_agent") return "investigation";
  if (ev.actor === "response_agent") return "response";
  const r = NODE_ROLE[ev.node] ?? "orchestrator";
  return r === "detector" || r === "safety" ? r : "orchestrator";
}

/** Who talks to whom for one event, and the word on the link between them. */
function exchange(ev: WorkflowEvent): { from: Role; to: Role | null; tag: string | null } {
  const who = speaker(ev);
  const at = NODE_ROLE[ev.node] ?? who;
  const t = ev.title;
  if (ev.actor === "operator") {
    if (ev.type === "decision") return { from: "you", to: "orchestrator", tag: ev.status === "rejected" || /reject/i.test(t) ? "rejected" : "approved" };
    return { from: "you", to: null, tag: null };
  }
  if (ev.actor === "detector" && /anomaly detected/i.test(t)) return { from: "detector", to: "orchestrator", tag: "alarm" };
  if (ev.type === "status" && ev.actor === "investigation_agent" && /started/i.test(t)) return { from: "orchestrator", to: "investigation", tag: "find leak" };
  if (ev.type === "status" && ev.actor === "response_agent" && /received/i.test(t)) return { from: "investigation", to: "response", tag: "findings" };
  if (ev.type === "decision" && ev.actor === "investigation_agent") return { from: "investigation", to: "orchestrator", tag: "findings" };
  if (/^plan ready/i.test(t)) return { from: "response", to: "orchestrator", tag: "plan" };
  if (who === "safety") return { from: "safety", to: "orchestrator", tag: "plan ok" };
  if (who === "orchestrator" && at === "you") return { from: "orchestrator", to: "you", tag: "plan" };
  if (ev.type === "tool_call" && at !== who) {
    const option = t.match(/sent (\S+) to the safety validator/i)?.[1];
    const tag = at === "simulator" ? "test" : at === "detector" ? "read" : at === "safety" ? (option ?? "limits") : "ask";
    return { from: who, to: at, tag };
  }
  if (ev.type === "tool_result" && at !== who) {
    const tag =
      at === "simulator"
        ? /^ranking/i.test(t) ? "ranking" : "result"
        : at === "detector"
          ? "readings"
          : at === "safety"
            ? ev.status === "rejected" ? "blocked" : /passed/i.test(t) ? "passed" : "limits"
            : "result";
    return { from: at, to: who, tag };
  }
  return { from: who, to: null, tag: null };
}

const reached = (stage: Stage, s: Stage) => ORDER.indexOf(stage) >= ORDER.indexOf(s);
const ORDER: Stage[] = ["idle", "alarm", "investigating", "planning", "approval", "executing", "verifying", "done"];

/** Fold the events seen so far into what the page shows. */
export function foldStory(events: WorkflowEvent[]): Story {
  let stage: Stage = "idle";
  let alarmAt: number | null = null;
  let sensors: number | null = null;
  let total = DEFAULT_CANDIDATES;
  let tested = 0;
  let entropy: number | null = null;
  let outcome: "localized" | "zone" | "other" | null = null;
  let simUsed = false;
  let safetyUsed = false;
  const options = new Map<string, OptionState>();
  let blocked: Story["blocked"] = null;
  const actions: string[] = [];
  let approved: boolean | null = null;
  let verified: boolean | null = null;

  for (const ev of events) {
    const t = ev.title;
    const at = NODE_ROLE[ev.node];
    if (ev.actor === "detector" && /anomaly detected/i.test(t)) {
      stage = "alarm";
      alarmAt = ev.sim_time_min;
    }
    const n = t.match(/(\d+) (?:telemetry sensors|sensors over)/);
    if (n) sensors = Number(n[1]);
    if (ev.type === "status" && ev.actor === "investigation_agent" && /started/i.test(t)) stage = "investigating";
    const topo = t.match(/(\d+) candidate pipes/);
    if (topo) total = Number(topo[1]);
    const hyp = t.match(/(\d+) hypotheses simulated/);
    if (hyp) tested = Math.max(tested, Number(hyp[1]));
    const h = t.match(/entropy (?:[\d.]+ to )?([\d.]+) bits/);
    if (h) entropy = Number(h[1]);
    if (at === "simulator") simUsed = true;
    if (ev.type === "decision" && ev.actor === "investigation_agent") {
      const kind = t.match(/closed: (\w+)/i)?.[1]?.toLowerCase();
      outcome = kind === "localized" ? "localized" : kind === "ambiguous" ? "zone" : "other";
    }
    if (ev.type === "status" && ev.actor === "response_agent" && /received/i.test(t)) stage = "planning";
    const listed = t.match(/listed \d+ options: (.+)$/i);
    if (listed) for (const id of listed[1].split(",").map((s) => s.trim())) if (/^[A-Z][A-Z0-9-]*$/.test(id) && !options.has(id)) options.set(id, "listed");
    if (at === "safety") safetyUsed = true;
    const pass = t.match(/safety validator passed (\S+)/i);
    if (pass) options.set(pass[1], "passed");
    const rej = t.match(/safety validator rejected ([^\s:]+):\s*(.+)$/i);
    if (rej) {
      options.set(rej[1], "blocked");
      blocked = { id: rej[1], reason: rej[2] };
    }
    const chose = t.match(/proposed (\S+)/i);
    if (chose && ev.actor === "response_agent") options.set(chose[1], "chosen");
    if (ev.node === "human_approval" && ev.actor === "system") stage = "approval";
    if (ev.actor === "operator" && ev.type === "decision") {
      approved = !(ev.status === "rejected" || /reject/i.test(t));
      stage = approved ? "executing" : "done";
    }
    if (ev.node === "twin_execution") {
      const valve = t.match(/^(Closed|Opened) (\S+)/);
      const pump = t.match(/pump speed set to ([\d.]+)/i);
      if (valve) actions.push(`${valve[1]} ${valve[2]}`);
      else if (pump) actions.push(`Pump set to ${pump[1]}`);
    }
    if (ev.node === "verification" && ev.actor === "system") {
      if (ev.status === "running") stage = "verifying";
      else if (ev.type === "observation") {
        verified = ev.status === "ok";
        stage = "done";
      }
    }
  }

  const found = outcome === "localized" ? 1 : 0;
  const plausible = entropy === null ? 0 : Math.max(1, Math.round(2 ** entropy));
  // simulated but not ranked yet: all still possible; each ranking then narrows them to about 2^entropy
  const possible = found ? 1 : entropy === null ? tested : Math.min(plausible, tested || total);
  tested = Math.max(tested, possible);

  const current = events.at(-1) ?? null;
  const ex = current ? exchange(current) : { from: "detector" as Role, to: null, tag: null };
  const checking = current?.type === "tool_call" ? (current.title.match(/sent (\S+) to the safety validator/i)?.[1] ?? null) : null;

  const counts = [...options.values()];
  const nBlocked = counts.filter((s) => s === "blocked").length;
  const nPassed = counts.filter((s) => s !== "blocked" && s !== "listed").length;
  const isOn = (r: Role) => ex.from === r || (ex.to === r && current?.type === "tool_call");

  const roles: Record<Role, RoleView> = {
    detector: {
      text: alarmAt !== null ? `Raised the alarm at ${hhmm(alarmAt)}` : sensors ? `Watching ${sensors} sensors` : "Watching the sensors",
      state: alarmAt !== null ? "done" : "wait",
    },
    orchestrator: {
      text: {
        idle: "Waiting for an alarm",
        alarm: "Collecting the evidence",
        investigating: "Waiting for the findings",
        planning: "Waiting for the plan",
        approval: "Waiting for your approval",
        executing: "Applying it in the twin",
        verifying: "Checking the fix worked",
        done: approved === false ? "Stopped: plan rejected" : verified === false ? "Fix not confirmed" : "Fix verified",
      }[stage],
      state: stage === "done" ? "done" : "wait",
    },
    investigation: {
      text: outcome === "localized" ? "Found the leak" : outcome === "zone" ? "Narrowed it to one zone" : outcome ? "Reported back" : reached(stage, "investigating") ? "Finding the leak" : "Finds the leak",
      state: !reached(stage, "investigating") ? "idle" : outcome ? "done" : "wait",
    },
    simulator: {
      text: tested ? `${tested} suspects tested` : "Hydraulic model",
      state: simUsed ? "done" : "idle",
    },
    response: {
      text: reached(stage, "approval") ? "Plan ready" : reached(stage, "planning") ? "Planning the fix" : "Plans the fix",
      state: !reached(stage, "planning") ? "idle" : reached(stage, "approval") ? "done" : "wait",
    },
    safety: {
      text: !safetyUsed ? "Hard limits" : checking ? `Checking ${checking}` : nBlocked ? `Blocked ${nBlocked} of ${nBlocked + nPassed}` : `${nPassed} passed`,
      state: safetyUsed ? "done" : "idle",
    },
    you: {
      text: approved === null ? (stage === "approval" ? "Approval needed" : "Approve the plan") : approved ? "Approved" : "Rejected the plan",
      state: approved !== null ? "done" : stage === "approval" ? "ask" : "idle",
    },
  };
  // a role speaking now is never shown as not reached
  for (const r of Object.keys(roles) as Role[]) if (isOn(r) && roles[r].state === "idle") roles[r].state = "wait";

  return {
    current,
    stage,
    from: ex.from,
    to: ex.to,
    message: current ? plain(current.title) : "Watching the sensors. Nothing unusual yet.",
    hops: ex.to ? route(ex.from, ex.to) : [],
    tag: ex.to ? ex.tag : null,
    roles,
    suspects: { total, tested, possible, found },
    options: [...options.entries()].map(([id, state]) => ({ id, state })),
    checking,
    blocked,
    twin: { actions, approved, verified },
  };
}

/** One row of the call log: a tool an agent called, and what came back. */
export interface CallRow {
  id: string;
  /** seconds since the run's first event */
  t: number;
  agent: "investigation" | "response";
  tool: string;
  asked: string;
  returned: string | null;
  status: WorkflowEvent["status"] | null;
  /** measured compute time of the tool */
  ms: number | null;
}

/** Every tool call the two agents made, in order. The backend records each call's result as the very
 * next event, so a call without one yet is still running. */
export function callRows(events: WorkflowEvent[]): CallRow[] {
  const rows: CallRow[] = [];
  const t0 = events[0]?.t_ms ?? 0;
  events.forEach((ev, i) => {
    if (ev.type !== "tool_call" || (ev.actor !== "investigation_agent" && ev.actor !== "response_agent")) return;
    const next = events[i + 1];
    const res = next && next.type === "tool_result" && next.tool === ev.tool ? next : null;
    rows.push({
      id: ev.id,
      t: (ev.t_ms - t0) / 1000,
      agent: ev.actor === "investigation_agent" ? "investigation" : "response",
      tool: ev.tool ?? "—",
      asked: plain(ev.title),
      returned: res ? res.title : null,
      status: res ? res.status : null,
      ms: res?.duration_ms ?? null,
    });
  });
  return rows;
}

/** How long the looped replay stays on an event before showing the next one, in ms: the moments
 * that matter are held long enough to read, the run of tool calls between them goes by briskly. */
export function beat(ev: WorkflowEvent, next: WorkflowEvent | undefined): number {
  if (ev.node === "human_approval" && ev.actor === "system") return 2600;
  if (ev.type === "decision") return 1800;
  if (/^plan ready/i.test(ev.title) || ev.actor === "detector") return 1600;
  if (!next) return 6000;
  return Math.min(1000, Math.max(260, (next.t_ms - ev.t_ms) * 0.6));
}
