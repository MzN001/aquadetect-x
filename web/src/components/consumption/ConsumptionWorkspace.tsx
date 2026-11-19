"use client";

import { Activity, ArrowRight, Banknote, Droplets, Gauge, Leaf, Zap, type LucideIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { LinkButton } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Controls";
import { ABU_DHABI, IMPACT_SOURCES } from "@/lib/impact";
import { cn, num, phaseLabel, signed } from "@/lib/format";
import { useAqx } from "@/lib/store";
import { demandModel, metered, type Tower } from "@/lib/usage";

const TOWER_NAME: Record<Tower, string> = { B: "Tower B · campus", A: "Tower A" };

function Panel({ title, note, aside, className, children }: { title: string; note?: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn("panel p-5", className)}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
          {note && <p className="mt-0.5 text-[12px] leading-snug text-fg-2">{note}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Kpi({ icon: Icon, label, value, unit, note, tone }: { icon: LucideIcon; label: string; value: string; unit: string; note?: ReactNode; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border border-white/80 bg-white/75 p-4 shadow-[0_14px_32px_-22px_rgb(29_78_216/0.6)] backdrop-blur-md">
      <p className={cn("eyebrow flex items-center gap-1.5", tone === "warn" ? "!text-warn" : "!text-brand-700")}>
        <Icon className="size-3.5" aria-hidden />
        {label}
      </p>
      <p className="mt-2.5 flex items-baseline gap-1.5">
        <span className="num text-[26px] font-medium leading-none tracking-[-0.02em] text-ink">{value}</span>
        <span className="text-[12px] text-fg-2">{unit}</span>
      </p>
      {note && <p className="mt-2 text-[12px] leading-snug text-fg-2">{note}</p>}
    </div>
  );
}

/** A tidy step for gridlines: 1, 2 or 5 times a power of ten. */
function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-6)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function HourlyChart({ expected, measured, nowHour }: { expected: number[]; measured: (number | null)[]; nowHour: number | null }) {
  const top = Math.max(...expected, ...measured.map((v) => v ?? 0), 0.1) * 1.12;
  const step = niceStep(top / 5);
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const busiest = expected.indexOf(Math.max(...expected));
  const metered = measured.reduce<number>((a, v) => a + (v ?? 0), 0);
  const summary = `Water use by hour of the day. ${
    metered > 0 ? `${num(metered, 1)} m³ metered so far today. ` : "No metered hours yet today. "
  }The model expects the most, ${num(expected[busiest], 1)} m³, at ${busiest}:00.`;
  return (
    <figure>
      <div role="img" aria-label={summary} className="relative h-60 pl-9 lg:h-[330px]">
        {ticks.map((v) => (
          <div key={v} aria-hidden className="absolute inset-x-0 left-9 border-t border-line" style={{ bottom: `${(v / top) * 100}%` }}>
            <span className="num absolute -left-9 top-0 w-7 -translate-y-1/2 text-right text-[10.5px] text-fg-2">{num(v, step < 1 ? 1 : 0)}</span>
          </div>
        ))}
        <div aria-hidden className="absolute inset-y-0 left-9 right-0 grid grid-cols-24 items-end gap-[3px]">
          {expected.map((e, h) => {
            const m = measured[h];
            const now = h === nowHour;
            return (
              <div key={h} className="relative h-full">
                <div className="absolute inset-x-0 bottom-0 rounded-t-[5px] bg-brand-100" style={{ height: `${(e / top) * 100}%` }} />
                {m !== null && (
                  <div
                    className={cn(
                      "absolute inset-x-[16%] bottom-0 rounded-t-[5px] bg-gradient-to-t shadow-[0_6px_14px_-8px_rgb(29_78_216/0.7)] transition-[height] duration-500 ease-out",
                      now ? "from-[#0891b2] to-[#22d3ee]" : "from-brand-700 to-brand-500",
                    )}
                    style={{ height: `${Math.max((m / top) * 100, 1.5)}%` }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div aria-hidden className="ml-9 mt-2 grid grid-cols-24 gap-[3px]">
        {expected.map((_, h) => (
          <span key={h} className="num text-center text-[10.5px] text-fg-2">
            {h % 3 === 0 ? `${String(h).padStart(2, "0")}` : ""}
          </span>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-fg-2">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-gradient-to-t from-brand-700 to-brand-500" />
          Metered (main meter)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-gradient-to-t from-[#0891b2] to-[#22d3ee]" />
          This hour, so far
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-brand-100" />
          Expected by the model
        </span>
        <span className="ml-auto">m³ per hour · hour of day</span>
      </figcaption>
    </figure>
  );
}

export default function ConsumptionWorkspace() {
  const network = useAqx((s) => s.network);
  const history = useAqx((s) => s.history);
  const twin = useAqx((s) => s.twin);
  const sim = useAqx((s) => s.sim);
  const incident = useAqx((s) => s.incident);
  const conn = useAqx((s) => s.conn);

  const model = useMemo(() => (network ? demandModel(network) : null), [network]);
  const meter = useMemo(() => metered(history), [history]);
  const risers = useMemo(
    () => (network ? network.sensors.filter((s) => s.mode === "telemetry" && s.id.startsWith("FT-R")) : []),
    [network],
  );

  const running = !!sim?.running;
  const paused = !!sim && !sim.running && sim.phase !== "idle";
  const live = !!meter && meter.ticks > 0;
  const nowHour = live && twin ? Math.min(23, Math.floor((twin.sim_time_min - meter.dayStart) / 60)) : null;
  const pumpKwh = twin?.totals.energy_kwh_today ?? 0;
  const water = live ? meter.m3 : (model?.dayM3 ?? 0);
  const kwh = water * ABU_DHABI.desalKwhPerM3 + (live ? pumpKwh : 0);
  const aed = water * ABU_DHABI.waterAedPerM3 + (live ? pumpKwh * ABU_DHABI.powerAedPerKwh : 0);
  const vsModel = live && meter.expectedM3 > 0 ? meter.m3 / meter.expectedM3 - 1 : null;
  const alarm = !!twin?.detector.alarm;
  const excess = live ? meter.lastHourExcessM3 : null;

  const towerSplit = useMemo(() => {
    if (!meter) return null;
    const by = { B: 0, A: 0 };
    for (const s of risers) by[/^FT-R[CD]$/.test(s.id) ? "A" : "B"] += meter.risers[s.id]?.m3 ?? 0;
    const total = by.A + by.B;
    return total > 0 ? { ...by, total } : null;
  }, [meter, risers]);

  const levelMax = model ? Math.max(...model.byLevel.map((l) => l.A + l.B)) : 1;
  const useMax = model ? Math.max(...model.byUse.map((u) => u.m3)) : 1;
  const top = model ? [...model.groups].sort((a, b) => b.dayM3 - a.dayM3).slice(0, 6) : [];

  return (
    <div className="relative isolate min-h-svh bg-bg-2 pb-16 pt-[calc(var(--nav-h)+28px)] text-fg">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-[10%] -top-[10%] h-[60vh] w-[50vw] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.22),transparent)]" />
        <div className="absolute -right-[8%] top-[30%] h-[60vh] w-[45vw] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.14),transparent)]" />
        <div className="absolute inset-0 bg-[radial-gradient(rgb(15_27_45/0.06)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_50%_20%,black_25%,transparent_75%)]" />
      </div>

      <div className="mx-auto max-w-[1400px] px-4 md:px-8">
        <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-[60ch]">
            <p className="eyebrow flex items-center gap-2 !text-brand-700">
              <span aria-hidden className="size-1.5 rounded-full bg-gradient-to-b from-brand-400 to-brand-700" />
              Consumption and monitoring
            </p>
            <h1 className="mt-3 text-[clamp(1.9rem,3.6vw,2.9rem)] font-medium leading-[1.04] tracking-[-0.035em]">
              Where the water goes,{" "}
              <span className="bg-gradient-to-r from-brand-700 via-brand-500 to-[#06b6d4] bg-clip-text text-transparent">hour by hour.</span>
            </h1>
            <p className="mt-3 text-[14.5px] leading-relaxed text-fg-2">
              The main meter and the four riser meters, read every five simulated minutes, against what the twin&rsquo;s
              demand model expects. In Abu Dhabi every cubic metre is desalinated, so each one also costs energy.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-white/80 px-3.5 py-1.5 shadow-[0_8px_22px_-16px_rgb(15_27_45/0.45)] backdrop-blur">
              <span
                aria-hidden
                className={cn("size-2 rounded-full", alarm ? "animate-pulse-soft bg-fault" : running ? "animate-pulse-soft bg-[#22c55e]" : "bg-fg-3")}
              />
              <span className="num text-[12.5px] text-ink">{twin?.clock ?? "—"}</span>
              <span className="text-[12.5px] text-fg-2">
                · {conn !== "online" ? "Simulation offline" : running ? phaseLabel(sim?.phase, incident?.verification) : paused ? "Paused" : "Not running"}
              </span>
            </p>
            <LinkButton href="/twin" size="sm" variant={running ? "outline" : "primary"}>
              {running ? "Open the Digital Twin" : "Start a run in the twin"}
              <ArrowRight className="size-3.5" aria-hidden />
            </LinkButton>
          </div>
        </header>

        {/* the day in five numbers */}
        <div className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Kpi
            icon={Droplets}
            label={live ? "Water today" : "A typical day"}
            value={num(water, 1)}
            unit="m³"
            note={
              live && vsModel !== null ? (
                <>
                  <span className={cn("num font-medium", Math.abs(vsModel) > 0.05 ? "text-warn" : "text-ok")}>{signed(vsModel * 100, 1)}%</span> against the
                  model&rsquo;s {num(meter!.expectedM3, 1)} m³
                </>
              ) : (
                "Expected by the demand model, both towers"
              )
            }
          />
          <Kpi
            icon={Gauge}
            label="Flow now"
            value={twin && live ? num(twin.totals.inflow_lps, 2) : "—"}
            unit="L/s"
            note={twin && live ? `Model expects ${num(twin.totals.expected_inflow_lps, 2)} L/s` : "Shown while a run is going"}
          />
          <Kpi
            icon={Zap}
            label="Energy"
            value={num(kwh, 0)}
            unit="kWh"
            note={live ? `${num(ABU_DHABI.desalKwhPerM3, 0)} kWh per m³ to desalinate, plus ${num(pumpKwh, 1)} kWh of pumping` : `${num(ABU_DHABI.desalKwhPerM3, 0)} kWh per m³ to desalinate and deliver`}
          />
          <Kpi icon={Banknote} label="Cost" value={num(aed, 0)} unit="AED" note={`AED ${num(ABU_DHABI.waterAedPerM3, 2)} per m³ and ${num(ABU_DHABI.powerAedPerKwh * 100, 0)} fils per kWh (ADDC)`} />
          <Kpi
            icon={alarm ? Activity : Leaf}
            tone={alarm ? "warn" : undefined}
            label={alarm ? "Unexplained, last hour" : "CO₂"}
            value={alarm ? signed(excess ?? 0, 2) : num(kwh * ABU_DHABI.gridKgCo2PerKwh, 0)}
            unit={alarm ? "m³" : "kg"}
            note={alarm ? "More than the model explains: the leak detector is in alarm" : `${num(ABU_DHABI.gridKgCo2PerKwh, 2)} kg per kWh on the Abu Dhabi grid`}
          />
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Panel
            className="lg:col-span-2"
            title="Today, hour by hour"
            note={live ? "Metered use against the model's expectation for each hour." : "What the model expects on a weekday. Start a run to see the meters fill it in."}
          >
            {model && <HourlyChart expected={model.hourly} measured={meter?.hourly ?? new Array(24).fill(null)} nowHour={nowHour} />}
            {model && (
              <dl className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
                {(
                  [
                    ["Busiest hour, expected", `${String(model.hourly.indexOf(Math.max(...model.hourly))).padStart(2, "0")}:00`, `${num(Math.max(...model.hourly), 1)} m³`],
                    ["A whole day, expected", num(model.dayM3, 1), "m³"],
                    ["Metered so far today", live ? num(meter!.m3, 1) : "—", live ? `m³ · ${num((meter!.m3 / model.dayM3) * 100, 0)}% of the day` : "m³"],
                    ["Unexplained, last hour", live ? signed(meter!.lastHourExcessM3, 2) : "—", "m³ beyond the model"],
                  ] as const
                ).map(([k, v, u]) => (
                  // the value sits above its label on screen; in the markup the label still comes first
                  <div key={k} className="flex flex-col-reverse justify-end gap-1 rounded-xl border border-line bg-white/70 px-3 py-2.5">
                    <dt className="text-[11.5px] leading-tight text-fg-2">{k}</dt>
                    <dd className="flex items-baseline gap-1.5">
                      <span className="num text-[19px] font-medium leading-none tracking-[-0.02em] text-ink">{v}</span>
                      <span className="text-[11.5px] text-fg-2">{u}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>

          <Panel
            title="Riser meters"
            note="Each riser feeds one side of one tower, so these say where the water goes up."
            aside={
              <Chip tone={alarm ? "fault" : live ? "ok" : "plain"}>{alarm ? "Leak alarm" : live ? "In control" : "Idle"}</Chip>
            }
          >
            {towerSplit && (
              <div className="mb-4">
                <div className="flex h-2.5 overflow-hidden rounded-full bg-fg/[0.06]" aria-hidden>
                  <div className="bg-gradient-to-r from-brand-700 to-brand-500" style={{ width: `${(towerSplit.B / towerSplit.total) * 100}%` }} />
                  <div className="bg-brand-300" style={{ width: `${(towerSplit.A / towerSplit.total) * 100}%` }} />
                </div>
                <p className="mt-1.5 flex justify-between text-[12px] text-fg-2">
                  <span>
                    Campus <span className="num text-ink">{num((towerSplit.B / towerSplit.total) * 100, 0)}%</span>
                  </span>
                  <span>
                    Tower A <span className="num text-ink">{num((towerSplit.A / towerSplit.total) * 100, 0)}%</span>
                  </span>
                </p>
              </div>
            )}
            <ul className="space-y-2">
              {risers.map((s) => {
                const r = twin?.telemetry[s.id];
                const today = meter?.risers[s.id];
                const delta = today && today.expectedM3 > 0 ? today.m3 / today.expectedM3 - 1 : null;
                const z = r?.z ?? 0;
                const state = !live || !r ? "plain" : z >= 2 ? "warn" : z <= -2 ? "warn" : "ok";
                const tower: Tower = /^FT-R[CD]$/.test(s.id) ? "A" : "B";
                return (
                  <li key={s.id} className="rounded-xl border border-line bg-white/70 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-semibold">{s.label.replace(/ base flow$/, "").replace(/^Tower A r/, "R")}</p>
                        <p className="text-[11.5px] text-fg-2">{TOWER_NAME[tower]}</p>
                      </div>
                      <Chip tone={state}>{state === "plain" ? "No data" : z >= 2 ? "Above model" : z <= -2 ? "Below model" : "As expected"}</Chip>
                    </div>
                    <dl className="mt-2.5 grid grid-cols-3 gap-2 text-[12px]">
                      <div>
                        <dt className="text-fg-2">Now</dt>
                        <dd className="num mt-0.5 text-ink">{r && live ? `${num(r.value, 3)} L/s` : "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-fg-2">Today</dt>
                        <dd className="num mt-0.5 text-ink">{today && live ? `${num(today.m3, 1)} m³` : "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-fg-2">vs model</dt>
                        <dd className={cn("num mt-0.5", delta !== null && Math.abs(delta) > 0.05 ? "text-warn" : "text-ink")}>
                          {delta !== null && live ? `${signed(delta * 100, 1)}%` : "—"}
                        </dd>
                      </div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Panel title="By floor" note="A day's expected use on each floor, from the demand model.">
            <div className="mb-3 flex gap-4 text-[12px] text-fg-2">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-full bg-gradient-to-r from-brand-700 to-brand-500" />
                Tower B · campus
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-full bg-brand-300" />
                Tower A
              </span>
            </div>
            <ul className="space-y-1.5">
              {model &&
                [...model.byLevel].reverse().map((l) => (
                  <li key={l.level} className="grid grid-cols-[46px_minmax(0,1fr)_64px] items-center gap-2.5">
                    <span className="num text-[11.5px] text-fg-2">{l.level === "ROOF" ? "Roof" : l.level}</span>
                    <span className="flex h-3 overflow-hidden rounded-full bg-fg/[0.05]" aria-hidden>
                      <span className="bg-gradient-to-r from-brand-700 to-brand-500" style={{ width: `${(l.B / levelMax) * 100}%` }} />
                      <span className="bg-brand-300" style={{ width: `${(l.A / levelMax) * 100}%` }} />
                    </span>
                    <span className="num text-right text-[12px] text-ink">{num(l.A + l.B, 1)} m³</span>
                  </li>
                ))}
            </ul>
          </Panel>

          <Panel title="By use" note="What the water is for, a day's expected use.">
            <ul className="space-y-3">
              {model?.byUse.map((u) => (
                <li key={u.category}>
                  <div className="flex items-baseline justify-between gap-2 text-[13px]">
                    <span className="font-medium">{u.label}</span>
                    <span className="num text-[12px] text-fg-2">
                      <span className="text-ink">{num(u.m3, 1)} m³</span> · {num((u.m3 / model.dayM3) * 100, 0)}%
                    </span>
                  </div>
                  <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-fg/[0.05]" aria-hidden>
                    <span className="block h-full rounded-full bg-gradient-to-r from-brand-700 via-brand-500 to-[#06b6d4]" style={{ width: `${(u.m3 / useMax) * 100}%` }} />
                  </span>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Largest users" note="The fixture groups the model expects to draw the most in a day.">
            <ol className="space-y-2">
              {top.map((g, i) => (
                <li key={g.id} className="flex items-center gap-3 rounded-xl border border-line bg-white/70 px-3 py-2.5">
                  <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-50 text-[12px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-100">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{g.label.replace(/, Tower A$/, "")}</span>
                    <span className="block text-[11.5px] text-fg-2">{TOWER_NAME[g.tower]}</span>
                  </span>
                  <span className="num shrink-0 text-[12.5px] text-ink">{num(g.dayM3, 2)} m³</span>
                </li>
              ))}
            </ol>
          </Panel>
        </div>

        <details className="panel group mt-4 px-5 py-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[13px] font-medium">
            How these numbers are made
            <span aria-hidden className="text-fg-2 transition-transform group-open:rotate-90">
              <ArrowRight className="size-4" />
            </span>
          </summary>
          <div className="mt-3 grid gap-4 text-[12.5px] leading-relaxed text-fg-2 md:grid-cols-2">
            <p>
              <span className="font-medium text-ink">Metered.</span> The main inflow and the four riser meters are read every
              five simulated minutes, the same telemetry the leak detector watches. The model&rsquo;s expectation for each tick
              comes from the hydraulic model at that hour&rsquo;s expected demand.
            </p>
            <p>
              <span className="font-medium text-ink">Estimated.</span> The split by floor, use and fixture group comes from
              each group&rsquo;s base demand and the hourly pattern of its use. Sub-meters exist at every group, but reading
              them costs a technician&rsquo;s time, so they are kept for investigations.
            </p>
            <p className="md:col-span-2">
              Factors: {num(ABU_DHABI.desalKwhPerM3, 0)} kWh to desalinate and deliver a cubic metre,{" "}
              {num(ABU_DHABI.gridKgCo2PerKwh, 2)} kg CO₂ per kWh, AED {num(ABU_DHABI.waterAedPerM3, 2)} per m³ and{" "}
              {num(ABU_DHABI.powerAedPerKwh * 100, 0)} fils per kWh. Sources:{" "}
              {IMPACT_SOURCES.map((s, i) => (
                <span key={s.url}>
                  {i > 0 && ", "}
                  <a href={s.url} target="_blank" rel="noreferrer" className="font-medium text-brand-700 underline underline-offset-2">
                    {s.label}
                  </a>
                </span>
              ))}
              . All readings are simulated.
            </p>
          </div>
        </details>
      </div>
    </div>
  );
}
