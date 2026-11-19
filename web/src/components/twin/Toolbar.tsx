"use client";

import { ChevronDown, Droplets, Map as MapIcon, Pause, Play, RotateCcw, ScanEye } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/Button";
import { cn, phaseLabel } from "@/lib/format";
import { useAqx, useTwinUi } from "@/lib/store";
import type { ScenarioId } from "@/lib/types";

/** A run can be pinned for rehearsal with /twin?seed=7: the same seed gives the same hidden event. */
function pinnedSeed(): number | undefined {
  const raw = new URLSearchParams(window.location.search).get("seed");
  const n = raw === null || raw === "" ? Number.NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function Tool({
  children,
  onClick,
  disabled,
  busy,
  primary,
  label,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  primary?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-medium transition-[background-color,border-color,filter,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45",
        primary
          ? "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_4px_12px_-4px_rgb(37_99_235/0.6),inset_0_1px_0_rgb(255_255_255/0.22)] hover:brightness-110"
          : "border border-line bg-panel/70 shadow-[inset_0_1px_0_rgb(255_255_255/0.85)] hover:border-brand-300 hover:bg-brand-50/70",
        className,
      )}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-line" />;

/**
 * Every control of the twin in one slim bar along the top: the scenario, start and stop, speed, the
 * hidden event, X-ray and the map approach.
 */
export function Toolbar({ onReplayIntro }: { onReplayIntro: () => void }) {
  const conn = useAqx((s) => s.conn);
  const sim = useAqx((s) => s.sim);
  const incident = useAqx((s) => s.incident);
  const scenarios = useAqx((s) => s.scenarios);
  const pending = useAqx((s) => s.pending);
  const error = useAqx((s) => s.error);
  const { start, pause, resume, reset, inject, setSpeed, clearError } = useAqx.getState();
  const xray = useTwinUi((s) => s.xray);
  const setXray = useTwinUi((s) => s.setXray);
  const [picked, setPicked] = useState<ScenarioId | null>(null);
  // While a run is active the backend's scenario is the truth; otherwise it is the operator's choice.
  const scenario: ScenarioId = (sim?.running ? sim.scenario : null) ?? picked ?? sim?.scenario ?? "hidden_leak";

  const online = conn === "online";
  const running = !!sim?.running;
  const active = scenarios.find((s) => s.id === scenario);
  const canInject = online && running && !sim?.paused && !sim?.fault_injected && sim?.phase === "monitoring";
  const phase = sim?.phase ?? "idle";
  // the state at a glance: grey at rest, blue while the building runs normally, amber while an
  // incident is being handled, green once it is resolved, red when a fix did not hold
  const dot = !online
    ? conn === "connecting"
      ? "animate-pulse-soft bg-fg-3"
      : "bg-fault"
    : phase === "idle"
      ? "bg-fg-3"
      : phase === "monitoring"
        ? "animate-pulse-soft bg-brand-500"
        : phase === "resolved" || phase === "closed_no_action"
          ? "bg-[#22c55e]"
          : phase === "not_resolved"
            ? "bg-fault"
            : "animate-pulse-soft bg-[#f2a04a]";
  const speed = String(sim?.speed ?? 1);

  return (
    <div className="pointer-events-auto flex flex-col items-center gap-2">
      <div
        role="toolbar"
        aria-label="Simulation controls"
        className="panel flex max-w-full flex-wrap items-center justify-center gap-1.5 !rounded-2xl px-2 py-1.5 text-fg"
      >
        <span className="ml-0.5 inline-flex h-8 shrink-0 items-center gap-2 rounded-[9px] border border-line bg-panel/70 pl-2.5 pr-3 text-[12.5px] font-medium shadow-[inset_0_1px_0_rgb(255_255_255/0.85)]">
          <span aria-hidden className={cn("size-2 rounded-full ring-2 ring-white", dot)} />
          {online ? phaseLabel(phase, incident?.verification) : conn === "connecting" ? "Connecting" : "Offline"}
        </span>

        <label htmlFor="scenario" className="sr-only">
          Scenario
        </label>
        <div className="relative shrink-0" title={active?.summary}>
          <select
            id="scenario"
            value={scenario}
            disabled={!online || running}
            onChange={(e) => setPicked(e.target.value as ScenarioId)}
            className="h-8 w-[156px] appearance-none rounded-[9px] border border-line bg-panel/70 pl-2.5 pr-7 text-[12.5px] font-medium text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.85)] transition-colors hover:border-brand-300 disabled:opacity-60"
          >
            {scenarios.length === 0 && <option value="hidden_leak">Hidden leak</option>}
            {scenarios.map((s) => (
              <option key={s.id} value={s.id} className="bg-panel text-fg">
                {s.title}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-2 size-4 text-fg-2" aria-hidden />
        </div>

        {!running ? (
          <Tool primary label="Start simulation" disabled={!online} busy={pending === "start"} onClick={() => start(scenario, pinnedSeed())}>
            <Play className="size-3.5" aria-hidden />
            Start
          </Tool>
        ) : (
          <>
            <Tool
              label={sim?.paused ? "Resume" : "Pause"}
              busy={pending === "pause" || pending === "resume"}
              onClick={() => (sim?.paused ? resume() : pause())}
            >
              {sim?.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
            </Tool>
            <Tool label="Reset simulation" busy={pending === "reset"} onClick={() => reset()}>
              <RotateCcw className="size-3.5" aria-hidden />
            </Tool>
            <div role="radiogroup" aria-label="Simulation speed" className="flex h-8 shrink-0 gap-0.5 rounded-[9px] bg-fg/[0.06] p-0.5">
              {["1", "2", "4"].map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={speed === v}
                  onClick={() => setSpeed(Number(v))}
                  className={cn(
                    "num w-8 rounded-[7px] text-[12px] transition-[background-color,color,box-shadow] duration-200",
                    speed === v ? "bg-panel text-fg shadow-[0_1px_3px_rgb(15_27_45/0.2)]" : "text-fg-2 hover:text-fg",
                  )}
                >
                  {v}×
                </button>
              ))}
            </div>
          </>
        )}

        <Tool primary={canInject} disabled={!canInject} busy={pending === "inject"} onClick={() => inject()}>
          <Droplets className="size-3.5" aria-hidden />
          {scenario === "false_alarm" ? "Inject hidden event" : "Inject hidden leak"}
        </Tool>

        <Divider />

        <button
          type="button"
          role="switch"
          aria-checked={xray}
          onClick={() => setXray(!xray)}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-[background-color,border-color,color] duration-200",
            xray
              ? "border-transparent bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_4px_12px_-4px_rgb(37_99_235/0.6),inset_0_1px_0_rgb(255_255_255/0.22)]"
              : "border-line bg-panel/70 shadow-[inset_0_1px_0_rgb(255_255_255/0.85)] hover:border-brand-300 hover:bg-brand-50/70",
          )}
        >
          <ScanEye className="size-3.5" aria-hidden />
          X-ray
        </button>
        <Tool label="Replay map approach" onClick={onReplayIntro}>
          <MapIcon className="size-3.5" aria-hidden />
        </Tool>
        {running && sim && (
          <span
            className="num mx-0.5 inline-flex h-6 shrink-0 items-center rounded-full bg-fg/[0.05] px-2 text-[11px] text-fg-2"
            title="Start the same scenario with ?seed= in the address bar to repeat this run exactly."
          >
            seed {sim.seed}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="panel flex max-w-[520px] items-start gap-3 !rounded-xl px-3 py-2 text-[12px] text-fault">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={clearError} className="underline underline-offset-2">
            Dismiss
          </button>
        </p>
      )}
    </div>
  );
}
