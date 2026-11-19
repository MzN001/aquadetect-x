"use client";

import {
  Activity,
  Cpu,
  Download,
  Droplets,
  FileClock,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Route,
  ScanSearch,
  ShieldExclamationPoint,
  Sparkles,
  TriangleAlert,
  UserCheck,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Controls";
import { api, ApiError } from "@/lib/api";
import { cn, duration, num, pct, phaseLabel, prose, simClock, wallTime } from "@/lib/format";
import { useAqx } from "@/lib/store";
import type { AgentDescriptor, Incident, Phase, SessionSummary, WorkflowEvent, WorkflowNodeId } from "@/lib/types";
import { ACTOR_LABEL, deriveGraph, NODE_BY_ID } from "./graph";
import { NODE_ICON } from "./icons";

const FlowDiagram = dynamic(() => import("./FlowDiagram").then((m) => m.FlowDiagram), { ssr: false });

type Filter = "all" | "decisions" | "tools" | "rejected";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["decisions", "Decisions"],
  ["tools", "Tool calls"],
  ["rejected", "Rejected"],
];

function matches(ev: WorkflowEvent, f: Filter) {
  if (f === "all") return true;
  if (f === "decisions") return ev.type === "decision" || ev.actor === "operator";
  if (f === "tools") return ev.type === "tool_call" || ev.type === "tool_result";
  return ev.status === "rejected" || ev.status === "failed";
}

/** Some results repeat their headline in the detail line; show the detail only when it adds something. */
function addsDetail(title: string, detail: string | null) {
  if (!detail) return false;
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const a = norm(title);
  const b = norm(detail);
  return !(a.includes(b) || b.includes(a));
}

/** Phases in which the live investigation is still moving. */
const OPEN_PHASES: Phase[] = ["anomaly", "investigating", "planning", "awaiting_approval", "executing", "verifying"];

/** Who acted, at a glance: the two agents in brand blue, the detector amber, the operator green, the system grey. */
const AGENT_TONE = "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_4px_10px_-4px_rgb(37_99_235/0.8)]";
const ACTOR: Record<WorkflowEvent["actor"], { icon: LucideIcon; tone: string }> = {
  system: { icon: Cpu, tone: "bg-bg-2 text-ink-2 ring-1 ring-inset ring-line" },
  detector: { icon: Activity, tone: "bg-[#fff1e6] text-[#c2410c] ring-1 ring-inset ring-[#fed7aa]" },
  investigation_agent: { icon: ScanSearch, tone: AGENT_TONE },
  response_agent: { icon: Route, tone: AGENT_TONE },
  operator: { icon: UserCheck, tone: "bg-[#e8f8ee] text-[#2e6b41] ring-1 ring-inset ring-[#bbe5c8]" },
};

const SCENARIO_ICON: Partial<Record<string, LucideIcon>> = { hidden_leak: Droplets, unsafe_isolation: ShieldExclamationPoint };

function FeedItem({ ev, open, onToggle }: { ev: WorkflowEvent; open: boolean; onToggle: () => void }) {
  const bad = ev.status === "rejected" || ev.status === "failed";
  const agent = ev.actor === "investigation_agent" || ev.actor === "response_agent";
  const { icon: Icon, tone } = ACTOR[ev.actor];
  return (
    <li className="relative pl-12 pr-3">
      {/* the timeline: one rail through every event, cut by each actor's badge */}
      <span aria-hidden className="absolute inset-y-0 left-7 w-px bg-line" />
      <span aria-hidden className="absolute left-2.5 top-3 rounded-full bg-panel p-1">
        <span className={cn("grid size-7 place-items-center rounded-full", bad ? "bg-fault text-white" : tone)}>
          {bad ? <TriangleAlert className="size-3.5" strokeWidth={2.4} /> : <Icon className="size-3.5" strokeWidth={2.2} />}
        </span>
      </span>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "my-1 block w-full rounded-xl border px-3 py-2.5 text-left transition-[background-color,border-color,box-shadow] duration-200",
          open
            ? "border-brand-200 bg-white shadow-[0_10px_24px_-18px_rgb(29_78_216/0.6)]"
            : bad
              ? "border-fault/20 bg-fault/[0.04] hover:bg-fault/[0.07]"
              : "border-transparent hover:border-line hover:bg-white/90",
        )}
      >
        <span className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("shrink-0 text-[12px] font-semibold", agent ? "text-brand-700" : "text-ink")}>{ACTOR_LABEL[ev.actor]}</span>
            {ev.tool && <span className="truncate rounded-md bg-brand-50 px-1.5 py-px font-mono text-[10.5px] text-brand-700">{ev.tool}</span>}
          </span>
          <span className="num flex shrink-0 items-center gap-1.5 text-[10.5px] text-ink-2">
            {ev.duration_ms !== null && <span className="rounded-full bg-bg-2 px-1.5 py-px text-ink">{duration(ev.duration_ms)}</span>}
            {wallTime(ev.ts)}
          </span>
        </span>
        <span className={cn("mt-1 block text-[13px] leading-snug", bad ? "text-fault" : "text-ink")}>{prose(ev.title)}</span>
        {addsDetail(ev.title, ev.detail) && <span className="mt-0.5 block text-[12px] leading-snug text-ink-2">{prose(ev.detail)}</span>}
      </button>
      {open && (
        <div className="mb-2 rounded-xl border border-line bg-bg-2/80 px-3 py-2.5">
          <p className="num text-[10.5px] text-ink-2">
            {ev.type.replace("_", " ")} · {NODE_BY_ID.get(ev.node)?.title} · simulated {simClock(ev.sim_time_min)} · +{num(ev.t_ms / 1000, 2)} s
          </p>
          {ev.data && (
            <pre className="scroll-quiet mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-ink">
              {JSON.stringify(ev.data, null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

/** A rounded card inside the details panel. */
function Card({ title, tint, children }: { title: string; tint?: boolean; children: ReactNode }) {
  return (
    <section className={cn("rounded-2xl border px-4 py-3.5", tint ? "border-brand-100 bg-brand-50/50" : "border-line bg-white/80")}>
      <h4 className="eyebrow mb-2.5">{title}</h4>
      {children}
    </section>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <Card title={title}>
      <ul className="space-y-1.5 text-[12.5px] leading-relaxed">
        {items.map((t) => (
          <li key={t} className="flex gap-2.5">
            <span aria-hidden className="mt-[8px] size-1.5 shrink-0 rounded-full bg-brand-400" />
            <span className="min-w-0">{t}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Key and value rows; values in the data face unless they are prose. */
function Pairs({ rows }: { rows: [string, ReactNode, boolean?][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] gap-x-4 gap-y-2 text-[12px]">
      {rows.map(([k, v, text]) => (
        <div key={k} className="contents">
          <dt className="text-ink-2">{k}</dt>
          <dd className={cn("text-ink", !text && "num")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Details({
  node,
  events,
  agents,
  incident,
}: {
  node: WorkflowNodeId;
  events: WorkflowEvent[];
  agents: AgentDescriptor[];
  incident: Incident | null;
}) {
  const def = NODE_BY_ID.get(node)!;
  const Icon = NODE_ICON[node] ?? Activity;
  const mine = events.filter((e) => e.node === node);
  const agent = agents.find((a) => a.id === node);
  const byActor = agent ? events.filter((e) => e.actor === agent.id) : [];
  const decisions = byActor.filter((e) => e.type === "decision");
  const last = (agent ? byActor : mine).at(-1);
  const inv = incident?.investigation;
  const plan = incident?.plan;

  return (
    <div className="space-y-2.5 p-3">
      <header className="rounded-2xl border border-line bg-white/80 p-4">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl",
              def.kind === "agent" ? "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_8px_18px_-8px_rgb(37_99_235/0.8)]" : "bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100",
            )}
          >
            <Icon className="size-5" strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <p className="eyebrow">{def.kind === "agent" ? def.index : def.kind === "tool" ? "Tool" : "Pipeline stage"}</p>
            <h3 className="mt-0.5 text-[18px] font-semibold leading-tight tracking-[-0.02em]">{def.title}</h3>
          </div>
        </div>
        <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">{agent?.objective ?? def.blurb}</p>
      </header>

      <Card title={agent ? "Current task" : "Latest"}>
        <p className="text-[13px] leading-snug">{last?.title ?? "Nothing recorded for this session yet."}</p>
        {last?.detail && <p className="mt-1 text-[12px] leading-snug text-ink-2">{last.detail}</p>}
      </Card>

      {agent && node === "investigation_agent" && inv && (
        <Card title="Structured output" tint>
          <Pairs
            rows={[
              ["Classification", `${inv.classification.replace("_", " ")} (${pct(inv.classification_probability)})`],
              ["Top suspect", inv.ranking[0] ? `${inv.ranking[0].element_id} (${pct(inv.ranking[0].probability)})` : "—"],
              ["Uncertainty", `${num(inv.entropy_bits.initial, 2)} → ${num(inv.entropy_bits.final, 2)} bits`],
              ["Stopped because", inv.stop_reason.replaceAll("_", " ")],
              ["Recommendation", inv.recommendation.replaceAll("_", " ")],
            ]}
          />
        </Card>
      )}
      {agent && node === "response_agent" && plan && (
        <Card title="Structured output" tint>
          <Pairs
            rows={[
              ["Status", plan.status.replaceAll("_", " ")],
              ["Recommended", plan.interventions.find((i) => i.id === plan.recommended_id)?.title ?? "None", true],
              ["Options simulated", plan.interventions.filter((i) => i.outcome).length],
              ["Rejected by safety", plan.rejected.length],
            ]}
          />
        </Card>
      )}

      {agent && (
        <>
          <Card title="Tools">
            <ul className="space-y-1.5">
              {agent.tools.map((t) => {
                const used = events.filter((e) => e.tool === t.name && e.type === "tool_call").length;
                return (
                  <li key={t.name} className="rounded-xl border border-line bg-white px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-mono text-[11.5px] font-medium">{t.name}</span>
                      <span className={cn("num shrink-0 rounded-full px-2 py-px text-[10.5px]", used ? "bg-brand-600 text-white" : "bg-bg-2 text-ink-2")}>
                        {used ? `${used}×` : "not used"}
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] leading-snug text-ink-2">{t.description}</p>
                  </li>
                );
              })}
            </ul>
          </Card>
          <List title="Decisions taken" items={decisions.map((d) => d.title)} />
          <List title="Inputs" items={agent.inputs} />
          <List title="Outputs" items={agent.outputs} />
          <List title="Decision boundaries" items={agent.decision_boundaries} />
          <List title="Stops when" items={agent.stopping_conditions} />
          <Card title="Limits">
            <Pairs rows={Object.entries(agent.limits).map(([k, v]) => [k.replaceAll("_", " "), v])} />
          </Card>
        </>
      )}

      {!agent && (
        <Card title="Executions in this session">
          {mine.length === 0 ? (
            <p className="text-[12.5px] text-ink-2">None yet.</p>
          ) : (
            <ol className="space-y-1.5">
              {mine.map((e) => (
                <li key={e.id} className="flex items-baseline justify-between gap-2 rounded-lg bg-bg-2/70 px-2.5 py-1.5 text-[12px] leading-snug">
                  <span className={cn(e.status === "rejected" || e.status === "failed" ? "text-fault" : "")}>{e.title}</span>
                  <span className="num shrink-0 text-[10.5px] text-ink-2">{e.duration_ms !== null ? duration(e.duration_ms) : wallTime(e.ts).slice(0, 8)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  );
}

/** Recorded sessions listed before "show all". */
const RECENT = 3;

export default function WorkflowWorkspace() {
  const live = useAqx((s) => s.events);
  const agents = useAqx((s) => s.agents);
  const conn = useAqx((s) => s.conn);
  const sim = useAqx((s) => s.sim);
  const health = useAqx((s) => s.health);
  const liveIncident = useAqx((s) => s.incident);

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<WorkflowEvent[]>([]);
  const [recordedIncident, setRecordedIncident] = useState<Incident | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [speed, setSpeed] = useState("2");
  const [selected, setSelected] = useState<WorkflowNodeId | null>(null);
  const [tab, setTab] = useState<"activity" | "details">("activity");
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [allSessions, setAllSessions] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // With nothing live, show the most recent recorded investigation instead of an empty page.
  const source = picked ?? (live.length > 0 ? "live" : (sessions[0]?.id ?? "live"));
  const setSource = (id: string) => {
    setReplaying(false);
    setPlaying(false);
    setPicked(id);
  };

  const refreshSessions = useCallback(() => {
    api
      .sessions()
      .then(setSessions)
      .catch(() => setSessions([]));
  }, []);
  useEffect(() => {
    if (conn === "online") refreshSessions();
  }, [conn, refreshSessions, liveIncident?.phase]);

  useEffect(() => {
    if (source === "live") return;
    let alive = true;
    Promise.all([api.events(source), api.session(source)])
      .then(([evs, rec]) => {
        if (!alive) return;
        setRecorded(evs);
        setRecordedIncident(rec.incident);
      })
      .catch((err) => {
        if (!alive) return;
        setRecorded([]);
        // a recorded session the backend no longer has: go back to the live view and re-read the list
        if (err instanceof ApiError && err.status === 404) {
          setPicked(null);
          refreshSessions();
        }
      });
    return () => {
      alive = false;
    };
  }, [source, refreshSessions]);

  const base = source === "live" ? live : recorded;
  const shown = useMemo(() => (replaying ? base.slice(0, cursor) : base), [replaying, base, cursor]);
  const graph = useMemo(() => deriveGraph(shown), [shown]);
  const incident = source === "live" ? liveIncident : recordedIncident;

  const running = playing && cursor < base.length;
  useEffect(() => {
    if (!running) return;
    const prev = cursor > 0 ? base[cursor - 1].t_ms : base[0].t_ms - 400;
    const gap = Math.min(2200, Math.max(110, base[cursor].t_ms - prev)) / Number(speed);
    const t = setTimeout(() => setCursor((c) => c + 1), gap);
    return () => clearTimeout(t);
  }, [running, cursor, base, speed]);

  useEffect(() => {
    const el = feed.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [shown.length, tab]);

  const replay = () => {
    pinned.current = true;
    setReplaying(true);
    setCursor(0);
    setPlaying(true);
  };

  const engine = (source === "live" ? sim?.engine : sessions.find((s) => s.id === source)?.engine) ?? health?.engine ?? null;
  const engineTag = engine ? (engine.mode === "llm" ? (engine.model ?? "LLM") : "Policy engine") : "—";
  const list = shown.filter((e) => matches(e, filter));
  const stats = {
    calls: shown.filter((e) => e.type === "tool_call").length,
    reads: shown.filter((e) => e.tool === "request_available_measurement" && e.type === "tool_result").length,
    rejected: shown.filter((e) => e.status === "rejected").length,
  };
  const current = sessions.find((s) => s.id === source);
  // The list stays short so the replay controls sit above the fold; a picked older session is never hidden.
  const recent = allSessions ? sessions : sessions.filter((s, i) => i < RECENT || s.id === source);
  const liveRunning = live.length > 0 && !!sim?.phase && OPEN_PHASES.includes(sim.phase);
  const position = replaying ? cursor : base.length;
  const progress = base.length ? (position / base.length) * 100 : 0;
  const entries: { id: string; label: string; sub: string; icon: LucideIcon }[] = [
    {
      id: "live",
      label: "Live session",
      sub: live.length ? `${phaseLabel(sim?.phase, liveIncident?.verification)} · ${live.length} events` : "No investigation running",
      icon: Radio,
    },
    ...recent.map((s) => ({
      id: s.id,
      label: s.scenario_title,
      sub: `${new Date(s.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · ${s.headline}`,
      icon: SCENARIO_ICON[s.scenario] ?? FileClock,
    })),
  ];
  const tiles: [string, number, boolean][] = [
    ["Events", shown.length, false],
    ["Tool calls", stats.calls, false],
    ["Evidence requested", stats.reads, false],
    ["Safety rejections", stats.rejected, stats.rejected > 0],
  ];
  const status =
    base.length === 0
      ? "Waiting for an investigation"
      : replaying
        ? `Replay · event ${cursor} of ${base.length}`
        : source === "live"
          ? `Live · ${phaseLabel(sim?.phase, liveIncident?.verification)}`
          : `Recorded · ${current?.scenario_title ?? "session"}`;
  const statusDot =
    base.length === 0
      ? "bg-ink-3"
      : replaying
        ? "animate-pulse-soft bg-brand-500"
        : source === "live" && liveRunning
          ? "animate-pulse-soft bg-[#22c55e]"
          : "bg-brand-500";

  return (
    <div className="relative isolate grid grid-cols-[minmax(0,1fr)] gap-3 bg-bg-2 p-3 pt-[calc(var(--nav-h)+12px)] text-fg lg:fixed lg:inset-x-0 lg:bottom-0 lg:top-(--nav-h) lg:grid-cols-[316px_minmax(0,1fr)_404px] lg:grid-rows-[minmax(0,1fr)] lg:pt-3">
      {/* the room the panels float in: a cool blue light, a cyan one opposite, a dot grid that fades out */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-[12%] -top-[24%] h-[75%] w-[55%] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.24),transparent)]" />
        <div className="absolute -bottom-[28%] -right-[6%] h-[72%] w-[50%] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.16),transparent)]" />
        <div className="absolute inset-0 bg-[radial-gradient(rgb(15_27_45/0.06)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_50%_40%,black_25%,transparent_80%)]" />
      </div>

      {/* session and replay */}
      <aside className="panel flex min-h-0 flex-col overflow-hidden" aria-label="Session controls">
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-22px),transparent)]">
          <div className="px-5 pb-4 pt-5">
            <p className="eyebrow flex items-center gap-2 !text-brand-700">
              <span aria-hidden className="size-1.5 rounded-full bg-gradient-to-b from-brand-400 to-brand-700" />
              Agent workflow
            </p>
            <h1 className="mt-3 text-[26px] font-medium leading-[1.05] tracking-[-0.03em]">
              Every step the agents took,{" "}
              <span className="bg-gradient-to-r from-brand-700 via-brand-500 to-[#06b6d4] bg-clip-text text-transparent">as it happened.</span>
            </h1>
          </div>

          <section className="px-5 pb-4">
            <h2 className="eyebrow mb-2.5">Session</h2>
            <ul className="space-y-1">
              {entries.map((s) => {
                const on = source === s.id;
                const Icon = s.icon;
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSource(s.id)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-xl border p-2 text-left transition-[background-color,border-color,box-shadow] duration-200",
                        on
                          ? "border-transparent bg-gradient-to-br from-brand-600 to-brand-800 text-white shadow-[0_14px_28px_-16px_rgb(29_78_216/0.95),inset_0_1px_0_rgb(255_255_255/0.2)]"
                          : "border-line bg-white/70 hover:border-brand-300 hover:bg-white",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn("relative grid size-9 shrink-0 place-items-center rounded-[10px]", on ? "bg-white/15 text-white ring-1 ring-inset ring-white/25" : "bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100")}
                      >
                        <Icon className="size-4" strokeWidth={2} />
                        {s.id === "live" && liveRunning && <span className="absolute -right-0.5 -top-0.5 size-2.5 animate-pulse-soft rounded-full border-2 border-white bg-[#22c55e]" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold tracking-[-0.01em]">{s.label}</span>
                        <span className={cn("mt-0.5 block truncate text-[11.5px]", on ? "text-white/85" : "text-ink-2")}>{s.sub}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {sessions.length > RECENT && (
              <button
                type="button"
                aria-expanded={allSessions}
                onClick={() => setAllSessions((v) => !v)}
                className="mt-2.5 rounded-md text-[12px] font-medium text-brand-700 underline-offset-2 hover:underline"
              >
                {allSessions ? "Show recent only" : `Show all ${sessions.length} recorded sessions`}
              </button>
            )}
            {conn !== "online" && <p className="mt-3 text-[12px] leading-relaxed text-ink-2">The simulation backend is offline, so no sessions can be loaded.</p>}
          </section>

          <section className="mx-3 rounded-2xl border border-line bg-white/60 px-3.5 py-3.5">
            <h2 className="eyebrow mb-2.5">Replay</h2>
            <div className="flex gap-2">
              <Button size="sm" className="flex-1" disabled={base.length === 0} onClick={replay}>
                <RotateCcw className="size-3.5" aria-hidden />
                Replay from start
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!replaying || cursor >= base.length}
                onClick={() => setPlaying((p) => !p)}
                aria-label={running ? "Pause replay" : "Continue replay"}
              >
                {running ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
              </Button>
            </div>
            <Segmented
              className="mt-2"
              label="Replay speed"
              value={speed}
              onChange={setSpeed}
              options={[
                { value: "1", label: "1×" },
                { value: "2", label: "2×" },
                { value: "4", label: "4×" },
              ]}
            />
            <label className="mt-4 block">
              <span className="flex items-baseline justify-between text-[12px] text-ink-2">
                <span>Position</span>
                <span className="num text-ink">
                  {position} <span className="text-ink-2">/ {base.length}</span>
                </span>
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(base.length, 1)}
                value={position}
                disabled={base.length === 0}
                onChange={(e) => {
                  setReplaying(true);
                  setPlaying(false);
                  setCursor(Number(e.target.value));
                }}
                style={{ "--p": `${progress}%` } as CSSProperties}
                className="aqx-range mt-3 w-full"
              />
            </label>
            {replaying && (
              <button
                type="button"
                onClick={() => (setReplaying(false), setPlaying(false))}
                className="mt-2.5 rounded-md text-[12px] font-medium text-brand-700 underline-offset-2 hover:underline"
              >
                Show the full session
              </button>
            )}
          </section>

          <section className="px-5 pb-5 pt-5">
            <h2 className="eyebrow mb-2.5">This session</h2>
            <dl className="grid grid-cols-2 gap-2">
              {tiles.map(([label, value, bad]) => (
                // the number sits above its label on screen; in the markup the label still comes first
                <div key={label} className="flex flex-col-reverse justify-end gap-1.5 rounded-xl border border-line bg-white/70 px-3 py-2.5">
                  <dt className="text-[11.5px] leading-tight text-ink-2">{label}</dt>
                  <dd className={cn("num text-[22px] font-medium leading-none tracking-[-0.02em]", bad ? "text-fault" : "text-ink")}>{value}</dd>
                </div>
              ))}
              <div className="col-span-2 flex items-center justify-between gap-3 rounded-xl border border-line bg-white/70 px-3 py-2.5">
                <dt className="text-[12px] text-ink-2">Decision engine</dt>
                <dd className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 font-mono text-[11px] text-brand-700 ring-1 ring-inset ring-brand-100">
                  {engine?.mode === "llm" ? <Sparkles aria-hidden className="size-3 shrink-0" /> : <Cpu aria-hidden className="size-3 shrink-0" />}
                  <span className="truncate">{engineTag}</span>
                </dd>
              </div>
            </dl>
            {current && (
              <a
                href={api.reportUrl(current.id)}
                download
                className="mt-2 flex h-10 items-center justify-center gap-2 rounded-xl border border-brand-200 bg-brand-50/80 text-[13px] font-medium text-brand-700 transition-[background-color,border-color] duration-200 hover:border-brand-300 hover:bg-brand-50"
              >
                <Download className="size-3.5" aria-hidden />
                Download this session&rsquo;s report (PDF)
              </a>
            )}
          </section>
        </div>
      </aside>

      {/* the diagram */}
      <section className="relative flex h-[620px] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line/80 bg-panel shadow-panel lg:h-auto lg:min-h-0" aria-label="Workflow diagram">
        {replaying && (
          <div aria-hidden className="absolute inset-x-0 top-0 z-10 h-[3px] bg-brand-100/70">
            <div className="h-full rounded-r-full bg-gradient-to-r from-brand-500 to-[#06b6d4] transition-[width] duration-300 ease-out" style={{ width: `${progress}%` }} />
          </div>
        )}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-4">
          <ul className="flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-ink-2" aria-label="Legend">
            <li className="flex items-center gap-1.5 rounded-full border border-line bg-white/80 py-1 pl-1.5 pr-2.5">
              <span aria-hidden className="size-3 rounded-full bg-[linear-gradient(135deg,var(--brand-800),var(--brand-500))]" />
              Agent
            </li>
            <li className="flex items-center gap-1.5 rounded-full border border-line bg-white/80 py-1 pl-1.5 pr-2.5">
              <span aria-hidden className="size-3 rounded-full border border-brand-200 bg-brand-50" />
              Tool
            </li>
            <li className="flex items-center gap-1.5 rounded-full border border-line bg-white/80 py-1 pl-1.5 pr-2.5 max-sm:hidden">
              <span aria-hidden className="size-3 rounded-full border border-line-strong bg-white" />
              Pipeline stage
            </li>
          </ul>
          <p className="flex min-w-0 items-center gap-2 rounded-full border border-line bg-white/80 px-3 py-1" aria-live="polite">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", statusDot)} />
            <span className="eyebrow truncate !text-ink">{status}</span>
          </p>
        </header>
        <div className="relative min-h-0 flex-1">
          <FlowDiagram
            graph={graph}
            selected={selected}
            engine={engineTag}
            onSelect={(id) => {
              setSelected(id);
              if (id) setTab("details");
            }}
          />
          {base.length === 0 && (
            <p className="glass absolute bottom-6 right-6 max-w-[260px] !rounded-2xl px-4 py-3.5 text-[12.5px] leading-relaxed text-ink-2 max-lg:hidden">
              Nothing has run yet. Start a scenario in the{" "}
              <Link href="/twin" className="font-medium text-brand-700 underline underline-offset-2">
                Digital Twin
              </Link>{" "}
              and inject a hidden event. This diagram follows the investigation live.
            </p>
          )}
        </div>
      </section>

      {/* activity and details */}
      <aside className="panel flex h-[560px] min-h-0 flex-col overflow-hidden lg:h-auto" aria-label="Execution activity">
        <div role="tablist" aria-label="Activity or details" className="m-3 mb-0 grid shrink-0 grid-cols-2 gap-0.5 rounded-xl bg-fg/[0.06] p-1">
          {(["activity", "details"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                "relative h-9 truncate rounded-[9px] px-2 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-200",
                tab === t ? "bg-white text-ink shadow-[0_1px_3px_rgb(15_27_45/0.18)]" : "text-ink-2 hover:text-ink",
              )}
            >
              {t === "activity" ? "Live activity" : selected ? NODE_BY_ID.get(selected)!.title : "Details"}
            </button>
          ))}
        </div>

        {tab === "activity" ? (
          <>
            <div className="flex shrink-0 flex-wrap gap-1 px-3 pb-1 pt-3">
              {FILTERS.map(([k, label]) => {
                const on = filter === k;
                const n = shown.filter((e) => matches(e, k)).length;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setFilter(k)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-full border pl-2.5 pr-1 text-[11.5px] font-medium transition-[background-color,border-color,color] duration-200",
                      on
                        ? "border-transparent bg-gradient-to-b from-brand-600 to-brand-700 text-white shadow-[0_6px_14px_-8px_rgb(29_78_216/0.9)]"
                        : "border-line bg-white/70 text-ink-2 hover:border-brand-300 hover:text-ink",
                    )}
                  >
                    {label}
                    <span className={cn("num min-w-[18px] rounded-full px-1 py-px text-center text-[10px]", on ? "bg-white/20 text-white" : "bg-bg-2 text-ink-2")}>{n}</span>
                  </button>
                );
              })}
            </div>
            <div
              ref={feed}
              className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto py-1 [mask-image:linear-gradient(to_bottom,transparent,black_10px,black_calc(100%-14px),transparent)]"
              onScroll={(e) => {
                const el = e.currentTarget;
                pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
              }}
            >
              {list.length === 0 ? (
                <p className="px-4 py-10 text-center text-[12.5px] text-ink-2">{shown.length ? "No events match this filter." : "No events yet."}</p>
              ) : (
                <ol aria-live="polite" aria-relevant="additions">
                  {list.map((ev) => (
                    <FeedItem
                      key={ev.id}
                      ev={ev}
                      open={openId === ev.id}
                      onToggle={() => {
                        setOpenId(openId === ev.id ? null : ev.id);
                        setSelected(ev.node);
                      }}
                    />
                  ))}
                </ol>
              )}
            </div>
          </>
        ) : (
          <div className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto">
            {selected ? (
              <Details node={selected} events={shown} agents={agents} incident={incident} />
            ) : (
              <div className="px-6 py-12 text-center">
                <span aria-hidden className="mx-auto grid size-11 place-items-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100">
                  <Waypoints className="size-5" />
                </span>
                <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">
                  Select a node in the diagram to see its objective, tools, inputs, outputs and what it did in this session.
                </p>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
