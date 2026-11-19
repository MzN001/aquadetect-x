"use client";

import { create } from "zustand";
import { api, ApiError } from "./api";
import type {
  AgentDescriptor,
  Health,
  History,
  Incident,
  Network,
  Scenario,
  ScenarioId,
  SimStatus,
  TwinState,
  WorkflowEvent,
} from "./types";

const DEMO_SCENARIOS: string[] = ["hidden_leak", "unsafe_isolation"];

export interface Building {
  name: string;
  building: string;
  address: string[];
  geo: {
    official_pin: { lat: number; lon: number };
    wing_center: { lat: number; lon: number };
    block_center: { lat: number; lon: number };
    osm_way: number;
    x_axis_bearing_deg: number;
    z_axis_bearing_deg: number;
    abu_dhabi: { lat: number; lon: number };
    uae: { lat: number; lon: number };
    /** block outline from OpenStreetMap, [lon, lat] pairs */
    footprint_lonlat: [number, number][];
  };
  roof_elevation: number;
  levels: { id: string; name: string; elevation: number; height: number; use: string; documented: boolean }[];
  documented_facts: { fact: string; source: string }[];
  assumptions: string[];
  disclaimer: string;
}

type Conn = "idle" | "connecting" | "online" | "offline";
const HISTORY_CAP = 288;
const EVENT_CAP = 800;
const emptyHistory = (): History => ({
  sim_time_min: [],
  inflow_lps: [],
  expected_inflow_lps: [],
  detector_score: [],
  pump_power_kw: [],
  risers: {},
  risers_expected: {},
});

/** Append this tick's riser meter readings, metered and expected, to the per-riser traces. */
function pushRisers(prev: Record<string, number[]> | undefined, twin: TwinState, key: "value" | "expected", cap: number) {
  const out: Record<string, number[]> = {};
  for (const [id, r] of Object.entries(twin.telemetry)) {
    if (!id.startsWith("FT-R")) continue;
    out[id] = [...(prev?.[id] ?? []).slice(-(cap - 1)), r[key]];
  }
  return out;
}

interface AqxState {
  conn: Conn;
  health: Health | null;
  network: Network | null;
  building: Building | null;
  staticError: string | null;

  sim: SimStatus | null;
  twin: TwinState | null;
  history: History;
  incident: Incident | null;
  events: WorkflowEvent[];
  scenarios: Scenario[];
  agents: AgentDescriptor[];
  evalProgress: { running: boolean; done: number; total: number; message: string } | null;

  pending: string | null;
  error: string | null;

  loadStatic: () => Promise<void>;
  connect: () => void;
  clearError: () => void;
  run: <T>(key: string, fn: () => Promise<T>) => Promise<T | undefined>;
  start: (scenario: ScenarioId, seed?: number) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  reset: () => Promise<void>;
  setSpeed: (speed: number) => Promise<void>;
  inject: () => Promise<void>;
  approve: (id: string) => Promise<void>;
  reject: () => Promise<void>;
  reveal: () => Promise<void>;
}

let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let staticPromise: Promise<void> | null = null;

export const useAqx = create<AqxState>((set, get) => ({
  conn: "idle",
  health: null,
  network: null,
  building: null,
  staticError: null,
  sim: null,
  twin: null,
  history: emptyHistory(),
  incident: null,
  events: [],
  scenarios: [],
  agents: [],
  evalProgress: null,
  pending: null,
  error: null,

  /** Geometry and campus facts ship with the site, so every page works without the backend. */
  loadStatic: () => {
    if (staticPromise) return staticPromise;
    staticPromise = (async () => {
      try {
        const [network, building] = await Promise.all([
          fetch("/data/network.json").then((r) => r.json() as Promise<Network>),
          fetch("/data/building.json").then((r) => r.json() as Promise<Building>),
        ]);
        set({ network, building, staticError: null });
      } catch {
        staticPromise = null;
        set({ staticError: "Could not load the network definition." });
      }
    })();
    return staticPromise;
  },

  connect: () => {
    if (typeof window === "undefined" || source) return;
    set({ conn: "connecting" });

    const hydrate = async () => {
      try {
        const [health, snapshot, scenarios, agents] = await Promise.all([
          api.health(),
          api.state(),
          api.scenarios(),
          api.agents(),
        ]);
        set({
          health,
          // the two scenarios that tell the story best: finding a hidden leak, and refusing an unsafe fix
          scenarios: scenarios.filter((s) => DEMO_SCENARIOS.includes(s.id)),
          agents,
          sim: snapshot.sim,
          twin: snapshot.twin,
          history: snapshot.history ?? emptyHistory(),
          incident: snapshot.incident,
        });
        if (snapshot.incident) {
          const events = await api.events(snapshot.incident.session_id).catch(() => []);
          set({ events });
        }
      } catch {
        /* the stream's error handler reports the offline state */
      }
    };

    const open = () => {
      const es = new EventSource(api.streamUrl());
      source = es;
      let opened = false;
      es.onopen = () => {
        opened = true;
        set({ conn: "online" });
        void hydrate();
      };
      es.onerror = () => {
        es.close();
        if (source === es) source = null;
        if (retry) clearTimeout(retry);
        // A stream that was open and then ended (hosts cap request length) reconnects at once
        // and keeps its status; one that never opened means the backend is down.
        if (opened) {
          retry = setTimeout(open, 250);
          return;
        }
        set({ conn: "offline" });
        retry = setTimeout(open, 3000);
      };
      es.addEventListener("sim", (e) => set({ sim: JSON.parse((e as MessageEvent).data) }));
      es.addEventListener("tick", (e) => {
        const twin = JSON.parse((e as MessageEvent).data) as TwinState;
        const h = get().history;
        const last = h.sim_time_min[h.sim_time_min.length - 1];
        if (last === twin.sim_time_min) return set({ twin });
        const push = <T,>(arr: T[], v: T) => [...arr.slice(-(HISTORY_CAP - 1)), v];
        // a reset rewinds the clock: start a fresh trace rather than drawing a line backwards
        const base = last !== undefined && twin.sim_time_min < last ? emptyHistory() : h;
        set({
          twin,
          history: {
            sim_time_min: push(base.sim_time_min, twin.sim_time_min),
            inflow_lps: push(base.inflow_lps, twin.totals.inflow_lps),
            expected_inflow_lps: push(base.expected_inflow_lps, twin.totals.expected_inflow_lps),
            detector_score: push(base.detector_score, twin.detector.score),
            pump_power_kw: push(base.pump_power_kw, twin.totals.pump_power_kw),
            risers: pushRisers(base.risers, twin, "value", HISTORY_CAP),
            risers_expected: pushRisers(base.risers_expected, twin, "expected", HISTORY_CAP),
          },
        });
      });
      es.addEventListener("incident", (e) => {
        const data = (e as MessageEvent).data;
        set({ incident: data && data !== "null" ? (JSON.parse(data) as Incident) : null });
      });
      es.addEventListener("workflow", (e) => {
        const ev = JSON.parse((e as MessageEvent).data) as WorkflowEvent;
        const cur = get().events;
        if (cur.length && cur[0].session_id !== ev.session_id) return set({ events: [ev] });
        if (cur.some((x) => x.id === ev.id)) return;
        set({ events: [...cur.slice(-(EVENT_CAP - 1)), ev] });
      });
      es.addEventListener("eval", (e) => set({ evalProgress: JSON.parse((e as MessageEvent).data) }));
    };
    open();
  },

  clearError: () => set({ error: null }),

  run: async (key, fn) => {
    set({ pending: key, error: null });
    try {
      return await fn();
    } catch (err) {
      set({ error: err instanceof ApiError ? err.message : "Something went wrong. Try again." });
      return undefined;
    } finally {
      set({ pending: null });
    }
  },

  start: async (scenario, seed) => {
    const sim = await get().run("start", () => api.start(scenario, seed));
    if (sim) set({ sim, incident: null, events: [], history: emptyHistory() });
  },
  pause: async () => {
    const sim = await get().run("pause", api.pause);
    if (sim) set({ sim });
  },
  resume: async () => {
    const sim = await get().run("resume", api.resume);
    if (sim) set({ sim });
  },
  reset: async () => {
    const sim = await get().run("reset", api.reset);
    if (sim) {
      set({ sim, incident: null, events: [], history: emptyHistory() });
      const snap = await api.state().catch(() => null);
      if (snap) set({ twin: snap.twin });
    }
  },
  setSpeed: async (speed) => {
    const sim = await get().run("speed", () => api.speed(speed));
    if (sim) set({ sim });
  },
  inject: async () => {
    const ok = await get().run("inject", api.inject);
    if (!ok) return;
    // The backend runs the ticks up to the alarm at once and streams only the result; take the
    // clock, the twin, the full history and the incident together, as one update.
    const snap = await api.state().catch(() => null);
    if (snap) set({ sim: snap.sim, twin: snap.twin, history: snap.history ?? emptyHistory(), incident: snap.incident });
  },
  approve: async (id) => {
    const incident = await get().run("approve", () => api.approve(id));
    if (incident) set({ incident });
  },
  reject: async () => {
    const incident = await get().run("reject", api.reject);
    if (incident) set({ incident });
  },
  reveal: async () => {
    const incident = await get().run("reveal", api.reveal);
    if (incident) set({ incident });
  },
}));

// ───────────────────────────────────────────── twin workspace view state ──

export type Selection = { type: "pipe" | "node" | "valve" | "sensor" | "pump"; id: string } | null;

interface TwinUi {
  xray: boolean;
  colorMode: "pressure" | "flow";
  layers: { valves: boolean; sensors: boolean; points: boolean; context: boolean };
  level: string | null;
  selection: Selection;
  hover: Selection;
  trace: boolean;
  /** which side panel is showing */
  panel: "incident" | "inspect";
  /** id of an incident whose arrival has not been acknowledged yet */
  alertFor: string | null;
  /** bumped to ask the camera to move: "home" | "incident" | "selection" | level id */
  focus: { target: string; n: number };
  /** during an incident, open the walls and fly to where the agents are looking */
  follow: boolean;
  /** light over the scene: midday sun, or dusk with the windows and street lamps lit */
  mood: "day" | "dusk";
  /** bumped to play the healing sweep over the building once a fix is verified, from height y */
  heal: { n: number; y: number };
  setXray: (v: boolean) => void;
  setFollow: (v: boolean) => void;
  setMood: (v: "day" | "dusk") => void;
  setColorMode: (v: "pressure" | "flow") => void;
  toggleLayer: (k: keyof TwinUi["layers"]) => void;
  setLevel: (id: string | null) => void;
  select: (s: Selection) => void;
  setHover: (s: Selection) => void;
  setTrace: (v: boolean) => void;
  setPanel: (p: "incident" | "inspect") => void;
  dismissAlert: () => void;
  requestFocus: (target: string) => void;
}

export const useTwinUi = create<TwinUi>((set) => ({
  xray: false,
  colorMode: "pressure",
  layers: { valves: true, sensors: true, points: false, context: true },
  level: null,
  selection: null,
  hover: null,
  trace: false,
  panel: "incident",
  alertFor: null,
  focus: { target: "home", n: 0 },
  follow: true,
  mood: "dusk",
  heal: { n: 0, y: 10 },
  setXray: (xray) => set({ xray }),
  setFollow: (follow) => set({ follow }),
  setMood: (mood) => set({ mood }),
  setColorMode: (colorMode) => set({ colorMode }),
  toggleLayer: (k) => set((s) => ({ layers: { ...s.layers, [k]: !s.layers[k] } })),
  setLevel: (level) => set((s) => ({ level, focus: { target: level ?? "home", n: s.focus.n + 1 } })),
  select: (selection) => set(selection ? { selection, panel: "inspect" } : { selection }),
  setHover: (hover) => set((s) => (s.hover?.id === hover?.id ? s : { hover })),
  setTrace: (trace) => set({ trace }),
  setPanel: (panel) => set({ panel }),
  dismissAlert: () => set({ alertFor: null }),
  requestFocus: (target) => set((s) => ({ focus: { target, n: s.focus.n + 1 } })),
}));

// A new incident brings its panel forward and raises one alert. Done here, once, rather than in a component effect.
if (typeof window !== "undefined") {
  useAqx.subscribe((state, prev) => {
    const id = state.incident?.id ?? null;
    if (id && id !== (prev.incident?.id ?? null)) {
      useTwinUi.setState({ panel: "incident", alertFor: id });
      // the alert is a nudge, not a modal: it clears itself, and the Incident tab keeps the detail
      setTimeout(() => {
        if (useTwinUi.getState().alertFor === id) useTwinUi.setState({ alertFor: null });
      }, 14000);
    }
    if (!id && prev.incident) useTwinUi.setState({ alertFor: null });
  });

  // The incident director. When a simulated event is found, the walls open and the camera follows the
  // investigation: first the whole network, then the agents' leading suspect as it changes, then, after
  // the reveal, the actual location. It follows only what the agents know; the hidden truth is used
  // only once it has been revealed.
  let lastMove = 0;
  let lastTarget = "";
  const fly = (target: string, force = false) => {
    const now = Date.now();
    if (!force && (target === lastTarget || now - lastMove < 2200)) return;
    lastMove = now;
    lastTarget = target;
    useTwinUi.getState().requestFocus(target);
  };
  const leading = (s: AqxState) => {
    const ranked = s.incident?.investigation?.ranking;
    if (ranked?.length && ranked[0].probability >= 0.2) return ranked[0].element_id;
    const sus = s.twin?.suspects;
    if (!sus) return null;
    const [id, p] = Object.entries(sus).sort((a, b) => b[1] - a[1])[0] ?? [];
    return id && p >= 0.2 ? id : null;
  };
  const located = (s: AqxState) => {
    const top = s.incident?.investigation?.ranking?.[0];
    return (top && top.probability >= 0.5 && s.network?.pipes.find((p) => p.id === top.element_id)) || null;
  };
  // the close-up on the fix lasts at least this long before the camera pulls back
  const FIX_HOLD_MS = 4000;
  let fixAt = 0;
  let later: ReturnType<typeof setTimeout>[] = [];
  const cancelLater = () => {
    later.forEach(clearTimeout);
    later = [];
  };
  useAqx.subscribe((state, prev) => {
    const ui = useTwinUi.getState();
    const inc = state.incident;
    if (!ui.follow || !inc) {
      if (!inc) lastTarget = "";
      cancelLater();
      return;
    }
    const phase = inc.phase;
    const was = prev.incident?.id === inc.id ? prev.incident.phase : null;
    if (phase !== was) cancelLater();
    if (phase !== was) {
      if (phase === "anomaly" || phase === "investigating") {
        if (!ui.xray) useTwinUi.setState({ xray: true });
        if (phase === "anomaly") fly("home", true);
      }
      // located: pull back to the whole floor, with the line that feeds the leak in red
      if (phase === "planning" || phase === "awaiting_approval") {
        const pipe = located(state);
        if (pipe) return fly(pipe.level ?? pipe.id, true);
      }
      // approved: close in on the valve that isolates it
      if (phase === "executing" || phase === "verifying") {
        const valve = inc.executed?.actions.find((a) => a.type === "close_valve" && a.target)?.target;
        if (was !== "executing" && was !== "verifying") fixAt = Date.now();
        if (valve) return fly(valve, true);
      }
      // verified: once the close-up has shown the line turn green, close the walls again, pull back to
      // the whole building and let the healing sweep run over it from the repaired floor
      if (phase === "resolved" || phase === "not_resolved") {
        const pipe = located(state);
        const hold = Math.max(0, FIX_HOLD_MS - (Date.now() - fixAt)) + 1800;
        const healed = phase === "resolved";
        const floor = state.network?.levels.find((l) => l.id === pipe?.level);
        later.push(
          setTimeout(() => {
            if (healed) useTwinUi.setState((s) => ({ xray: false, heal: { n: s.heal.n + 1, y: (floor?.elevation ?? 8) + 2 } }));
            fly("home", true);
          }, hold),
        );
        return;
      }
    }
    const truth = inc.truth?.element_id ?? null;
    if (truth && truth !== (prev.incident?.truth?.element_id ?? null)) {
      cancelLater();
      // the reveal is about the pipe, so the walls open again
      if (!ui.xray) useTwinUi.setState({ xray: true });
      return fly(truth, true);
    }
    if (truth) return;
    const top = leading(state);
    if (top && phase === "investigating") fly(top);
  });
}
