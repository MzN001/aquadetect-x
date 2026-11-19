"use client";

import { ArrowRight, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { Spark } from "@/components/ui/Controls";
import { SceneBoundary } from "@/components/ui/SceneBoundary";
import { cn, num, simClock, SOURCE_LABEL } from "@/lib/format";
import { ABU_DHABI, leakingKw } from "@/lib/impact";
import { useAqx, useTwinUi } from "@/lib/store";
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
      className="absolute left-[calc(50%-194px)] top-[calc(var(--nav-h)+70px)] flex max-w-[min(92vw,560px)] -translate-x-1/2 items-center gap-2.5 truncate rounded-full border border-line bg-panel/90 px-4 py-2 text-[13px] font-medium shadow-panel backdrop-blur-sm max-lg:hidden"
    >
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
      <span className="truncate">{text}</span>
    </p>
  );
}

function StatusStrip() {
  const sim = useAqx((s) => s.sim);
  const twin = useAqx((s) => s.twin);
  const history = useAqx((s) => s.history);
  const cell = "flex min-w-0 flex-col justify-center border-l border-line px-4 first:border-l-0";
  // The backend holds simulated time while the agents work and while a plan waits for the operator.
  const held = !!sim && ["investigating", "planning", "awaiting_approval"].includes(sim.phase);
  // desalination power carried away by water the model cannot account for, while an incident is open
  // (outside one the difference is meter noise)
  const open = useAqx((s) => !!s.incident && ["anomaly", "investigating", "planning", "awaiting_approval", "executing"].includes(s.incident.phase));
  const leaking = open ? leakingKw(twin?.totals.inflow_lps, twin?.totals.expected_inflow_lps) : 0;

  return (
    <footer className="panel pointer-events-auto flex h-[62px] items-stretch text-fg" aria-label="Simulation status">
      <div className={cn(cell, "shrink-0")} title={held ? "Simulated time is held while the agents work and while a decision is pending." : undefined}>
        <p className="eyebrow">
          Simulated time
          {held && <span className="ml-1.5 text-warn">· held</span>}
        </p>
        <p className="num mt-1 text-[15px] leading-none">{twin ? twin.clock : simClock(sim?.sim_time_min ?? null)}</p>
      </div>
      <div className={cn(cell, "hidden flex-row items-center gap-4 md:flex")}>
        <div className="shrink-0">
          <p className="eyebrow">Inflow / expected</p>
          <p className="num mt-1 text-[15px] leading-none">
            {num(twin?.totals.inflow_lps, 2)}
            <span className="mx-1 text-fg-3">/</span>
            <span className="text-fg-2">{num(twin?.totals.expected_inflow_lps, 2)}</span>
            <span className="ml-1 text-[11px] text-fg-2">L/s</span>
          </p>
        </div>
        <Spark a={history.inflow_lps.slice(-90)} b={history.expected_inflow_lps.slice(-90)} label="Measured inflow against expected inflow" />
      </div>
      <div className={cn(cell, "hidden flex-row items-center gap-4 xl:flex")}>
        <div className="shrink-0">
          <p className="eyebrow">Detector</p>
          <p className={cn("num mt-1 text-[15px] leading-none", twin?.detector.alarm && "text-warn")}>
            {num(twin?.detector.score, 1)}
            <span className="ml-1 text-[11px] text-fg-2">limit {num(twin?.detector.threshold, 1)}</span>
          </p>
        </div>
        <Spark a={history.detector_score.slice(-90)} threshold={twin?.detector.threshold} tone="warn" width={110} label="Anomaly score against its alarm limit" />
      </div>
      <div
        className={cn(cell, "hidden shrink-0 lg:flex")}
        title={`Desalination and supply energy carried by the water this building draws, at ${ABU_DHABI.desalKwhPerM3} kWh per m³`}
      >
        <p className="eyebrow">Water energy</p>
        <p className="num mt-1 text-[15px] leading-none">
          {num((twin?.totals.inflow_lps ?? 0) * 3.6 * ABU_DHABI.desalKwhPerM3, 1)}
          <span className="ml-1 text-[11px] text-fg-2">kW</span>
          {leaking >= 0.3 && <span className="ml-2 text-[11px] text-warn">{num(leaking, 1)} kW leaking</span>}
        </p>
      </div>
      <div className={cn(cell, "hidden shrink-0 lg:flex")}>
        <p className="eyebrow">Pump</p>
        <p className="num mt-1 text-[15px] leading-none">
          {num(twin?.pump.power_kw, 2)}
          <span className="ml-1 text-[11px] text-fg-2">kW at {twin ? `${num(twin.pump.speed * 100, 0)}%` : "—"}</span>
        </p>
      </div>
      <div className={cn(cell, "ml-auto hidden min-w-0 min-[1600px]:flex")}>
        <p className="eyebrow">Twin shows</p>
        <p className="mt-1 truncate text-[13px] font-medium leading-none" title={twin?.source_note}>
          {twin ? SOURCE_LABEL[twin.source] : "Static model"}
        </p>
      </div>
      <p className="hidden max-w-[250px] items-center border-l border-line px-4 text-[11px] leading-snug text-fg-2 xl:flex">
        All readings are simulated. No physical equipment is controlled.
      </p>
    </footer>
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
  const uiVisible = stage === "twin";
  const healed = incident?.phase === "resolved" && !!incident.verification && !xray;
  const place = PLACES.find((p) => p.stage === (mapStage === "arrived" ? "campus" : mapStage));

  return (
    <div
      data-theme={xray ? "night" : undefined}
      data-stage={stage ?? "boot"}
      data-map-stage={mapStage}
      className="fixed inset-0 overflow-clip bg-bg text-fg transition-colors duration-700"
    >
      <div className="absolute inset-0">
        <SceneBoundary>{sceneOn && <TwinScene pose={pose} paused={stage === "map"} onReady={warm.resolve} />}</SceneBoundary>
      </div>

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
        <div className="absolute inset-x-3 top-[calc(var(--nav-h)+10px)] flex justify-center lg:left-4 lg:right-[404px]">
          <Toolbar onReplayIntro={replay} />
        </div>

        {healed && (
          <div className="absolute left-4 top-[calc(var(--nav-h)+70px)] hidden lg:block">
            <ImpactCard />
          </div>
        )}

        <aside
          className="panel pointer-events-auto absolute bottom-[94px] right-4 top-[calc(var(--nav-h)+10px)] hidden w-[372px] flex-col lg:flex"
          aria-label="Incident and inspection"
        >
          <div role="tablist" aria-label="Panel" className="grid shrink-0 grid-cols-2 border-b border-line">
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
                  "relative h-11 text-[13px] font-medium transition-colors",
                  tab === t ? "text-fg" : "text-fg-2 hover:text-fg",
                )}
              >
                {t === "incident" ? "Incident" : "Inspect"}
                {t === "incident" && incident && !["resolved", "closed_no_action"].includes(incident.phase) && (
                  <span className="ml-2 inline-block size-1.5 rounded-full bg-warn align-middle" aria-label="active" />
                )}
                <span aria-hidden className={cn("absolute inset-x-0 -bottom-px h-px bg-fg transition-opacity", tab === t ? "opacity-100" : "opacity-0")} />
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto">
            {tab === "incident" ? <IncidentPanel /> : <InspectorPanel />}
          </div>
        </aside>

        {/* small screens: the same panels as sheets */}
        <div className="pointer-events-auto absolute inset-x-3 bottom-[86px] flex flex-col gap-2 lg:hidden">
          {sheet && <div className="panel scroll-quiet relative max-h-[52svh] overflow-y-auto">{tab === "incident" ? <IncidentPanel /> : <InspectorPanel />}</div>}
          <div className="panel grid grid-cols-2 text-[13px] font-medium">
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
                  className={cn("h-11 border-l border-line first:border-l-0", on ? "bg-invert text-on-invert" : "text-fg-2")}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {xray && !note && (
          <p className="eyebrow absolute bottom-[90px] left-[calc(50%-194px)] -translate-x-1/2 whitespace-nowrap border border-line bg-panel/80 px-3 py-1.5 backdrop-blur-sm max-lg:hidden">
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
