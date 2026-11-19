"use client";

import {
  Activity,
  AirVent,
  ArrowRight,
  Banknote,
  Coffee,
  Droplets,
  FlaskConical,
  Gauge,
  Hand,
  Leaf,
  ShieldPlus,
  Toilet,
  TrendingDown,
  TrendingUp,
  Utensils,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { LinkButton } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Controls";
import { ABU_DHABI, IMPACT_SOURCES } from "@/lib/impact";
import { cn, num, phaseLabel, signed } from "@/lib/format";
import { useAqx } from "@/lib/store";
import { demandModel, metered, type Tower } from "@/lib/usage";
import { Donut, FloorTowers, HourlyChart, LiquidGauge, Sparkline, useTween } from "./charts";

const TOWER_NAME: Record<Tower, string> = { B: "Tower B · campus", A: "Tower A" };

/** An icon and a colour per use, shared by the donut and the largest users. */
const USE_STYLE: Record<string, { icon: LucideIcon; color: string }> = {
  washroom: { icon: Toilet, color: "#2563eb" },
  pantry: { icon: Coffee, color: "#0891b2" },
  lab: { icon: FlaskConical, color: "#4f46e5" },
  kitchen: { icon: Utensils, color: "#0ea5e9" },
  ablution: { icon: Hand, color: "#0d9488" },
  safety: { icon: ShieldPlus, color: "#7c9cf0" },
  roof: { icon: AirVent, color: "#64748b" },
};
const styleOf = (category: string) => USE_STYLE[category] ?? { icon: Droplets, color: "#64748b" };

/** The last three hours of a riser meter, for its sparkline. */
const SPARK_TICKS = 36;

/** Staggered entrance, so the page assembles rather than pops. */
const rise = (i: number): CSSProperties => ({ animationDelay: `${60 + i * 70}ms` });

function Panel({ title, note, aside, className, style, children }: { title: string; note?: string; aside?: ReactNode; className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <section className={cn("panel animate-rise p-5", className)} style={style}>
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

function Stat({ icon: Icon, label, value, unit, note, tone }: { icon: LucideIcon; label: string; value: string; unit: string; note?: ReactNode; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border border-white/80 bg-white/75 p-3.5 shadow-[0_10px_26px_-20px_rgb(29_78_216/0.65)] backdrop-blur-md">
      <dt className={cn("flex items-center gap-2 text-[12px] font-medium", tone === "warn" ? "text-warn" : "text-fg-2")}>
        <span
          aria-hidden
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-lg",
            tone === "warn" ? "bg-warn/10 text-warn" : "bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100",
          )}
        >
          <Icon className="size-3.5" />
        </span>
        {label}
      </dt>
      <dd className="mt-2">
        <span className="num text-[22px] font-medium leading-none tracking-[-0.02em] text-ink">{value}</span>
        <span className="ml-1 text-[12px] text-fg-2">{unit}</span>
        {note && <span className="mt-1.5 block text-[11.5px] leading-snug text-fg-2">{note}</span>}
      </dd>
    </div>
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
  const nowFrac = live && twin ? Math.min(0.9999, Math.max(0, (twin.sim_time_min - meter.dayStart) / 1440)) : null;
  const pumpKwh = twin?.totals.energy_kwh_today ?? 0;
  const water = live ? meter.m3 : (model?.dayM3 ?? 0);
  const waterShown = useTween(water, 700, live ? "metered" : "model");
  const kwh = water * ABU_DHABI.desalKwhPerM3 + (live ? pumpKwh : 0);
  const aed = water * ABU_DHABI.waterAedPerM3 + (live ? pumpKwh * ABU_DHABI.powerAedPerKwh : 0);
  const vsModel = live && meter.expectedM3 > 0 ? meter.m3 / meter.expectedM3 - 1 : null;
  const alarm = !!twin?.detector.alarm;
  const excess = live ? meter.lastHourExcessM3 : null;
  const gauge = live && model ? meter.m3 / model.dayM3 : 1;

  const towerSplit = useMemo(() => {
    if (!meter) return null;
    const by = { B: 0, A: 0 };
    for (const s of risers) by[/^FT-R[CD]$/.test(s.id) ? "A" : "B"] += meter.risers[s.id]?.m3 ?? 0;
    const total = by.A + by.B;
    return total > 0 ? { ...by, total } : null;
  }, [meter, risers]);

  const top = model ? [...model.groups].sort((a, b) => b.dayM3 - a.dayM3).slice(0, 6) : [];
  const busiest = model ? model.hourly.indexOf(Math.max(...model.hourly)) : 0;
  const meteredToday = meter?.hourly.reduce<number>((a, v) => a + (v ?? 0), 0) ?? 0;
  const summary = model
    ? `Water use by hour of the day. ${meteredToday > 0 ? `${num(meteredToday, 1)} m³ metered so far today. ` : "No metered hours yet today. "}The model expects the most, ${num(model.hourly[busiest], 1)} m³, at ${busiest}:00.`
    : "Water use by hour of the day.";

  return (
    <div className="relative isolate min-h-svh bg-bg-2 pb-16 pt-[calc(var(--nav-h)+28px)] text-fg">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-[10%] -top-[10%] h-[60vh] w-[50vw] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.24),transparent)]" />
        <div className="absolute -right-[8%] top-[22%] h-[60vh] w-[45vw] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.16),transparent)]" />
        <div className="absolute inset-0 bg-[radial-gradient(rgb(15_27_45/0.06)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_50%_18%,black_25%,transparent_72%)]" />
      </div>

      <div className="mx-auto max-w-[1400px] px-4 md:px-8">
        <header className="animate-rise flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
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

        {/* the day at a glance */}
        <section aria-label="Today at a glance" className="panel animate-rise relative mt-8 overflow-hidden p-6 md:p-8" style={rise(1)}>
          <div aria-hidden className="pointer-events-none absolute inset-0">
            <div className="absolute -right-24 -top-32 size-[26rem] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.16),transparent)]" />
            <div className="absolute -bottom-40 left-[28%] size-[30rem] rounded-full bg-[radial-gradient(closest-side,rgb(59_130_246/0.13),transparent)]" />
          </div>
          <div className="relative grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)]">
            <div>
              <p className="eyebrow flex items-center gap-1.5 !text-brand-700">
                <Droplets className="size-3.5" aria-hidden />
                {live ? "Water today" : "A typical day"}
              </p>
              <p className="mt-3 flex items-baseline gap-2">
                <span className="bg-gradient-to-br from-ink via-brand-800 to-brand-600 bg-clip-text text-[clamp(3.2rem,6vw,4.6rem)] font-medium leading-[0.95] tracking-[-0.045em] text-transparent tabular-nums">
                  {num(waterShown, 1)}
                </span>
                <span className="text-[20px] font-medium text-fg-2">m³</span>
              </p>
              <p className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-fg-2">
                {live && vsModel !== null ? (
                  <>
                    <span
                      className={cn(
                        "num inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium",
                        Math.abs(vsModel) > 0.05 ? "bg-warn/10 text-warn" : "bg-ok/10 text-ok",
                      )}
                    >
                      {vsModel >= 0 ? <TrendingUp className="size-3.5" aria-hidden /> : <TrendingDown className="size-3.5" aria-hidden />}
                      {signed(vsModel * 100, 1)}%
                    </span>
                    against the model&rsquo;s {num(meter!.expectedM3, 1)} m³ so far
                  </>
                ) : (
                  "Expected by the demand model, both towers"
                )}
              </p>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <div className="relative drop-shadow-[0_18px_28px_rgb(29_78_216/0.28)]">
                <LiquidGauge fraction={gauge} />
                <span className="absolute inset-0 grid place-items-center">
                  <span className="num rounded-full bg-white/90 px-3 py-1 text-[19px] font-semibold text-ink shadow-[0_6px_16px_-8px_rgb(15_27_45/0.55)]">
                    {num(Math.min(gauge, 9.99) * 100, 0)}%
                  </span>
                </span>
              </div>
              <p className="max-w-[17ch] text-center text-[12px] leading-snug text-fg-2">
                {live ? "of a typical day's water, used so far" : "of a typical day, from the model"}
              </p>
            </div>

            <dl className="grid grid-cols-2 gap-2.5">
              <Stat
                icon={Gauge}
                label="Flow now"
                value={twin && live ? num(twin.totals.inflow_lps, 2) : "—"}
                unit="L/s"
                note={twin && live ? `Model expects ${num(twin.totals.expected_inflow_lps, 2)} L/s` : "Shown while a run is going"}
              />
              <Stat
                icon={Zap}
                label="Energy"
                value={num(kwh, 0)}
                unit="kWh"
                note={live ? `Desalination plus ${num(pumpKwh, 1)} kWh of pumping` : `${num(ABU_DHABI.desalKwhPerM3, 0)} kWh per m³ to desalinate`}
              />
              <Stat icon={Banknote} label="Cost" value={num(aed, 0)} unit="AED" note="ADDC commercial tariff" />
              <Stat
                icon={alarm ? Activity : Leaf}
                tone={alarm ? "warn" : undefined}
                label={alarm ? "Unexplained, last hour" : "CO₂"}
                value={alarm ? signed(excess ?? 0, 2) : num(kwh * ABU_DHABI.gridKgCo2PerKwh, 0)}
                unit={alarm ? "m³" : "kg"}
                note={alarm ? "The leak detector is in alarm" : "On the Abu Dhabi grid"}
              />
            </dl>
          </div>
        </section>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Panel
            className="flex flex-col lg:col-span-2"
            style={rise(2)}
            title="Today, hour by hour"
            note={live ? "Metered use against the model's expectation for each hour. Point at an hour for its numbers." : "What the model expects on a weekday. Start a run to see the meters fill it in."}
          >
            {model && (
              <div className="flex flex-1 flex-col">
                <HourlyChart expected={model.hourly} measured={meter?.hourly ?? new Array(24).fill(null)} nowFrac={nowFrac} summary={summary} />
              </div>
            )}
            {model && (
              <dl className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
                {(
                  [
                    ["Busiest hour, expected", `${String(busiest).padStart(2, "0")}:00`, `${num(model.hourly[busiest], 1)} m³`],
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
            style={rise(3)}
            title="Riser meters"
            note="Each riser feeds one side of one tower, so these say where the water goes up."
            aside={<Chip tone={alarm ? "fault" : live ? "ok" : "plain"}>{alarm ? "Leak alarm" : live ? "In control" : "Idle"}</Chip>}
          >
            {towerSplit && (
              <div className="mb-3.5 flex items-center gap-4 rounded-2xl border border-line bg-white/60 p-3">
                <Donut
                  size={72}
                  thickness={17}
                  parts={[
                    { value: towerSplit.B, color: "#2563eb" },
                    { value: towerSplit.A, color: "#22d3ee" },
                  ]}
                >
                  <span className="num text-[13px] font-semibold text-ink">{num((towerSplit.B / towerSplit.total) * 100, 0)}%</span>
                </Donut>
                <div className="min-w-0 space-y-1 text-[12.5px] text-fg-2">
                  <p className="flex items-center gap-2">
                    <span aria-hidden className="size-2.5 rounded-full bg-[#2563eb]" />
                    Campus <span className="num font-medium text-ink">{num((towerSplit.B / towerSplit.total) * 100, 0)}%</span>
                    <span className="num">· {num(towerSplit.B, 1)} m³</span>
                  </p>
                  <p className="flex items-center gap-2">
                    <span aria-hidden className="size-2.5 rounded-full bg-[#22d3ee]" />
                    Tower A <span className="num font-medium text-ink">{num((towerSplit.A / towerSplit.total) * 100, 0)}%</span>
                    <span className="num">· {num(towerSplit.A, 1)} m³</span>
                  </p>
                </div>
              </div>
            )}
            <ul className="space-y-2">
              {risers.map((s) => {
                const r = twin?.telemetry[s.id];
                const today = meter?.risers[s.id];
                const delta = today && today.expectedM3 > 0 ? today.m3 / today.expectedM3 - 1 : null;
                const z = r?.z ?? 0;
                const state = !live || !r ? "plain" : Math.abs(z) >= 2 ? "warn" : "ok";
                const tower: Tower = /^FT-R[CD]$/.test(s.id) ? "A" : "B";
                const series = history.risers?.[s.id]?.slice(-SPARK_TICKS) ?? [];
                const expected = history.risers_expected?.[s.id]?.slice(-SPARK_TICKS) ?? [];
                return (
                  <li key={s.id} className="rounded-xl border border-line bg-white/75 px-3.5 py-2.5 shadow-[0_1px_2px_rgb(15_27_45/0.04)]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden
                          className={cn(
                            "grid size-8 shrink-0 place-items-center rounded-lg text-[12.5px] font-semibold",
                            tower === "B" ? "bg-gradient-to-b from-brand-600 to-brand-800 text-white" : "bg-[#ecfeff] text-[#0e7490] ring-1 ring-inset ring-[#a5f3fc]",
                          )}
                        >
                          {s.id.slice(-1)}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-semibold">{s.label.replace(/ base flow$/, "").replace(/^Tower A r/, "R")}</p>
                          <p className="text-[11.5px] text-fg-2">{TOWER_NAME[tower]}</p>
                        </div>
                      </div>
                      <Chip tone={state}>{state === "plain" ? "No data" : z >= 2 ? "Above model" : z <= -2 ? "Below model" : "As expected"}</Chip>
                    </div>
                    <Sparkline className="mt-2 h-8" values={live ? series : []} expected={live ? expected : undefined} />
                    <dl className="mt-1.5 grid grid-cols-3 gap-2 text-[12px]">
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
          <Panel style={rise(4)} title="By floor" note="Each slab is one floor of one tower, shaded by a day's expected use.">
            {model && <FloorTowers byLevel={model.byLevel} />}
          </Panel>

          <Panel style={rise(5)} title="By use" note="What the water is for, a day's expected use.">
            {model && (
              <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
                <Donut size={136} thickness={15} parts={model.byUse.map((u) => ({ value: u.m3, color: styleOf(u.category).color }))}>
                  <span>
                    <span className="num block text-[20px] font-semibold leading-none text-ink">{num(model.dayM3, 0)}</span>
                    <span className="mt-1 block text-[11px] text-fg-2">m³ a day</span>
                  </span>
                </Donut>
                <ul className="w-full min-w-0 flex-1 space-y-1.5">
                  {model.byUse.map((u) => {
                    const st = styleOf(u.category);
                    const Icon = st.icon;
                    return (
                      <li key={u.category} className="flex items-center gap-2.5 text-[12.5px]">
                        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md" style={{ background: `${st.color}1f`, color: st.color }}>
                          <Icon className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1 leading-tight">{u.label}</span>
                        <span className="num shrink-0 text-fg-2">
                          <span className="text-ink">{num((u.m3 / model.dayM3) * 100, 0)}%</span> · {num(u.m3, 1)} m³
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </Panel>

          <Panel style={rise(6)} title="Largest users" note="The fixture groups the model expects to draw the most in a day.">
            <ol className="space-y-2">
              {top.map((g, i) => {
                const st = styleOf(g.category);
                const Icon = st.icon;
                return (
                  <li key={g.id} className="flex items-center gap-3 rounded-xl border border-line bg-white/75 px-3 py-2.5">
                    <span
                      aria-hidden
                      className="relative grid size-9 shrink-0 place-items-center rounded-xl"
                      style={{ background: `${st.color}17`, color: st.color, boxShadow: `inset 0 0 0 1px ${st.color}33` }}
                    >
                      <Icon className="size-4" />
                      <span className="absolute -right-1.5 -top-1.5 grid size-[18px] place-items-center rounded-full bg-ink text-[10px] font-semibold text-white ring-2 ring-white">
                        {i + 1}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{g.label.replace(/, Tower A$/, "")}</span>
                      <span className="mt-1 flex items-center gap-2">
                        <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-fg/[0.06]">
                          <span className="block h-full rounded-full" style={{ width: `${(g.dayM3 / top[0].dayM3) * 100}%`, background: st.color }} />
                        </span>
                        <span className="shrink-0 text-[11.5px] text-fg-2">{TOWER_NAME[g.tower]}</span>
                      </span>
                    </span>
                    <span className="num shrink-0 text-[12.5px] text-ink">{num(g.dayM3, 2)} m³</span>
                  </li>
                );
              })}
            </ol>
          </Panel>
        </div>

        <details className="panel animate-rise group mt-4 px-5 py-4" style={rise(7)}>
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
