"use client";

import { Download, Pause, Play, RotateCcw } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Controls";
import { api, ApiError } from "@/lib/api";
import { cn, duration, num, pct, phaseLabel, prose, simClock, wallTime } from "@/lib/format";
import { useAqx } from "@/lib/store";
import type { AgentDescriptor, Incident, SessionSummary, WorkflowEvent, WorkflowNodeId } from "@/lib/types";
import { ACTOR_LABEL, deriveGraph, NODE_BY_ID } from "./graph";

const FlowDiagram = dynamic(() => import("./FlowDiagram").then((m) => m.FlowDiagram), { ssr: false });

type Filter = "all" | "decisions" | "tools" | "rejected";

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

function FeedItem({ ev, open, onToggle }: { ev: WorkflowEvent; open: boolean; onToggle: () => void }) {
  const bad = ev.status === "rejected" || ev.status === "failed";
  const agent = ev.actor === "investigation_agent" || ev.actor === "response_agent";
  return (
    <li className={cn("border-b border-line", bad && "bg-fault/[0.05]")}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="block w-full px-4 py-3 text-left transition-colors hover:bg-brand-50/60">
        <div className="flex items-center justify-between gap-3">
          <span className={cn("eyebrow", agent && "!text-brand-700")}>
            {agent && <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-brand-600 align-middle" />}
            {ACTOR_LABEL[ev.actor]}
            {ev.tool && <span className="ml-1.5 normal-case tracking-normal text-ink-2">{ev.tool}</span>}
          </span>
          <span className="num shrink-0 text-[10.5px] text-ink-2">
            {ev.duration_ms !== null && <span className="mr-2 text-ink">{duration(ev.duration_ms)}</span>}
            {wallTime(ev.ts)}
          </span>
        </div>
        <p className={cn("mt-1 text-[13px] leading-snug", bad && "text-fault")}>{prose(ev.title)}</p>
        {addsDetail(ev.title, ev.detail) && <p className="mt-0.5 text-[12px] leading-snug text-ink-2">{prose(ev.detail)}</p>}
      </button>
      {open && (
        <div className="border-t border-line bg-bg-2 px-4 py-3">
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

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="border-t border-line px-4 py-4">
      <h4 className="eyebrow mb-2">{title}</h4>
      <ul className="space-y-1.5 text-[12.5px] leading-relaxed">
        {items.map((t) => (
          <li key={t} className="grid grid-cols-[10px_1fr] gap-1.5">
            <span aria-hidden className="mt-[9px] h-px w-2 bg-ink-2" />
            {t}
          </li>
        ))}
      </ul>
    </section>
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
  const mine = events.filter((e) => e.node === node);
  const agent = agents.find((a) => a.id === node);
  const byActor = agent ? events.filter((e) => e.actor === agent.id) : [];
  const decisions = byActor.filter((e) => e.type === "decision");
  const last = (agent ? byActor : mine).at(-1);
  const inv = incident?.investigation;
  const plan = incident?.plan;

  return (
    <div>
      <header className="px-4 py-4">
        <p className="eyebrow">{def.kind === "agent" ? def.index : def.kind === "tool" ? "Tool" : "Pipeline stage"}</p>
        <h3 className="mt-2 text-[19px] font-medium leading-tight tracking-[-0.02em]">{def.title}</h3>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-2">{agent?.objective ?? def.blurb}</p>
      </header>

      <section className="border-t border-line px-4 py-4">
        <h4 className="eyebrow mb-2">{agent ? "Current task" : "Latest"}</h4>
        <p className="text-[13px] leading-snug">{last?.title ?? "Nothing recorded for this session yet."}</p>
        {last?.detail && <p className="mt-1 text-[12px] text-ink-2">{last.detail}</p>}
      </section>

      {agent && node === "investigation_agent" && inv && (
        <section className="border-t border-line px-4 py-4">
          <h4 className="eyebrow mb-2">Structured output</h4>
          <dl className="num grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
            <dt className="font-sans text-ink-2">Classification</dt>
            <dd>
              {inv.classification.replace("_", " ")} ({pct(inv.classification_probability)})
            </dd>
            <dt className="font-sans text-ink-2">Top suspect</dt>
            <dd>{inv.ranking[0] ? `${inv.ranking[0].element_id} (${pct(inv.ranking[0].probability)})` : "—"}</dd>
            <dt className="font-sans text-ink-2">Uncertainty</dt>
            <dd>
              {num(inv.entropy_bits.initial, 2)} → {num(inv.entropy_bits.final, 2)} bits
            </dd>
            <dt className="font-sans text-ink-2">Stopped because</dt>
            <dd>{inv.stop_reason.replaceAll("_", " ")}</dd>
            <dt className="font-sans text-ink-2">Recommendation</dt>
            <dd>{inv.recommendation.replaceAll("_", " ")}</dd>
          </dl>
        </section>
      )}
      {agent && node === "response_agent" && plan && (
        <section className="border-t border-line px-4 py-4">
          <h4 className="eyebrow mb-2">Structured output</h4>
          <dl className="num grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
            <dt className="font-sans text-ink-2">Status</dt>
            <dd>{plan.status.replaceAll("_", " ")}</dd>
            <dt className="font-sans text-ink-2">Recommended</dt>
            <dd className="font-sans">{plan.interventions.find((i) => i.id === plan.recommended_id)?.title ?? "None"}</dd>
            <dt className="font-sans text-ink-2">Options simulated</dt>
            <dd>{plan.interventions.filter((i) => i.outcome).length}</dd>
            <dt className="font-sans text-ink-2">Rejected by safety</dt>
            <dd>{plan.rejected.length}</dd>
          </dl>
        </section>
      )}

      {agent && (
        <>
          <section className="border-t border-line px-4 py-4">
            <h4 className="eyebrow mb-2">Tools</h4>
            <ul className="space-y-2">
              {agent.tools.map((t) => {
                const used = events.filter((e) => e.tool === t.name && e.type === "tool_call").length;
                return (
                  <li key={t.name} className="text-[12px] leading-snug">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-[11.5px]">{t.name}</span>
                      <span className={cn("num text-[10.5px]", used ? "text-ink" : "text-ink-2")}>{used ? `${used}×` : "not used"}</span>
                    </div>
                    <p className="text-ink-2">{t.description}</p>
                  </li>
                );
              })}
            </ul>
          </section>
          <List title="Decisions taken" items={decisions.map((d) => d.title)} />
          <List title="Inputs" items={agent.inputs} />
          <List title="Outputs" items={agent.outputs} />
          <List title="Decision boundaries" items={agent.decision_boundaries} />
          <List title="Stops when" items={agent.stopping_conditions} />
          <section className="border-t border-line px-4 py-4">
            <h4 className="eyebrow mb-2">Limits</h4>
            <dl className="num grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
              {Object.entries(agent.limits).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="font-sans text-ink-2">{k.replaceAll("_", " ")}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        </>
      )}

      {!agent && (
        <section className="border-t border-line px-4 py-4">
          <h4 className="eyebrow mb-2">Executions in this session</h4>
          {mine.length === 0 ? (
            <p className="text-[12.5px] text-ink-2">None yet.</p>
          ) : (
            <ol className="space-y-2">
              {mine.map((e) => (
                <li key={e.id} className="text-[12px] leading-snug">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn(e.status === "rejected" || e.status === "failed" ? "text-fault" : "")}>{e.title}</span>
                    <span className="num shrink-0 text-[10.5px] text-ink-2">{e.duration_ms !== null ? duration(e.duration_ms) : wallTime(e.ts).slice(0, 8)}</span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}

/** Recorded sessions listed before "show all". */
const RECENT = 4;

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

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] bg-bg pt-(--nav-h) text-fg lg:fixed lg:inset-x-0 lg:bottom-0 lg:top-(--nav-h) lg:grid-cols-[300px_minmax(0,1fr)_400px] lg:grid-rows-[minmax(0,1fr)] lg:pt-0">
      {/* session and replay */}
      <aside className="scroll-quiet overflow-y-auto border-b border-line lg:border-b-0 lg:border-r" aria-label="Session controls">
        <div className="px-5 pb-4 pt-6">
          <p className="eyebrow">Agent workflow</p>
          <h1 className="mt-3 text-[26px] font-medium leading-[1.05] tracking-[-0.03em]">Every step the agents took, as it happened.</h1>
        </div>

        <section className="border-t border-line px-5 py-4">
          <h2 className="eyebrow mb-3">Session</h2>
          <ul className="space-y-1">
            {[{ id: "live", label: "Live session", sub: live.length ? `${phaseLabel(sim?.phase, liveIncident?.verification)} · ${live.length} events` : "No investigation running" }, ...recent.map((s) => ({ id: s.id, label: s.scenario_title, sub: `${new Date(s.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · ${s.headline}` }))]
              .map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-pressed={source === s.id}
                    onClick={() => setSource(s.id)}
                    className={cn(
                      "block w-full rounded-lg border px-3 py-2 text-left transition-colors",
                      source === s.id ? "border-invert bg-invert text-on-invert shadow-[0_8px_18px_-12px_rgb(37_99_235/0.8)]" : "border-line hover:border-brand-300 hover:bg-brand-50/50",
                    )}
                  >
                    <span className="flex items-center gap-2 text-[13px] font-medium">
                      {s.id === "live" && <span aria-hidden className={cn("size-1.5 rounded-full", live.length ? "animate-pulse-soft bg-warn" : source === s.id ? "bg-white/60" : "bg-ink-3")} />}
                      {s.label}
                    </span>
                    <span className={cn("mt-0.5 block truncate text-[11.5px]", source === s.id ? "text-on-invert/80" : "text-ink-2")}>{s.sub}</span>
                  </button>
                </li>
              ))}
          </ul>
          {sessions.length > RECENT && (
            <button type="button" aria-expanded={allSessions} onClick={() => setAllSessions((v) => !v)} className="mt-2.5 text-[12px] font-medium underline underline-offset-2">
              {allSessions ? "Show recent only" : `Show all ${sessions.length} recorded sessions`}
            </button>
          )}
          {conn !== "online" && <p className="mt-3 text-[12px] leading-relaxed text-ink-2">The simulation backend is offline, so no sessions can be loaded.</p>}
        </section>

        <section className="border-t border-line px-5 py-4">
          <h2 className="eyebrow mb-3">Replay</h2>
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
              <span className="num">
                {replaying ? cursor : base.length} / {base.length}
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(base.length, 1)}
              value={replaying ? cursor : base.length}
              disabled={base.length === 0}
              onChange={(e) => {
                setReplaying(true);
                setPlaying(false);
                setCursor(Number(e.target.value));
              }}
              className="mt-2 w-full accent-brand-600"
            />
          </label>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-2">
            Replay re-draws the stored events in their recorded order. Long model waits are shortened; timestamps and
            tool durations are the originals.
          </p>
          {replaying && (
            <button type="button" onClick={() => (setReplaying(false), setPlaying(false))} className="mt-2 text-[12px] font-medium underline underline-offset-2">
              Show the full session
            </button>
          )}
        </section>

        <section className="border-t border-line px-5 py-4">
          <h2 className="eyebrow mb-3">This session</h2>
          <dl className="num grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
            <dt className="font-sans text-ink-2">Decision engine</dt>
            <dd>{engineTag}</dd>
            <dt className="font-sans text-ink-2">Events</dt>
            <dd>{shown.length}</dd>
            <dt className="font-sans text-ink-2">Tool calls</dt>
            <dd>{stats.calls}</dd>
            <dt className="font-sans text-ink-2">Evidence requested</dt>
            <dd>{stats.reads}</dd>
            <dt className="font-sans text-ink-2">Safety rejections</dt>
            <dd className={stats.rejected ? "text-fault" : ""}>{stats.rejected}</dd>
          </dl>
          {engine?.note && <p className="mt-3 text-[11.5px] leading-relaxed text-ink-2">{engine.note}</p>}
          {current && (
            <a href={api.reportUrl(current.id)} download className="mt-3 inline-flex items-center gap-1.5 text-[12px] font-medium text-brand-700 underline underline-offset-2">
              <Download className="size-3.5" aria-hidden />
              Download this session&rsquo;s report (PDF)
            </a>
          )}
        </section>
      </aside>

      {/* the diagram */}
      <section className="flex h-[620px] flex-col lg:h-auto lg:min-h-0" aria-label="Workflow diagram">
        <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line px-5">
          <ul className="flex shrink-0 items-center gap-4 text-[12px] font-medium text-ink-2" aria-label="Legend">
            <li className="flex items-center gap-2">
              <span aria-hidden className="size-3 rounded-[4px] bg-[linear-gradient(135deg,var(--brand-700),var(--brand-500))]" />
              Agent
            </li>
            <li className="flex items-center gap-2">
              <span aria-hidden className="size-3 rounded-[4px] border border-dashed border-brand-400 bg-brand-50" />
              Tool
            </li>
            <li className="flex items-center gap-2 max-sm:hidden">
              <span aria-hidden className="size-3 rounded-[4px] border border-line-strong bg-white" />
              Pipeline stage
            </li>
          </ul>
          <p className="eyebrow min-w-0 truncate" aria-live="polite">
            {base.length === 0
              ? "Waiting for an investigation"
              : replaying
                ? `Replay · event ${cursor} of ${base.length}`
                : source === "live"
                  ? `Live · ${phaseLabel(sim?.phase, liveIncident?.verification)}`
                  : `Recorded · ${current?.scenario_title ?? "session"}`}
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
            <p className="absolute bottom-6 right-6 max-w-[250px] rounded-xl border border-line bg-white px-4 py-3.5 text-[12.5px] leading-relaxed text-ink-2 shadow-panel max-lg:hidden">
              Nothing has run yet. Start a scenario in the{" "}
              <Link href="/twin" className="font-medium text-ink underline underline-offset-2">
                Digital Twin
              </Link>{" "}
              and inject a hidden event. This diagram follows the investigation live.
            </p>
          )}
        </div>
      </section>

      {/* activity and details */}
      <aside className="flex h-[560px] min-h-0 flex-col border-t border-line lg:h-auto lg:border-l lg:border-t-0" aria-label="Execution activity">
        <div role="tablist" aria-label="Activity or details" className="grid shrink-0 grid-cols-2 border-b border-line">
          {(["activity", "details"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn("relative h-11 text-[13px] font-medium transition-colors", tab === t ? "text-ink" : "text-ink-2 hover:text-ink")}
            >
              {t === "activity" ? "Live activity" : selected ? NODE_BY_ID.get(selected)!.title : "Details"}
              <span aria-hidden className={cn("absolute inset-x-0 -bottom-px h-0.5 bg-brand-600", tab === t ? "opacity-100" : "opacity-0")} />
            </button>
          ))}
        </div>

        {tab === "activity" ? (
          <>
            <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line px-4 py-2.5">
              {(
                [
                  ["all", "All"],
                  ["decisions", "Decisions"],
                  ["tools", "Tool calls"],
                  ["rejected", "Rejected"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={filter === k}
                  onClick={() => setFilter(k)}
                  className={cn(
                    "h-6 rounded-full border px-2.5 font-mono text-[10.5px] uppercase tracking-[0.07em] transition-colors",
                    filter === k ? "border-invert bg-invert text-on-invert" : "border-line-strong text-ink-2 hover:border-brand-300 hover:text-brand-700",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div
              ref={feed}
              className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto"
              onScroll={(e) => {
                const el = e.currentTarget;
                pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
              }}
            >
              {list.length === 0 ? (
                <p className="px-4 py-8 text-center text-[12.5px] text-ink-2">{shown.length ? "No events match this filter." : "No events yet."}</p>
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
              <p className="px-4 py-8 text-center text-[12.5px] leading-relaxed text-ink-2">
                Select a node in the diagram to see its objective, tools, inputs, outputs and what it did in this session.
              </p>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
