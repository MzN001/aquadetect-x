"use client";

import { ChevronDown, Droplets, Pause, Play, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Check, Chip, Segmented, Switch } from "@/components/ui/Controls";
import { cn, phaseLabel } from "@/lib/format";
import { useAqx, useTwinUi } from "@/lib/store";
import type { ScenarioId } from "@/lib/types";

function Group({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("border-t border-line px-4 py-4", className)}>
      <h2 className="eyebrow mb-3">{title}</h2>
      {children}
    </section>
  );
}

/** A run can be pinned for rehearsal with /twin?seed=7: the same seed gives the same hidden event. */
function pinnedSeed(): number | undefined {
  const raw = new URLSearchParams(window.location.search).get("seed");
  const n = raw === null || raw === "" ? Number.NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

export function ControlRail({ onReplayIntro }: { onReplayIntro: () => void }) {
  const conn = useAqx((s) => s.conn);
  const sim = useAqx((s) => s.sim);
  const incident = useAqx((s) => s.incident);
  const scenarios = useAqx((s) => s.scenarios);
  const network = useAqx((s) => s.network);
  const pending = useAqx((s) => s.pending);
  const error = useAqx((s) => s.error);
  const { start, pause, resume, reset, inject, setSpeed, clearError } = useAqx.getState();
  const ui = useTwinUi();
  const [picked, setPicked] = useState<ScenarioId | null>(null);
  const [open, setOpen] = useState(true);
  // While a run is active the backend's scenario is the truth; otherwise it is the operator's choice.
  const scenario: ScenarioId = (sim?.running ? sim.scenario : null) ?? picked ?? sim?.scenario ?? "hidden_leak";

  const online = conn === "online";
  const running = !!sim?.running;
  const active = scenarios.find((s) => s.id === scenario);
  const canInject = online && running && !sim?.paused && !sim?.fault_injected && sim?.phase === "monitoring";
  const phase = sim?.phase ?? "idle";
  const tone = phase === "monitoring" ? "water" : phase === "resolved" ? "ok" : phase === "idle" ? "plain" : "warn";

  return (
    <aside className="panel pointer-events-auto flex max-h-full w-[284px] flex-col text-fg" aria-label="Simulation controls">
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em]"
        >
          <ChevronDown className={cn("size-4 transition-transform duration-200", !open && "-rotate-90")} aria-hidden />
          Simulation
        </button>
        <Chip tone={tone}>{phaseLabel(phase, incident?.verification)}</Chip>
      </header>

      {open && (
        <div className="scroll-quiet min-h-0 overflow-y-auto">
          {!online && (
            <p className="border-t border-line px-4 py-3 text-[12.5px] leading-relaxed text-fg-2" role="status">
              {conn === "connecting" ? "Connecting to the simulation backend…" : "The simulation backend is offline. Start it from the backend folder to run scenarios; the model stays explorable."}
            </p>
          )}

          <Group title="Scenario">
            <label htmlFor="scenario" className="sr-only">
              Scenario
            </label>
            <div className="relative">
              <select
                id="scenario"
                value={scenario}
                disabled={!online || running}
                onChange={(e) => setPicked(e.target.value as ScenarioId)}
                className="h-9 w-full appearance-none border border-line-strong bg-transparent pl-3 pr-8 text-[13px] font-medium text-fg disabled:opacity-50"
              >
                {scenarios.length === 0 && <option value="hidden_leak">Hidden Leak</option>}
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id} className="bg-panel text-fg">
                    {s.title}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 size-4 text-fg-2" aria-hidden />
            </div>
            {active && <p className="mt-2.5 text-[12.5px] leading-relaxed text-fg-2">{active.summary}</p>}
            {running && sim && (
              <p className="num mt-1.5 text-[11px] text-fg-2" title="Start the same scenario with ?seed= in the address bar to repeat this run exactly.">
                seed {sim.seed}
              </p>
            )}

            <div className="mt-4 flex gap-2">
              {!running ? (
                <Button size="sm" className="flex-1" disabled={!online} loading={pending === "start"} onClick={() => start(scenario, pinnedSeed())}>
                  <Play className="size-3.5" aria-hidden />
                  Start simulation
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    loading={pending === "pause" || pending === "resume"}
                    onClick={() => (sim?.paused ? resume() : pause())}
                  >
                    {sim?.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
                    {sim?.paused ? "Resume" : "Pause"}
                  </Button>
                  <Button size="sm" variant="outline" loading={pending === "reset"} onClick={() => reset()} aria-label="Reset simulation">
                    <RotateCcw className="size-3.5" aria-hidden />
                    Reset
                  </Button>
                </>
              )}
            </div>

            {running && (
              <Segmented
                className="mt-2"
                label="Simulation speed"
                value={String(sim?.speed ?? 1)}
                onChange={(v) => setSpeed(Number(v))}
                options={[
                  { value: "1", label: "1×" },
                  { value: "2", label: "2×" },
                  { value: "4", label: "4×" },
                ]}
              />
            )}

            <Button
              size="sm"
              variant={canInject ? "primary" : "outline"}
              className="mt-2 w-full"
              disabled={!canInject}
              loading={pending === "inject"}
              onClick={() => inject()}
            >
              <Droplets className="size-3.5" aria-hidden />
              {scenario === "false_alarm" ? "Inject hidden event" : "Inject hidden leak"}
            </Button>
            <p className="mt-2 text-[11.5px] leading-relaxed text-fg-2" aria-live="polite">
              {sim?.fault_injected
                ? "A hidden event is active. Its location stays hidden until you reveal it."
                : running
                  ? "The backend picks the location and size. Neither you nor the agents are told."
                  : "Start the simulation, then inject a hidden event."}
            </p>
            {error && (
              <p role="alert" className="mt-2 flex items-start justify-between gap-2 border border-fault/50 px-2.5 py-2 text-[12px] text-fault">
                {error}
                <button type="button" onClick={clearError} className="underline underline-offset-2">
                  Dismiss
                </button>
              </p>
            )}
          </Group>

          <Group title="View">
            <Segmented
              label="Light"
              value={ui.mood}
              onChange={ui.setMood}
              options={[
                { value: "day", label: "Day" },
                { value: "dusk", label: "Dusk" },
              ]}
            />
            <div className="mt-3">
              <Switch checked={ui.follow} onChange={ui.setFollow} label="Follow the incident" hint="Opens the walls and flies to where the agents are looking" />
            </div>
            <div className="mt-3">
              <Switch checked={ui.xray} onChange={ui.setXray} label="X-ray" hint="Open the facade and show the network" />
            </div>
            <div className={cn("mt-3 transition-opacity", !ui.xray && "pointer-events-none opacity-40")} aria-disabled={!ui.xray}>
              <Segmented
                label="Colour pipes by"
                value={ui.colorMode}
                onChange={ui.setColorMode}
                options={[
                  { value: "pressure", label: "Pressure" },
                  { value: "flow", label: "Flow" },
                ]}
              />
              <div className="mt-2">
                <div className="h-1.5 w-full bg-[linear-gradient(to_right,#1d4c66,#1f84ad,#4cc0e6,#c4f0fc)]" aria-hidden />
                <div className="num mt-1 flex justify-between text-[10.5px] text-fg-2">
                  <span>0</span>
                  <span>
                    {ui.colorMode === "pressure"
                      ? `${network?.hydraulics.constraints.max_pressure_m ?? 80} m head`
                      : "0.6 m/s"}
                  </span>
                </div>
              </div>
              <div className="mt-3">
                <Check
                  checked={ui.layers.valves}
                  onChange={() => ui.toggleLayer("valves")}
                  label="Valves"
                  glyph={<span className="size-2 rotate-45 bg-current opacity-70" />}
                />
                <Check
                  checked={ui.layers.sensors}
                  onChange={() => ui.toggleLayer("sensors")}
                  label="Sensors"
                  glyph={<span className="size-2.5 rounded-full bg-current" />}
                />
                <Check
                  checked={ui.layers.points}
                  onChange={() => ui.toggleLayer("points")}
                  label="Test points"
                  glyph={<span className="size-1.5 rounded-full bg-current opacity-50" />}
                />
                <Check checked={ui.layers.context} onChange={() => ui.toggleLayer("context")} label="City blocks" />
              </div>
              <p className="mt-2 flex items-center gap-2 text-[11.5px] leading-snug text-fg-2">
                <span aria-hidden className="size-2 shrink-0 bg-current opacity-70" />
                Squares are fixture groups. Pipes are drawn thicker than scale.
              </p>
            </div>
          </Group>

          {network && (
            <Group title="Levels">
              <div className="grid grid-cols-4 gap-1" role="group" aria-label="Focus a level">
                {[...network.levels].reverse().map((lv) => {
                  const on = ui.level === lv.id;
                  return (
                    <button
                      key={lv.id}
                      type="button"
                      aria-pressed={on}
                      title={`${lv.name}: ${lv.use}${lv.documented ? " (published)" : " (assumed)"}`}
                      onClick={() => {
                        if (!ui.xray) ui.setXray(true);
                        ui.setLevel(on ? null : lv.id);
                      }}
                      className={cn(
                        "num h-7 border text-[11px] transition-colors duration-150",
                        on ? "border-fg bg-invert text-on-invert" : "border-line text-fg-2 hover:border-fg-2 hover:text-fg",
                      )}
                    >
                      {lv.id}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => ui.setLevel(null)}
                  className="text-[12px] text-fg-2 underline-offset-2 hover:text-fg hover:underline"
                >
                  Whole building
                </button>
                <button
                  type="button"
                  onClick={onReplayIntro}
                  className="text-[12px] text-fg-2 underline-offset-2 hover:text-fg hover:underline"
                >
                  Replay map approach
                </button>
              </div>
            </Group>
          )}
        </div>
      )}
    </aside>
  );
}
