"use client";

import { RotateCcw, Square } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Segmented } from "@/components/ui/Controls";
import { api } from "@/lib/api";
import { cn, phaseLabel, prose } from "@/lib/format";
import { useAqx } from "@/lib/store";
import type { Evaluation, Phase, WorkflowEvent } from "@/lib/types";
import { CallLog } from "./CallLog";
import { RoleMark, RunDiagram } from "./RunDiagram";
import { beat, foldStory, ROLE_NAME } from "./story";

type Speed = "0.5" | "1" | "2";
const SPEEDS: { value: Speed; label: string }[] = [
  { value: "0.5", label: "0.5×" },
  { value: "1", label: "1×" },
  { value: "2", label: "2×" },
];

/** Phases in which a live incident is still moving. */
const OPEN_PHASES: Phase[] = ["anomaly", "investigating", "planning", "awaiting_approval", "executing", "verifying"];

/** A real recorded run (policy engine, hidden leak) ships with the site, so the page is never empty. */
let examplePromise: Promise<WorkflowEvent[]> | null = null;
function loadExample() {
  examplePromise ??= fetch("/data/example-incident.json")
    .then((r) => r.json() as Promise<{ events: WorkflowEvent[] }>)
    .then((d) => d.events)
    .catch(() => {
      examplePromise = null;
      return [];
    });
  return examplePromise;
}

const MOTION = "(prefers-reduced-motion: reduce)";
const subscribeMotion = (cb: () => void) => {
  const mq = window.matchMedia(MOTION);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(MOTION).matches,
    () => false,
  );

/** The three numbers under the drawing, read from the benchmark the backend ships. */
interface Headline {
  found: number;
  leaks: number;
  cases: number;
  pinned: number | null;
  delay: number | null;
}
const SHIPPED: Headline = { found: 32, leaks: 36, cases: 52, pinned: 1, delay: 22.5 };

function headlineOf(e: Evaluation): Headline {
  const m = e.methods.find((x) => x.id === "aquadetect");
  if (!m) return SHIPPED;
  const delays = e.cases
    .filter((c) => c.kind === "leak" && c.outcomes.aquadetect?.detected && c.outcomes.aquadetect.delay_min !== null)
    .map((c) => c.outcomes.aquadetect.delay_min as number)
    .sort((a, b) => a - b);
  const mid = delays.length ? (delays[(delays.length - 1) >> 1] + delays[delays.length >> 1]) / 2 : null;
  return { found: m.detection.tp, leaks: e.composition.leak, cases: e.n_cases, pinned: m.localization.pipe_accuracy, delay: mid };
}

function useHeadline(): Headline {
  const [h, setH] = useState(SHIPPED);
  useEffect(() => {
    let alive = true;
    api
      .evaluation()
      .then((e) => alive && setH(headlineOf(e)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return h;
}

function Who({ role }: { role: keyof typeof ROLE_NAME }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-semibold text-ink">
      <RoleMark role={role} />
      {ROLE_NAME[role]}
    </span>
  );
}

export default function WorkflowWorkspace() {
  const live = useAqx((s) => s.events);
  const sim = useAqx((s) => s.sim);
  const incident = useAqx((s) => s.incident);
  const reduced = useReducedMotion();
  const headline = useHeadline();

  const [example, setExample] = useState<WorkflowEvent[]>([]);
  useEffect(() => {
    let alive = true;
    void loadExample().then((evs) => alive && setExample(evs));
    return () => {
      alive = false;
    };
  }, []);

  // The live incident when there is one; otherwise the recorded run, playing in a loop.
  const hasLive = live.length > 0;
  const running = hasLive && !!sim?.phase && OPEN_PHASES.includes(sim.phase);
  const [replaying, setReplaying] = useState(false);
  const source = hasLive ? live : example;
  const looping = !hasLive;
  // The recorded loop stays still for a visitor who has asked for less motion. Replay is a button
  // they pressed, so it plays either way.
  const playing = source.length > 0 && (replaying || (looping && !reduced));
  const [cursor, setCursor] = useState(0);
  const [speed, setSpeed] = useState<Speed>("1");
  const at = Math.min(cursor, source.length);

  useEffect(() => {
    if (!playing) return;
    const delay = (at === 0 ? 1800 : beat(source[at - 1], source[at])) / Number(speed);
    const t = setTimeout(() => {
      if (at < source.length) setCursor(at + 1);
      else if (looping) setCursor(0);
      else setReplaying(false);
    }, delay);
    return () => clearTimeout(t);
  }, [playing, at, source, looping, speed]);

  const shown = useMemo(() => (playing ? source.slice(0, at) : source), [playing, source, at]);
  const story = useMemo(() => foldStory(shown), [shown]);

  const replay = () => {
    setCursor(0);
    setReplaying(true);
  };

  return (
    <div className="relative isolate min-h-dvh bg-bg-2 px-3 pb-12 pt-[calc(var(--nav-h)+20px)] text-fg sm:px-6">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-[12%] -top-[24%] h-[75%] w-[55%] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.14),transparent)]" />
      </div>

      <article className="panel mx-auto max-w-[1180px] px-5 pb-8 pt-6 sm:px-10 sm:pt-7">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1.5 border-b border-ink/75 pb-3">
          <h1 className="text-[20px] font-semibold leading-tight tracking-[-0.02em]">How an incident runs</h1>
          <div className="flex min-h-7 flex-wrap items-center gap-3 text-[13px] text-ink-2">
            {playing && <Segmented label="Playback speed" value={speed} onChange={setSpeed} options={SPEEDS} className="w-[138px]" />}
            {running && !replaying ? (
              <span className="flex items-center gap-2 font-medium text-ink">
                <span aria-hidden className="size-2 animate-pulse-soft rounded-full bg-[#22c55e]" />
                Live · {phaseLabel(sim?.phase, incident?.verification)}
              </span>
            ) : (
              <span>{looping ? "A recorded run, playing in a loop" : replaying ? "Replaying the last incident" : "The last incident"}</span>
            )}
            {hasLive && !running && (
              <button
                type="button"
                onClick={replaying ? () => setReplaying(false) : replay}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line-strong bg-white px-3 text-[12.5px] font-medium text-ink transition-colors duration-200 hover:border-ink/40"
              >
                {replaying ? <Square aria-hidden className="size-3" /> : <RotateCcw aria-hidden className="size-3.5" />}
                {replaying ? "Stop" : "Replay"}
              </button>
            )}
          </div>
        </header>

        {/* who is talking to whom right now, and what they said */}
        <p data-story className="mt-4 flex h-6 min-w-0 items-center gap-2 text-[14px]">
          <Who role={story.from} />
          {story.to && (
            <>
              <span aria-hidden className="text-ink-3">
                →
              </span>
              <span className="sr-only">to</span>
              <Who role={story.to} />
            </>
          )}
          <span className="ml-2 min-w-0 truncate text-ink">{prose(story.message)}</span>
        </p>

        <div className="mt-7">
          <RunDiagram story={story} live={running} />
        </div>

        <CallLog events={shown} />

        <ul className="mt-7 grid gap-6 border-t border-line-strong pt-6 sm:grid-cols-3" aria-label="Results in simulated tests">
          <li>
            <p className="text-[20px] font-semibold tabular-nums tracking-[-0.02em] text-ink">
              {headline.found} of {headline.leaks}
            </p>
            <p className={cn("mt-1 text-[13px] leading-snug text-ink-2")}>
              hidden leaks caught in {headline.cases} simulated tests
              {headline.pinned === 1 ? ", each traced to the right pipe" : headline.pinned !== null ? `, ${Math.round(headline.pinned * 100)}% traced to the right pipe` : ""}
            </p>
          </li>
          {headline.delay !== null && (
            <li>
              <p className="text-[20px] font-semibold tabular-nums tracking-[-0.02em] text-ink">{Math.round(headline.delay)} min</p>
              <p className="mt-1 text-[13px] leading-snug text-ink-2">typical time from a hidden leak to the alarm</p>
            </li>
          )}
          <li>
            <p className="text-[20px] font-semibold tracking-[-0.02em] text-ink">You decide</p>
            <p className="mt-1 text-[13px] leading-snug text-ink-2">every action waits for your approval; valves move in the digital twin only</p>
          </li>
        </ul>
      </article>
    </div>
  );
}
