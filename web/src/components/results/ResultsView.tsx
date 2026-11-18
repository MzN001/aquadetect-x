"use client";

import { ArrowRight, Check as CheckIcon, Download, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { Button, LinkButton } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Controls";
import { api, ApiError } from "@/lib/api";
import { cn, num, pct, phaseLabel, prose, signed } from "@/lib/format";
import { useAqx } from "@/lib/store";
import type { Evaluation, Incident, Intervention, MethodResult, SessionRecord, SessionSummary } from "@/lib/types";

const shell = "mx-auto max-w-[1680px] px-5 md:px-8";
const tick = { fontFamily: "var(--font-mono)", fontSize: 10.5, fill: "#6c685f" };

function Section({ index, label, title, children, aside }: { index: string; label: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`${shell} border-t border-line py-14 md:py-20`}>
      {/* minmax(0, 1fr): a wide table scrolls inside its own box instead of stretching the page on phones */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-12">
        <header className="min-w-0 lg:col-span-3">
          <p className="eyebrow">
            <span className="text-fg">{index}</span>
            <span className="mx-2 text-fg-3">—</span>
            {label}
          </p>
          <h2 className="mt-4 max-w-[16ch] text-[1.75rem] font-medium leading-[1.08] tracking-[-0.03em]">{title}</h2>
          {aside && <div className="mt-4 max-w-[34ch] text-[13px] leading-relaxed text-fg-2">{aside}</div>}
        </header>
        <div className="min-w-0 lg:col-span-9">{children}</div>
      </div>
    </section>
  );
}

function Fact({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "ok" | "warn" | "fault" }) {
  return (
    <div className="bg-bg p-5 md:p-6">
      <p className="eyebrow">{label}</p>
      <p className={cn("mt-4 text-[1.6rem] font-medium leading-none tracking-[-0.03em]", tone === "ok" && "text-ok", tone === "warn" && "text-warn", tone === "fault" && "text-fault")}>
        {value}
      </p>
      {sub && <p className="mt-2 text-[12.5px] leading-snug text-fg-2">{sub}</p>}
    </div>
  );
}

/** True when a predicted range is wider than the two decimals it is printed with. */
const hasWidth = (r: { low: number; high: number }) => r.high - r.low >= 0.005;

function Th({ children, right, pad }: { children: ReactNode; right?: boolean; pad?: boolean }) {
  return (
    <th scope="col" className={cn("eyebrow whitespace-nowrap border-b border-line-strong pb-2 font-normal", right ? "pl-5 text-right" : "text-left", pad && "pl-4")}>
      {children}
    </th>
  );
}

function ChartTip({ active, payload, render }: { active?: boolean; payload?: { payload: Record<string, unknown> }[]; render: (d: Record<string, unknown>) => ReactNode }) {
  if (!active || !payload?.length) return null;
  return <div className="border border-line-strong bg-surface px-3 py-2 text-[12px] leading-snug shadow-panel">{render(payload[0].payload)}</div>;
}

// ─────────────────────────────────────────────────────────── evidence ──

function Evidence({ incident }: { incident: Incident }) {
  const network = useAqx((s) => s.network);
  const inv = incident.investigation;
  if (!inv) return <p className="text-[14px] text-fg-2">The investigation has not finished yet.</p>;
  const data = inv.posterior_history.map((s) => ({ step: s.step, bits: s.entropy_bits, after: s.after, top: s.top[0]?.label ?? "", p: s.top[0]?.probability ?? 0 }));
  // counted from the network definition, never typed in
  const points = network?.sensors.filter((s) => s.mode === "on_demand").length;
  const topBits = Math.max(1, Math.ceil(Math.max(inv.entropy_bits.initial, ...data.map((d) => d.bits))));
  return (
    <div>
      <div className="grid gap-px border border-line bg-line sm:grid-cols-4">
        <Fact label="Uncertainty" value={<span className="num">{num(inv.entropy_bits.initial, 1)} → {num(inv.entropy_bits.final, 1)}</span>} sub="bits of entropy over the candidates" />
        <Fact label="Hypotheses simulated" value={<span className="num">{inv.simulations_run}</span>} sub={`${inv.hypotheses_tested} candidate elements`} />
        <Fact label="Evidence requested" value={<span className="num">{inv.measurements.length}</span>} sub={points ? `of ${points} available test points` : "on-demand test points"} />
        <Fact label="Evidence cost" value={<span className="num">{num(inv.cost_min, 0)} min</span>} sub={`budget ${num(inv.budget_min, 0)} technician-minutes`} />
      </div>

      {data.length > 1 && (
        <figure className="mt-8">
          <figcaption className="eyebrow mb-3">Remaining uncertainty after each step, bits</figcaption>
          <div className="h-[220px]" role="img" aria-label={`Uncertainty fell from ${num(inv.entropy_bits.initial, 1)} to ${num(inv.entropy_bits.final, 1)} bits over ${data.length} steps. The table below lists each requested measurement.`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: -18 }}>
                <CartesianGrid stroke="#e3ddd2" vertical={false} />
                <XAxis dataKey="step" tick={tick} tickLine={false} axisLine={{ stroke: "#c9c2b4" }} />
                <YAxis tick={tick} tickLine={false} axisLine={false} domain={[0, topBits]} ticks={Array.from({ length: topBits + 1 }, (_, i) => i)} allowDecimals={false} />
                <Tooltip
                  cursor={{ stroke: "#171717", strokeDasharray: "3 3" }}
                  content={
                    <ChartTip
                      render={(d) => (
                        <>
                          <p className="font-medium">{String(d.after)}</p>
                          <p className="num text-fg-2">
                            {num(Number(d.bits), 2)} bits · leading: {String(d.top)} ({pct(Number(d.p))})
                          </p>
                        </>
                      )}
                    />
                  }
                />
                <Line type="stepAfter" dataKey="bits" stroke="#171717" strokeWidth={1.75} dot={{ r: 3, fill: "#171717", strokeWidth: 0 }} activeDot={{ r: 5 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </figure>
      )}

      {inv.measurements.length > 0 ? (
        <div className="relative mt-8 overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <caption className="sr-only">Measurements the Investigation Agent requested, in order</caption>
            <thead>
              <tr>
                <Th>#</Th>
                <Th>Measurement requested</Th>
                <Th right>Expected gain</Th>
                <Th right>Cost</Th>
                <Th right>Reading</Th>
                <Th right>No-fault value</Th>
                <Th right>Uncertainty</Th>
              </tr>
            </thead>
            <tbody>
              {inv.measurements.map((m, i) => (
                <tr key={m.sensor_id + i} className="border-b border-line align-top">
                  <td className="num py-3 pr-3 text-fg-2">{i + 1}</td>
                  <td className="py-3 pr-4">
                    <p>{m.label}</p>
                    <p className="mt-0.5 text-[12px] leading-snug text-fg-2">{m.reason}</p>
                  </td>
                  <td className="num py-3 pl-5 text-right text-water">{num(m.eig_bits, 2)} bit</td>
                  <td className="num py-3 pl-5 text-right">{num(m.cost_min, 0)} min</td>
                  <td className="num py-3 pl-5 text-right">
                    {num(m.value, 3)} {m.unit}
                  </td>
                  <td className="num py-3 pl-5 text-right text-fg-2">
                    {num(m.expected_no_fault, 3)} {m.unit}
                  </td>
                  <td className="num py-3 pl-5 text-right">
                    {num(m.entropy_before_bits, 1)} → {num(m.entropy_after_bits, 1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-6 text-[13.5px] leading-relaxed text-fg-2">No extra evidence was requested: the live sensors were enough, or nothing affordable would have reduced the uncertainty.</p>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────── interventions ──

function Interventions({ incident }: { incident: Incident }) {
  const plan = incident.plan;
  if (!plan) return <p className="text-[14px] text-fg-2">No response plan was produced for this session.</p>;
  const rows = plan.interventions;
  const points = rows
    .filter((i) => i.outcome)
    .map((i) => ({
      id: i.id,
      title: i.title,
      water: i.outcome!.water_loss_m3.expected,
      energy: i.outcome!.pump_energy_kwh.expected,
      unserved: i.outcome!.unserved_demand_m3,
      kind: i.id === plan.recommended_id ? "recommended" : i.safety && !i.safety.passed ? "rejected" : i.pareto ? "pareto" : "dominated",
      tag: i.id === plan.recommended_id ? "Recommended" : "",
    }));
  const base = { id: "baseline", title: "Do nothing", water: plan.baseline.water_loss_m3.expected, energy: plan.baseline.pump_energy_kwh.expected, unserved: plan.baseline.unserved_demand_m3, kind: "baseline", tag: "Do nothing" };
  const rec = rows.find((i) => i.id === plan.recommended_id);

  const shape = (props: { cx?: number; cy?: number; payload?: { kind: string } }) => {
    const { cx = 0, cy = 0, payload } = props;
    const k = payload?.kind;
    if (k === "rejected")
      return (
        <g stroke="#b3261e" strokeWidth={1.75}>
          <line x1={cx - 5} y1={cy - 5} x2={cx + 5} y2={cy + 5} />
          <line x1={cx - 5} y1={cy + 5} x2={cx + 5} y2={cy - 5} />
        </g>
      );
    const tag = (text: string, left: boolean) => (
      <text x={cx + (left ? -12 : 12)} y={cy + 4} textAnchor={left ? "end" : "start"} style={{ ...tick, fill: "#171717", fontSize: 11 }}>
        {text}
      </text>
    );
    if (k === "baseline")
      return (
        <g>
          <rect x={cx - 5} y={cy - 5} width={10} height={10} fill="#f4f0e8" stroke="#6c685f" strokeWidth={1.5} />
          {tag("Do nothing", true)}
        </g>
      );
    return (
      <g>
        <circle cx={cx} cy={cy} r={k === "recommended" ? 7 : 5.5} fill={k === "recommended" ? "#171717" : "#f4f0e8"} stroke={k === "dominated" ? "#9a9488" : "#171717"} strokeWidth={1.5} />
        {k === "recommended" && tag("Recommended", false)}
      </g>
    );
  };

  return (
    <div>
      <div className="border border-line p-5 md:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Recommendation</p>
            <p className="mt-3 text-[1.5rem] font-medium leading-tight tracking-[-0.025em]">{rec?.title ?? (plan.status === "no_action" ? "No intervention" : "Gather more evidence first")}</p>
          </div>
          <Chip tone={plan.status === "recommended" ? "ok" : "plain"}>
            {plan.status === "recommended" ? "Passed safety validation" : plan.status === "no_action" ? "No action needed" : "Not decided"}
          </Chip>
        </div>
        <p className="mt-3 max-w-[70ch] text-[14px] leading-relaxed text-fg-2">{prose(plan.rationale)}</p>
        {plan.tradeoffs.length > 0 && (
          <ul className="mt-4 grid gap-2 border-t border-line pt-4 text-[13.5px] leading-relaxed md:grid-cols-2">
            {plan.tradeoffs.map((t) => (
              <li key={t} className="grid grid-cols-[12px_1fr] gap-2">
                <span aria-hidden className="mt-[10px] h-px w-2.5 bg-fg" />
                {t}
              </li>
            ))}
          </ul>
        )}
      </div>

      {points.length > 0 && (
        <figure className="mt-10">
          <figcaption className="eyebrow mb-1">Options compared over {plan.baseline.horizon_h} hours</figcaption>
          <p className="mb-3 text-[12.5px] text-fg-2">Lower-left is better. Marker size grows with unserved demand. A cross marks an option the safety validator rejected.</p>
          <div className="h-[300px]" role="img" aria-label="Scatter plot of water lost against pump energy for every simulated option. The table below carries the same numbers.">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 16, right: 28, bottom: 26, left: 22 }}>
                <CartesianGrid stroke="#e3ddd2" />
                <XAxis type="number" dataKey="water" name="Water lost" tick={tick} tickLine={false} axisLine={{ stroke: "#c9c2b4" }} domain={[0, "auto"]} label={{ value: "Water lost, m³", position: "bottom", offset: 6, ...tick }} />
                <YAxis type="number" dataKey="energy" name="Pump energy" tick={tick} tickLine={false} axisLine={{ stroke: "#c9c2b4" }} domain={["auto", "auto"]} label={{ value: "Pump energy, kWh", angle: -90, position: "insideLeft", offset: -8, style: { textAnchor: "middle" }, ...tick }} />
                <ZAxis type="number" dataKey="unserved" range={[70, 70]} />
                <Tooltip
                  cursor={false}
                  content={
                    <ChartTip
                      render={(d) => (
                        <>
                          <p className="font-medium">{String(d.title)}</p>
                          <p className="num text-fg-2">
                            {num(Number(d.water), 2)} m³ · {num(Number(d.energy), 2)} kWh · {num(Number(d.unserved), 3)} m³ unserved
                          </p>
                        </>
                      )}
                    />
                  }
                />
                <Scatter data={[base, ...points]} shape={shape} isAnimationActive={false} />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </figure>
      )}

      <div className="relative mt-8 overflow-x-auto">
        <table className="w-full min-w-[720px] text-[13px]">
          <caption className="sr-only">Every intervention considered, with predicted outcome and safety result</caption>
          <thead>
            <tr>
              <Th>Option</Th>
              <Th right>Water lost</Th>
              <Th right>Pump energy</Th>
              <Th right>Unserved</Th>
              <Th right>Min. pressure</Th>
              <Th pad>Result</Th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-line text-fg-2">
              <td className="py-3 pr-4">Do nothing</td>
              <td className="num py-3 pl-5 text-right">{num(plan.baseline.water_loss_m3.expected, 2)} m³</td>
              <td className="num py-3 pl-5 text-right">{num(plan.baseline.pump_energy_kwh.expected, 2)} kWh</td>
              <td className="num py-3 pl-5 text-right">{num(plan.baseline.unserved_demand_m3, 3)} m³</td>
              <td className="num py-3 pl-5 text-right">{num(plan.baseline.min_pressure_m, 1)} m</td>
              <td className="py-3 pl-4">Reference</td>
            </tr>
            {rows.map((i: Intervention) => {
              const failed = i.safety && !i.safety.passed;
              const rej = plan.rejected.find((r) => r.id === i.id);
              const isRec = i.id === plan.recommended_id;
              return (
                <tr key={i.id} className={cn("border-b border-line align-top", isRec && "bg-fg/[0.035]")}>
                  <td className="py-3 pr-4">
                    <p className={cn(isRec && "font-medium")}>{i.title}</p>
                    {(failed || rej) && <p className="mt-0.5 text-[12px] leading-snug text-fault">{rej?.reason ?? i.safety?.violations.join("; ")}</p>}
                  </td>
                  <td className="num py-3 pl-5 text-right">
                    {i.outcome ? (
                      <>
                        {num(i.outcome.water_loss_m3.expected, 2)} m³
                        {hasWidth(i.outcome.water_loss_m3) && (
                          <span className="block text-[11px] text-fg-2">
                            {num(i.outcome.water_loss_m3.low, 2)} to {num(i.outcome.water_loss_m3.high, 2)}
                          </span>
                        )}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="num py-3 pl-5 text-right">{i.outcome ? `${num(i.outcome.pump_energy_kwh.expected, 2)} kWh` : "—"}</td>
                  <td className="num py-3 pl-5 text-right">{i.outcome ? `${num(i.outcome.unserved_demand_m3, 3)} m³` : "—"}</td>
                  <td className="num py-3 pl-5 text-right">{i.outcome ? `${num(i.outcome.min_pressure_m, 1)} m` : "—"}</td>
                  <td className="py-3 pl-4">
                    <Chip tone={isRec ? "invert" : failed ? "fault" : i.pareto ? "water" : "plain"}>
                      {isRec ? "Recommended" : failed ? "Rejected" : !i.outcome ? "Not simulated" : i.pareto ? "Pareto-efficient" : "Dominated"}
                    </Chip>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {rec?.safety && (
        <div className="mt-8">
          <p className="eyebrow mb-3">Safety validation of the recommendation</p>
          <ul className="grid gap-x-8 gap-y-2 text-[13px] md:grid-cols-2">
            {rec.safety.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-2 border-b border-line pb-2">
                {c.passed ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-ok" aria-label="Passed" /> : <X className="mt-0.5 size-4 shrink-0 text-fault" aria-label="Failed" />}
                <span>
                  <span className="font-medium">{c.label}</span>
                  <span className="block text-[12.5px] leading-snug text-fg-2">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────── before / after ──

function Compare({ label, unit, before, after, note }: { label: string; unit: string; before: number; after: number; note?: string }) {
  const max = Math.max(before, after, 1e-9);
  const delta = after - before;
  return (
    <div className="bg-bg p-5 md:p-6">
      <p className="eyebrow">{label}</p>
      <div className="mt-5 space-y-3">
        {(
          [
            ["Do nothing", before, "bg-fg-3"],
            ["With the action", after, "bg-fg"],
          ] as const
        ).map(([k, v, c]) => (
          <div key={k}>
            <div className="flex items-baseline justify-between text-[12.5px]">
              <span className="text-fg-2">{k}</span>
              <span className="num">
                {num(v, 2)} {unit}
              </span>
            </div>
            <div className="mt-1 h-2 bg-fg/[0.07]">
              <div className={cn("h-full transition-[width] duration-700 ease-out", c)} style={{ width: `${(v / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
      <p className={cn("num mt-4 text-[13px]", delta < -1e-6 ? "text-ok" : delta > 1e-6 ? "text-warn" : "text-fg-2")}>
        {signed(delta, 2)} {unit}
        {before > 1e-9 && <span className="ml-1.5">({signed((delta / before) * 100, 0)}%)</span>}
      </p>
      {note && <p className="mt-1 text-[12px] leading-snug text-fg-2">{note}</p>}
    </div>
  );
}

function BeforeAfter({ incident }: { incident: Incident }) {
  const plan = incident.plan;
  const chosen = plan?.interventions.find((i) => i.id === (incident.executed?.intervention_id ?? plan.recommended_id));
  if (!plan || !chosen?.outcome) {
    return <p className="text-[14px] leading-relaxed text-fg-2">{plan?.status === "no_action" ? "No intervention was needed, so there is nothing to compare." : "No simulated intervention is available for this session."}</p>;
  }
  const o = chosen.outcome;
  const b = plan.baseline;
  const v = incident.verification;
  return (
    <div>
      <p className="mb-4 text-[13.5px] leading-relaxed text-fg-2">
        Predicted over the next {o.horizon_h} hours for <span className="text-fg">{chosen.title}</span>
        {incident.executed ? ", which the operator approved." : ". It has not been approved yet."}
      </p>
      <div className="grid gap-px border border-line bg-line md:grid-cols-3">
        <Compare label="Water lost" unit="m³" before={b.water_loss_m3.expected} after={o.water_loss_m3.expected} note={hasWidth(o.water_loss_m3) ? `Range across the leading hypotheses: ${num(o.water_loss_m3.low, 2)} to ${num(o.water_loss_m3.high, 2)} m³` : "The same under every leading hypothesis"} />
        <Compare label="Pump energy" unit="kWh" before={b.pump_energy_kwh.expected} after={o.pump_energy_kwh.expected} note="From modelled pump head, flow and efficiency" />
        <Compare label="Unserved demand" unit="m³" before={b.unserved_demand_m3} after={o.unserved_demand_m3} note={o.affected_levels.length ? `Service interrupted on ${o.affected_levels.join(", ")}` : "No fixture group loses service"} />
      </div>

      {v && (
        <div className="mt-10">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="eyebrow">Predicted against observed, after the action</p>
            <Chip tone={v.status === "verified" ? "ok" : v.status === "partial" ? "warn" : "fault"}>{v.status === "verified" ? "Verified" : v.status === "partial" ? "Partly resolved" : "Not resolved"}</Chip>
          </div>
          <p className="mb-4 max-w-[75ch] text-[13.5px] leading-relaxed">{prose(v.summary)}</p>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[520px] text-[13px]">
              <caption className="sr-only">Predicted and observed values after the intervention</caption>
              <thead>
                <tr>
                  <Th>Metric</Th>
                  <Th right>Before</Th>
                  <Th right>Predicted after</Th>
                  <Th right>Observed after</Th>
                  <Th right>Prediction error</Th>
                </tr>
              </thead>
              <tbody>
                {v.metrics.map((m) => (
                  <tr key={m.name} className="border-b border-line">
                    <td className="py-2.5 pr-4">
                      {m.name} <span className="text-[12px] text-fg-2">{m.unit}</span>
                    </td>
                    <td className="num py-2.5 pl-5 text-right">{num(m.before, 3)}</td>
                    <td className="num py-2.5 pl-5 text-right">{num(m.predicted_after, 3)}</td>
                    <td className="num py-2.5 pl-5 text-right">{num(m.observed_after, 3)}</td>
                    <td className="num py-2.5 pl-5 text-right text-fg-2">{signed(m.observed_after - m.predicted_after, 3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────── benchmark ──

type Row = { label: string; hint?: string; get: (m: MethodResult) => number | null; fmt: (v: number | null) => string; better: "high" | "low" };

const ROWS: Row[] = [
  { label: "Detection precision", get: (m) => m.detection.precision, fmt: (v) => pct(v), better: "high" },
  { label: "Detection recall", get: (m) => m.detection.recall, fmt: (v) => pct(v), better: "high" },
  { label: "Mean detection delay", hint: "simulated minutes", get: (m) => m.detection.mean_delay_min, fmt: (v) => `${num(v, 0)} min`, better: "low" },
  { label: "Exact pipe located", get: (m) => m.localization.pipe_accuracy, fmt: (v) => pct(v), better: "high" },
  { label: "Right zone located", get: (m) => m.localization.zone_accuracy, fmt: (v) => pct(v), better: "high" },
  { label: "Measurements used", hint: "mean per case", get: (m) => m.measurements.mean_count, fmt: (v) => num(v, 1), better: "low" },
  { label: "Investigation cost", hint: "technician-minutes", get: (m) => m.measurements.mean_cost_min, fmt: (v) => `${num(v, 0)} min`, better: "low" },
  { label: "Water lost", hint: "mean per leak case", get: (m) => m.response.mean_water_loss_m3, fmt: (v) => `${num(v, 2)} m³`, better: "low" },
  { label: "Pump energy", hint: "mean per case", get: (m) => m.response.mean_pump_energy_kwh, fmt: (v) => `${num(v, 2)} kWh`, better: "low" },
  { label: "Unserved demand", hint: "mean per case", get: (m) => m.response.mean_unserved_m3, fmt: (v) => `${num(v, 3)} m³`, better: "low" },
  { label: "Pressure violations", get: (m) => m.response.pressure_violations, fmt: (v) => num(v, 0), better: "low" },
  { label: "Unnecessary interventions", get: (m) => m.response.unnecessary_interventions, fmt: (v) => num(v, 0), better: "low" },
  { label: "Successful interventions", get: (m) => m.response.success_rate, fmt: (v) => pct(v), better: "high" },
];

function Benchmark() {
  const [ev, setEv] = useState<Evaluation | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none" | "offline">("loading");
  const conn = useAqx((s) => s.conn);
  const progress = useAqx((s) => s.evalProgress);

  const load = useCallback(() => {
    api
      .evaluation()
      .then((d) => (setEv(d), setState("ready")))
      .catch((e) => setState(e?.status === 404 ? "none" : "offline"));
  }, []);
  useEffect(() => {
    if (conn === "online") load();
  }, [conn, load]);
  useEffect(() => {
    if (progress && !progress.running && progress.done > 0) load();
  }, [progress, load]);

  const run = () => api.runEvaluation().catch(() => {});
  const running = !!progress?.running;
  const view = conn === "offline" ? "offline" : state;

  return (
    <Section
      index="06"
      label="Does the AI add value"
      title="Measured against two conventional methods."
      aside={
        <>
          The same seeded cases are run through all three methods. Outcomes are measured on the hidden plant model, not
          on what a method believed. Where the agents do not win, the table says so.
        </>
      }
    >
      {view === "loading" && <div className="h-40 animate-pulse bg-fg/[0.05]" aria-label="Loading benchmark" />}
      {view === "offline" && <p className="text-[14px] text-fg-2">The simulation backend is offline, so the benchmark cannot be loaded.</p>}
      {view === "none" && (
        <div className="border border-line p-6">
          <p className="text-[14px] leading-relaxed text-fg-2">No benchmark has been run on this machine yet.</p>
          <Button className="mt-4" size="sm" loading={running} onClick={run}>
            Run the benchmark
          </Button>
        </div>
      )}
      {ev && view === "ready" && (
        <>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13px]">
              <caption className="sr-only">Benchmark results for the three methods</caption>
              <thead>
                <tr>
                  <Th>Metric</Th>
                  {ev.methods.map((m) => (
                    <th key={m.id} scope="col" className={cn("border-b border-line-strong pb-2 text-right align-bottom font-normal", m.id === "aquadetect" && "text-fg")}>
                      <span className={cn("block text-[13.5px] font-medium tracking-[-0.01em]", m.id !== "aquadetect" && "text-fg-2")}>{m.name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => {
                  const vals = ev.methods.map((m) => r.get(m));
                  const real = vals.filter((v): v is number => v !== null && Number.isFinite(v));
                  const best = real.length ? (r.better === "high" ? Math.max(...real) : Math.min(...real)) : null;
                  const max = Math.max(...real, 1e-9);
                  return (
                    <tr key={r.label} className="border-b border-line">
                      <th scope="row" className="py-2.5 pr-4 text-left font-normal">
                        {r.label}
                        {r.hint && <span className="ml-2 text-[12px] text-fg-2">{r.hint}</span>}
                      </th>
                      {ev.methods.map((m, i) => {
                        const v = vals[i];
                        const isBest = v !== null && best !== null && Math.abs(v - best) < 1e-9 && real.some((x) => Math.abs(x - best) > 1e-9);
                        return (
                          <td key={m.id} className="py-2.5 pl-6 text-right">
                            <span className={cn("num", isBest && "font-semibold", m.id !== "aquadetect" && !isBest && "text-fg-2")}>{r.fmt(v)}</span>
                            <span className="mt-1 block h-[3px] bg-fg/[0.07]" aria-hidden>
                              <span className={cn("block h-full", m.id === "aquadetect" ? "bg-fg" : "bg-fg-3")} style={{ width: `${v === null ? 0 : (Math.abs(v) / max) * 100}%` }} />
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <dl className="mt-8 grid gap-6 text-[12.5px] leading-relaxed md:grid-cols-3">
            {ev.methods.map((m) => (
              <div key={m.id}>
                <dt className="font-medium text-fg">{m.name}</dt>
                <dd className="mt-1 text-fg-2">{m.description}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-8 flex flex-wrap items-end justify-between gap-4 border-t border-line pt-5">
            <div className="max-w-[80ch] text-[12.5px] leading-relaxed text-fg-2">
              <p className="num">
                {ev.n_cases} cases ({ev.composition.leak} leaks, {ev.composition.demand_surge} demand surges, {ev.composition.normal} normal periods) · seed {ev.seed} · {ev.horizon_h} h horizon · agents on the{" "}
                {ev.engine.mode === "llm" ? ev.engine.model : "policy engine"} · {num(ev.duration_s, 0)} s to compute
              </p>
              <ul className="mt-2 space-y-1">
                {ev.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
            <div className="text-right">
              <Button size="sm" variant="outline" loading={running} onClick={run}>
                Re-run the benchmark
              </Button>
              {running && (
                <p className="num mt-2 text-[11.5px] text-fg-2" aria-live="polite">
                  {progress?.done} / {progress?.total} · {progress?.message}
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────── page ──

export default function ResultsView() {
  const conn = useAqx((s) => s.conn);
  const liveIncident = useAqx((s) => s.incident);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [id, setId] = useState<string | null>(null);
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [loaded, setStatus] = useState<"loading" | "ready" | "empty" | "offline">("loading");
  const [recheck, setRecheck] = useState(0);
  /** Sessions the backend no longer has (the store was cleared, or a stale link was opened). */
  const gone = useRef(new Set<string>());
  const status = conn === "offline" ? "offline" : loaded;

  useEffect(() => {
    if (conn !== "online") return;
    let alive = true;
    api
      .sessions()
      .then((all) => {
        if (!alive) return;
        const list = all.filter((s) => !gone.current.has(s.id));
        setSessions(list);
        const wanted = new URLSearchParams(window.location.search).get("session");
        const pick = list.find((s) => s.id === wanted)?.id ?? list[0]?.id ?? null;
        // keep the current choice only while the backend still has it
        setId((cur) => (cur && list.some((s) => s.id === cur) ? cur : pick));
        if (!pick) {
          setRecord(null);
          setStatus("empty");
        }
      })
      .catch(() => alive && setStatus("offline"));
    return () => {
      alive = false;
    };
  }, [conn, liveIncident?.phase, recheck]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    api
      .session(id)
      .then((r) => alive && (setRecord(r), setStatus("ready")))
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) {
          // the session is gone, the backend is not: drop it and show the newest one that exists
          gone.current.add(id);
          setRecord(null);
          setRecheck((n) => n + 1);
        } else setStatus("offline");
      });
    return () => {
      alive = false;
    };
  }, [id, liveIncident?.phase, liveIncident?.truth]);

  const incident = record?.incident ?? null;
  const top = incident?.investigation?.ranking[0] ?? null;
  const cmp = incident?.comparison ?? null;
  const truth = incident?.truth ?? null;
  const summary = useMemo(() => {
    if (!incident) return null;
    const inv = incident.investigation;
    return {
      cause: inv ? (inv.classification === "leak" ? "Leak" : inv.classification === "demand_surge" ? "Legitimate demand" : "Undetermined") : "Pending",
      causeSub: inv ? `${pct(inv.classification_probability)} posterior probability` : "Investigation still running",
    };
  }, [incident]);

  return (
    <div className="pt-(--nav-h)">
      <header className={`${shell} grid grid-cols-[minmax(0,1fr)] gap-8 py-14 md:py-20 lg:grid-cols-12`}>
        <div className="min-w-0 lg:col-span-8">
          <p className="eyebrow">Results and reports</p>
          <h1 className="title mt-5 max-w-[17ch]">{record ? record.scenario_title : "What the investigation found, and what it cost."}</h1>
          <p className="mt-5 max-w-[62ch] text-lg leading-relaxed text-fg-2">
            {record ? record.headline : "Every figure on this page comes from the hydraulic simulation of the session you select."}
          </p>
        </div>
        <div className="flex flex-col gap-3 lg:col-span-4 lg:items-end lg:justify-end">
          {sessions.length > 0 && (
            <label className="w-full max-w-xs">
              <span className="eyebrow mb-2 block">Session</span>
              <select
                value={id ?? ""}
                onChange={(e) => setId(e.target.value)}
                className="h-10 w-full border border-line-strong bg-transparent px-3 text-[13.5px]"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.scenario_title} · {new Date(s.started_at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </option>
                ))}
              </select>
            </label>
          )}
          {record && (
            <a
              href={api.reportUrl(record.id)}
              download={`aquadetect-x-incident-${record.id}.pdf`}
              className="inline-flex h-10 w-full max-w-xs items-center justify-center gap-2 bg-invert px-4 text-sm font-medium text-on-invert transition-opacity hover:opacity-85"
            >
              <Download className="size-4" aria-hidden />
              Export incident report (PDF)
            </a>
          )}
        </div>
        <p className="border-l-2 border-fg pl-4 text-[13px] leading-relaxed text-fg-2 lg:col-span-12">
          The water network and every measurement in this product are simulated. Nothing here is a reading from the real
          campus, and no physical equipment was operated.
        </p>
      </header>

      {status === "loading" && <div className={`${shell} pb-24`}><div className="h-64 animate-pulse bg-fg/[0.05]" aria-label="Loading results" /></div>}

      {(status === "empty" || status === "offline") && (
        <section className={`${shell} border-t border-line py-20`}>
          <p className="max-w-[52ch] text-xl leading-snug tracking-[-0.01em]">
            {status === "offline"
              ? "The simulation backend is not running, so there are no results to show yet."
              : "No investigation has been recorded yet. Run a scenario in the digital twin and the results will appear here."}
          </p>
          <LinkButton href="/twin" className="mt-8">
            Open the Digital Twin
            <ArrowRight className="size-4" aria-hidden />
          </LinkButton>
        </section>
      )}

      {incident && record && status === "ready" && (
        <>
          <Section index="01" label="Incident summary" title="What happened.">
            <div className="grid gap-px border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
              <Fact label="Detected" value={<span className="num">{incident.anomaly?.clock ?? "—"}</span>} sub={incident.anomaly ? `score ${num(incident.anomaly.score, 1)} against a limit of ${num(incident.anomaly.threshold, 1)}` : "No anomaly recorded"} />
              <Fact label="Diagnosed cause" value={summary?.cause} sub={summary?.causeSub} />
              <Fact
                label="Outcome"
                value={phaseLabel(incident.phase, incident.verification, true)}
                tone={incident.phase === "resolved" ? "ok" : incident.verification?.status === "partial" ? "warn" : incident.phase === "not_resolved" ? "fault" : undefined}
                sub={incident.executed ? incident.executed.title : "No action applied"}
              />
              <Fact label="Decision engine" value={record.engine.mode === "llm" ? "LLM" : "Policy"} sub={record.engine.mode === "llm" ? (record.engine.model ?? "") : "Built-in decision policy"} />
            </div>
            {incident.anomaly && (
              <ul className="mt-6 grid gap-x-8 gap-y-2 text-[13.5px] leading-relaxed text-fg-2 md:grid-cols-2">
                {incident.anomaly.evidence.map((e) => (
                  <li key={e} className="grid grid-cols-[12px_1fr] gap-2">
                    <span aria-hidden className="mt-[10px] h-px w-2.5 bg-fg-2" />
                    {e}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section index="02" label="Suspected against actual" title="Where the AI said it was, and where it was.">
            <div className="grid gap-px border border-line bg-line md:grid-cols-2">
              <div className="bg-bg p-6 md:p-8">
                <p className="eyebrow">Suspected by the Investigation Agent</p>
                <p className="mt-5 text-[1.6rem] font-medium leading-tight tracking-[-0.03em]">{top?.label ?? "No single suspect"}</p>
                <p className="num mt-2 text-[13px] text-fg-2">
                  {top ? `${top.element_id} · ${pct(top.probability)} · ${top.kind === "leak" ? "leak" : "demand"} ≈ ${num(top.best_magnitude_lps, 2)} L/s` : "—"}
                </p>
                {incident.investigation && <p className="mt-4 text-[14px] leading-relaxed">{incident.investigation.conclusion}</p>}
              </div>
              <div className="bg-bg p-6 md:p-8">
                <p className="eyebrow">Actual, from the simulator</p>
                {truth ? (
                  <>
                    <p className="mt-5 text-[1.6rem] font-medium leading-tight tracking-[-0.03em] text-fault">
                      {truth.kind === "none" ? "No fault was injected" : (truth.label ?? truth.element_id)}
                    </p>
                    <p className="num mt-2 text-[13px] text-fg-2">
                      {truth.element_id ?? "—"}
                      {truth.magnitude_lps !== null && ` · ${truth.kind === "leak" ? "leak" : "demand surge"} ${num(truth.magnitude_lps, 2)} L/s`}
                    </p>
                    {cmp && (
                      <>
                        <div className="mt-4 flex flex-wrap gap-1.5">
                          <Chip tone={cmp.classification_correct ? "ok" : "fault"}>{cmp.classification_correct ? "Cause identified" : "Cause missed"}</Chip>
                          {truth.kind === "leak" && (
                            <>
                              <Chip tone={cmp.pipe_match ? "ok" : "fault"}>{cmp.pipe_match ? "Exact pipe" : "Pipe missed"}</Chip>
                              <Chip tone={cmp.zone_match ? "ok" : "fault"}>{cmp.zone_match ? "Right zone" : "Wrong zone"}</Chip>
                            </>
                          )}
                          {cmp.rank_of_truth !== null && <Chip>Truth ranked #{cmp.rank_of_truth}</Chip>}
                        </div>
                        <p className="mt-4 text-[14px] leading-relaxed">{cmp.verdict}</p>
                        <p className="num mt-2 text-[12.5px] text-fg-2">
                          {cmp.detection_delay_min !== null && `Detected ${num(cmp.detection_delay_min, 0)} simulated minutes after injection`}
                          {cmp.magnitude_error_lps !== null && ` · size estimate off by ${signed(cmp.magnitude_error_lps, 2)} L/s`}
                        </p>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <p className="mt-5 text-[1.6rem] font-medium leading-tight tracking-[-0.03em] text-fg-2">Still hidden</p>
                    <p className="mt-3 max-w-[40ch] text-[14px] leading-relaxed text-fg-2">
                      The true location has not been revealed for this session. Reveal it from the Incident panel in the
                      digital twin to see whether the investigation was right.
                    </p>
                    <LinkButton href="/twin" variant="outline" size="sm" className="mt-5">
                      Go to the twin
                      <ArrowRight className="size-3.5" aria-hidden />
                    </LinkButton>
                  </>
                )}
              </div>
            </div>
          </Section>

          <Section index="03" label="Evidence gathering" title="How the uncertainty came down." aside="Each requested measurement was chosen for its expected information gain against its cost.">
            <Evidence incident={incident} />
          </Section>

          <Section index="04" label="Intervention" title="What was recommended, and what it was weighed against.">
            <Interventions incident={incident} />
          </Section>

          <Section index="05" label="Before and after" title="Water, pumping energy and service.">
            <BeforeAfter incident={incident} />
          </Section>
        </>
      )}

      <Benchmark />
    </div>
  );
}
