"use client";

import { Activity, ArrowRight, Clock, Droplets, Gauge, Info, Layers, X, Zap } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Spark } from "@/components/ui/Controls";
import { SceneBoundary } from "@/components/ui/SceneBoundary";
import { cn, num, simClock, SOURCE_LABEL } from "@/lib/format";
import { ABU_DHABI, leakingKw } from "@/lib/impact";
import { useAqx, useTwinUi } from "@/lib/store";
import { HologramWindow } from "./HologramWindow";
import { ImpactCard } from "./Impact";
import { IncidentPanel } from "./IncidentPanel";
import { InspectorPanel } from "./InspectorPanel";
import { Toolbar } from "./Toolbar";
import type { MapStage } from "./MapIntro";

const TwinScene = dynamic(() => import("@/components/three/TwinScene"), { ssr: false });
const MapIntro = dynamic(() => import("./MapIntro"), { ssr: false });

type Stage = "map" | "handoff" | "twin";

const subscribeNever = () => () => {};
const readWantsIntro = () =>
  new URLSearchParams(window.location.search).get("intro") === "1" || sessionStorage.getItem("aqx-intro") !== "1";

const PLACES: { stage: MapStage; index: string; name: string; note: string }[] = [
  { stage: "uae", index: "01", name: "United Arab Emirates", note: "Country" },
  { stage: "abudhabi", index: "02", name: "Abu Dhabi", note: "City" },
  { stage: "campus", index: "03", name: "Liwa University", note: "Baniyas Tower B, Al Danah" },
];

/**
 * One line, over the X-ray view, that says what is happening now: the alarm, the search, the plan
 * waiting for approval, the check afterwards. It names only what the agents know until the reveal.
 */
function IncidentCaption() {
  const incident = useAqx((s) => s.incident);
  const network = useAqx((s) => s.network);
  const suspects = useAqx((s) => s.twin?.suspects);
  if (!incident) return null;
  const label = (id: string | null | undefined) => (id && network ? (network.pipes.find((p) => p.id === id)?.label ?? id) : null);
  const [topId, topP] = Object.entries(suspects ?? {}).sort((a, b) => b[1] - a[1])[0] ?? [];
  const ranked = incident.investigation?.ranking?.[0];
  const lead = ranked ?? (topId ? { element_id: topId, probability: topP as number } : null);
  const where = lead && lead.probability >= 0.2 ? label(lead.element_id) : null;
  const truth = incident.truth;
  let tone: "warn" | "fault" | "ok" | "plain" = "warn";
  let text: string;
  if (truth?.element_id) {
    tone = "fault";
    text = `Actual ${truth.kind === "leak" ? "leak" : "cause"}: ${truth.label ?? truth.element_id}`;
  } else {
    switch (incident.phase) {
      case "anomaly":
        text = "Anomaly detected · opening the walls";
        break;
      case "investigating":
        text = where ? `Finding the exact spot · ${where} ${Math.round((lead?.probability ?? 0) * 100)}%` : "Finding the exact spot";
        break;
      case "planning":
        text = where ? `Planning a safe response for ${where}` : "Planning a safe response";
        break;
      case "awaiting_approval":
        text = "Waiting for your approval";
        tone = "plain";
        break;
      case "executing":
      case "verifying":
        text = "Action applied in the twin · checking the readings";
        tone = "plain";
        break;
      case "resolved":
        text = "Healed · the leak is isolated and verified";
        tone = "ok";
        break;
      case "not_resolved":
        text = incident.verification?.status === "partial" ? "Reduced · needs repair" : "Not resolved · needs repair";
        break;
      case "closed_no_action":
        text = "No leak found · closed without action";
        tone = "ok";
        break;
      default:
        return null;
    }
  }
  const dot = tone === "fault" ? "bg-fault" : tone === "ok" ? "bg-ok" : tone === "warn" ? "bg-warn animate-pulse-soft" : "bg-fg-2";
  return (
    <p
      role="status"
      className="glass animate-rise absolute left-[calc(50%-194px)] top-[calc(var(--nav-h)+70px)] xl:left-[calc(50%-238px)] flex max-w-[min(92vw,560px)] -translate-x-1/2 items-center gap-2.5 truncate !rounded-full px-4 py-2 text-[13px] font-medium max-lg:hidden"
    >
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
      <span className="truncate">{text}</span>
    </p>
  );
}

/** Where a sparkline will draw, before the simulation has produced two readings. */
function Waiting({ width }: { width: number }) {
  return <span aria-hidden className="block h-px border-t border-dashed border-line-strong" style={{ width }} />;
}

/** One glass tile of the status strip: a small icon, a label, a value, and an optional sparkline. */
function Tile({
  icon,
  label,
  children,
  aside,
  className,
  title,
  alert,
}: {
  icon: ReactNode;
  label: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
  title?: string;
  alert?: boolean;
}) {
  return (
    <div
      title={title}
      className={cn(
        "min-w-0 items-center gap-2.5 rounded-xl border border-white/80 bg-white/60 py-1 pl-1.5 pr-3 shadow-[inset_0_1px_0_rgb(255_255_255/0.9),0_1px_2px_rgb(15_27_45/0.05)]",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-[10px] ring-1 ring-inset transition-colors duration-500",
          alert ? "bg-[#fff1e6] text-[#c2410c] ring-[#fed7aa]" : "bg-gradient-to-b from-brand-50 to-[#e2ecff] text-brand-600 ring-brand-100",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 shrink-0">
        <p className="eyebrow truncate !leading-none">{label}</p>
        <p className="num mt-1.5 whitespace-nowrap text-[16px] leading-none tracking-[-0.01em]">{children}</p>
      </div>
      {aside && <div className="ml-auto min-w-0 pl-1">{aside}</div>}
    </div>
  );
}

function StatusStrip() {
  const sim = useAqx((s) => s.sim);
  const twin = useAqx((s) => s.twin);
  const history = useAqx((s) => s.history);
  // The backend holds simulated time while the agents work and while a plan waits for the operator.
  const held = !!sim && ["investigating", "planning", "awaiting_approval"].includes(sim.phase);
  // desalination power carried away by water the model cannot account for, while an incident is open
  // (outside one the difference is meter noise)
  const open = useAqx((s) => !!s.incident && ["anomaly", "investigating", "planning", "awaiting_approval", "executing"].includes(s.incident.phase));
  const leaking = open ? leakingKw(twin?.totals.inflow_lps, twin?.totals.expected_inflow_lps) : 0;

  return (
    <footer className="panel pointer-events-auto flex h-[62px] items-stretch gap-1.5 overflow-hidden p-1.5 text-fg" aria-label="Simulation status">
      <Tile
        icon={<Clock className="size-4" strokeWidth={2.1} />}
        className="flex shrink-0"
        title={held ? "Simulated time is held while the agents work and while a decision is pending." : undefined}
        label={
          <>
            Simulated time
            {held && <span className="ml-1.5 text-warn">· held</span>}
          </>
        }
      >
        {twin ? twin.clock : simClock(sim?.sim_time_min ?? null)}
      </Tile>
      <Tile
        icon={<Droplets className="size-4" strokeWidth={2.1} />}
        label="Inflow / expected"
        className="hidden flex-1 md:flex"
        aside={
          history.inflow_lps.length > 1 ? (
            <Spark a={history.inflow_lps.slice(-90)} b={history.expected_inflow_lps.slice(-90)} width={120} label="Measured inflow against expected inflow" />
          ) : (
            <Waiting width={120} />
          )
        }
      >
        {num(twin?.totals.inflow_lps, 2)}
        <span className="mx-1 text-fg-2">/</span>
        <span className="text-fg-2">{num(twin?.totals.expected_inflow_lps, 2)}</span>
        <span className="ml-1 text-[11px] text-fg-2">L/s</span>
      </Tile>
      <Tile
        icon={<Activity className="size-4" strokeWidth={2.1} />}
        label="Detector"
        alert={!!twin?.detector.alarm}
        className="hidden flex-1 xl:flex"
        aside={
          history.detector_score.length > 1 ? (
            <Spark a={history.detector_score.slice(-90)} threshold={twin?.detector.threshold} tone="warn" width={100} label="Anomaly score against its alarm limit" />
          ) : (
            <Waiting width={100} />
          )
        }
      >
        <span className={cn(twin?.detector.alarm && "text-warn")}>{num(twin?.detector.score, 1)}</span>
        <span className="ml-1 text-[11px] text-fg-2">limit {num(twin?.detector.threshold, 1)}</span>
      </Tile>
      <Tile
        icon={<Zap className="size-4" strokeWidth={2.1} />}
        label="Water energy"
        alert={leaking >= 0.3}
        className="hidden shrink-0 lg:flex"
        title={`Desalination and supply energy carried by the water this building draws, at ${ABU_DHABI.desalKwhPerM3} kWh per m³`}
      >
        {num((twin?.totals.inflow_lps ?? 0) * 3.6 * ABU_DHABI.desalKwhPerM3, 1)}
        <span className="ml-1 text-[11px] text-fg-2">kW</span>
        {leaking >= 0.3 && <span className="ml-2 text-[11px] text-warn">{num(leaking, 1)} kW leaking</span>}
      </Tile>
      <Tile icon={<Gauge className="size-4" strokeWidth={2.1} />} label="Pump" className="hidden shrink-0 lg:flex">
        {num(twin?.pump.power_kw, 2)}
        <span className="ml-1 text-[11px] text-fg-2">kW at {twin ? `${num(twin.pump.speed * 100, 0)}%` : "—"}</span>
      </Tile>
      <Tile icon={<Layers className="size-4" strokeWidth={2.1} />} label="Twin shows" className="hidden shrink-0 min-[1680px]:flex">
        <span className="font-sans text-[13px] font-medium" title={twin?.source_note}>
          {twin ? SOURCE_LABEL[twin.source] : "Static model"}
        </span>
      </Tile>
      <p className="hidden max-w-[232px] shrink-0 items-center gap-2 self-center rounded-xl bg-fg/[0.04] px-3 py-1.5 text-[11px] leading-snug text-fg-2 min-[1500px]:flex">
        <Info className="size-3.5 shrink-0 text-brand-600" aria-hidden />
        All readings are simulated. No physical equipment is controlled.
      </p>
    </footer>
  );
}

/** Shown while the 3D twin compiles, when the page opens straight on it; fades out once it is drawn. */
function TwinLoading({ done }: { done: boolean }) {
  const counts = useAqx((s) => s.network?.meta.counts);
  const [gone, setGone] = useState(done);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setGone(true), 700);
    return () => clearTimeout(t);
  }, [done]);
  if (gone) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("absolute inset-0 z-40 grid place-items-center bg-bg-2 transition-opacity duration-500 ease-out", done && "pointer-events-none opacity-0")}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-[10%] -top-[15%] h-[70%] w-[55%] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.25),transparent)]" />
        <div className="absolute -bottom-[20%] -right-[8%] h-[70%] w-[50%] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.16),transparent)]" />
      </div>
      <div className="relative w-[min(88vw,360px)] rounded-3xl border border-white/80 bg-white/85 p-6 text-center shadow-[0_24px_60px_-30px_rgb(29_78_216/0.55)] backdrop-blur-md">
        <span aria-hidden className="mx-auto grid size-12 place-items-center rounded-2xl bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_10px_22px_-10px_rgb(37_99_235/0.9)]">
          <Droplets className="size-6 animate-pulse-soft" />
        </span>
        <p className="mt-4 text-[16px] font-semibold tracking-[-0.01em] text-ink">Preparing the digital twin</p>
        <p className="mt-1 text-[12.5px] leading-snug text-fg-2">
          {counts ? `Both towers, ${counts.pipes} pipes and ${counts.telemetry_sensors} live sensors, in 3D` : "The building and its water network, in 3D"}
        </p>
        <div aria-hidden className="mt-5 h-1.5 overflow-hidden rounded-full bg-brand-100">
          <div className="aqx-loading-bar h-full w-1/3 rounded-full bg-gradient-to-r from-brand-500 to-[#06b6d4]" />
        </div>
      </div>
    </div>
  );
}

export default function TwinWorkspace() {
  const building = useAqx((s) => s.building);
  const incident = useAqx((s) => s.incident);
  const xray = useTwinUi((s) => s.xray);
  const tab = useTwinUi((s) => s.panel);
  const setTab = useTwinUi((s) => s.setPanel);
  // The approach plays on request (?intro=1) or on the first visit of a browser session.
  const wantsIntro = useSyncExternalStore<boolean | null>(subscribeNever, readWantsIntro, () => null);
  const [stageOverride, setStage] = useState<Stage | null>(null);
  const [poseOverride, setPose] = useState<"arrival" | "home" | null>(null);
  const [mapStage, setMapStage] = useState<MapStage>("loading");
  const [note, setNote] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"panel" | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stage: Stage | null = stageOverride ?? (wantsIntro === null ? null : wantsIntro ? "map" : "twin");
  const pose = poseOverride ?? (stage === "map" ? "arrival" : "home");

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach(clearTimeout);
  }, []);

  // A plan waiting for approval always brings the Incident tab forward, with the decision on top.
  const phase = incident?.phase;
  useEffect(() => {
    if (phase === "awaiting_approval") setTab("incident");
  }, [phase, setTab]);

  const land = useCallback((failed = false) => {
    sessionStorage.setItem("aqx-intro", "1");
    // drop only the intro flag; a pinned ?seed= stays in the address bar
    const url = new URL(window.location.href);
    url.searchParams.delete("intro");
    window.history.replaceState(null, "", url.pathname + url.search);
    if (failed) setNote("Map tiles could not be loaded, so the approach was skipped. The twin itself is unaffected.");
    setStage("handoff");
    timers.current.push(setTimeout(() => setPose("home"), 60));
    timers.current.push(setTimeout(() => setStage("twin"), 1250));
  }, []);

  const replay = useCallback(() => {
    useTwinUi.getState().setXray(false);
    setMapStage("loading");
    setPose("arrival");
    setStage("map");
  }, []);

  // The twin is built behind the map once the country view is on screen, compiles while that view
  // holds (about two seconds of shader compilation on a laptop GPU, invisible on a still map), and
  // stays paused during the flight; once mounted it stays mounted (a replay reuses it).
  const [warm] = useState(() => {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  });
  const [sceneOn, setSceneOn] = useState(false);
  if (!sceneOn && (stage === "twin" || stage === "handoff" || (stage === "map" && mapStage !== "loading"))) setSceneOn(true);
  // Opened straight on the twin (no approach), the scene stays paused behind a loading card until its
  // shaders are compiled and the first frame is drawn, then the finished twin fades in: no half-built,
  // stuttering frames. A short hold lets late content (the city blocks) compile while still paused.
  const [ready, setReady] = useState(false);
  const onSceneReady = useCallback(() => {
    warm.resolve();
    timers.current.push(setTimeout(() => setReady(true), 450));
  }, [warm]);
  const uiVisible = stage === "twin";
  const healed = incident?.phase === "resolved" && !!incident.verification && !xray;
  const place = PLACES.find((p) => p.stage === (mapStage === "arrived" ? "campus" : mapStage));

  return (
    <div
      data-xray={xray ? "on" : undefined}
      data-stage={stage ?? "boot"}
      data-map-stage={mapStage}
      className="fixed inset-0 overflow-clip bg-bg text-fg transition-colors duration-700"
    >
      <div className="absolute inset-0">
        <SceneBoundary>{sceneOn && <TwinScene pose={pose} paused={stage === "map" || !ready} onReady={onSceneReady} />}</SceneBoundary>
      </div>

      {/* opened straight on the twin: a calm loading card instead of half-built frames */}
      {stage === "twin" && <TwinLoading done={ready} />}

      {/* geographic approach */}
      {(stage === "map" || stage === "handoff") && building && (
        <div
          data-theme="paper"
          className={cn("absolute inset-0 z-10 bg-paper transition-opacity duration-[1100ms] ease-out", stage === "handoff" && "pointer-events-none opacity-0")}
        >
          <MapIntro building={building} sceneReady={warm.promise} onStage={setMapStage} onDone={() => land()} onFail={() => land(true)} />
          {/* paper wash so the caption stays readable once the city blocks rise behind it */}
          <div
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 h-[64%] w-[60%] bg-[radial-gradient(ellipse_at_top_left,var(--paper)_38%,transparent_74%)]"
          />
          <div className="pointer-events-none absolute inset-x-0 top-(--nav-h) mx-auto flex max-w-[1680px] items-start justify-between px-5 pt-8 md:px-8">
            <div className="text-ink">
              <p className="eyebrow !text-ink-2">Approach</p>
              <p className="title mt-4 min-h-[1em] !text-[clamp(2rem,4.6vw,4.25rem)]" aria-live="polite">
                {place?.name ?? "Locating the campus"}
              </p>
              <ol className="mt-6 space-y-1.5">
                {PLACES.map((p) => {
                  const on = p.stage === place?.stage;
                  const past = place ? PLACES.indexOf(p) < PLACES.indexOf(place) : false;
                  return (
                    <li key={p.stage} className={cn("flex items-baseline gap-3 text-[13px] transition-opacity duration-500", on ? "opacity-100" : past ? "opacity-55" : "opacity-30")}>
                      <span className="num text-[11px]">{p.index}</span>
                      <span className="font-medium">{p.name}</span>
                      <span className="text-ink-2">{p.note}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
            <Button variant="outline" size="sm" className="pointer-events-auto border-ink/30 bg-paper/80 text-ink hover:border-ink" onClick={() => land()}>
              Skip to the twin
              <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      {/* workspace chrome */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 z-20 transition-opacity duration-700",
          uiVisible ? "opacity-100" : "opacity-0 [&_*]:!pointer-events-none",
        )}
        inert={!uiVisible}
      >
        <div className="absolute inset-x-3 top-[calc(var(--nav-h)+10px)] flex justify-center lg:left-4 lg:right-[404px] xl:right-[492px]">
          <Toolbar onReplayIntro={replay} />
        </div>

        {healed && (
          <div className="animate-rise absolute left-4 top-[calc(var(--nav-h)+70px)] hidden lg:block">
            <ImpactCard />
          </div>
        )}

        <aside
          className="panel pointer-events-auto absolute bottom-[94px] right-4 top-[calc(var(--nav-h)+10px)] hidden w-[372px] flex-col overflow-hidden lg:flex xl:w-[460px]"
          aria-label="Incident and inspection"
        >
          <div role="tablist" aria-label="Panel" className="m-3 mb-0 grid shrink-0 grid-cols-2 gap-0.5 rounded-xl bg-fg/[0.06] p-1">
            {(["incident", "inspect"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`tab-${t}`}
                aria-selected={tab === t}
                aria-controls={`panel-${t}`}
                onClick={() => setTab(t)}
                className={cn(
                  "relative h-9 rounded-[9px] text-[13px] font-medium transition-[background-color,color,box-shadow] duration-200",
                  tab === t ? "bg-panel text-fg shadow-[0_1px_3px_rgb(15_27_45/0.18)]" : "text-fg-2 hover:text-fg",
                )}
              >
                {t === "incident" ? "Incident" : "Inspect"}
                {t === "incident" && incident && !["resolved", "closed_no_action"].includes(incident.phase) && (
                  <span className="ml-2 inline-block size-1.5 rounded-full bg-warn align-middle" aria-label="active" />
                )}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto">
            {tab === "incident" ? <IncidentPanel /> : <InspectorPanel />}
          </div>
        </aside>
        {/* the pipe view, when popped out into its own window; it stays open whichever tab is showing */}
        <HologramWindow />

        {/* small screens: the same panels as sheets */}
        <div className="pointer-events-auto absolute inset-x-3 bottom-[86px] flex flex-col gap-2 lg:hidden">
          {sheet && <div className="panel scroll-quiet relative max-h-[52svh] overflow-y-auto">{tab === "incident" ? <IncidentPanel /> : <InspectorPanel />}</div>}
          <div className="panel grid grid-cols-2 gap-1 p-1 text-[13px] font-medium">
            {(
              [
                ["incident", "Incident"],
                ["inspect", "Inspect"],
              ] as const
            ).map(([k, label]) => {
              const on = sheet === "panel" && tab === k;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    if (on) return setSheet(null);
                    setTab(k);
                    setSheet("panel");
                  }}
                  className={cn("h-10 rounded-xl transition-colors", on ? "bg-brand-600 text-white" : "text-fg-2")}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {xray && !note && (
          <p className="glass absolute bottom-[90px] left-[calc(50%-194px)] flex xl:left-[calc(50%-238px)] -translate-x-1/2 items-center gap-2 whitespace-nowrap !rounded-full py-1.5 pl-2 pr-3.5 text-[12px] font-medium text-fg-2 max-lg:hidden">
            <span aria-hidden className="grid size-5 place-items-center rounded-full bg-brand-50 text-brand-600">
              <Info className="size-3.5" />
            </span>
            {building?.disclaimer ?? "Simulated hydraulic network — not actual campus engineering drawings."}
          </p>
        )}
        {!note && <IncidentCaption />}

        {note && (
          <div role="status" className="panel pointer-events-auto absolute left-1/2 top-[calc(var(--nav-h)+10px)] flex w-[min(92vw,520px)] -translate-x-1/2 items-start gap-3 px-4 py-3 text-[12.5px] leading-relaxed">
            <p className="flex-1">{note}</p>
            <button type="button" aria-label="Dismiss" onClick={() => setNote(null)} className="text-fg-2 hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
        )}

        <div className="absolute inset-x-3 bottom-3 lg:inset-x-4 lg:bottom-4">
          <StatusStrip />
        </div>
      </div>
    </div>
  );
}
