"use client";

import { ArrowUpRight, Check as CheckIcon, Crosshair, Download, Eye, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Controls";
import { api } from "@/lib/api";
import { cn, num, pct, prose, signed } from "@/lib/format";
import { elementLabel, indexNetwork, kindOf } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import type { Incident, Intervention, InterventionOutcome, Phase, Range3 } from "@/lib/types";

const STEPS: { label: string; phases: Phase[] }[] = [
  { label: "Detect", phases: ["anomaly"] },
  { label: "Investigate", phases: ["investigating"] },
  { label: "Plan", phases: ["planning"] },
  { label: "Approve", phases: ["awaiting_approval", "executing"] },
  { label: "Verify", phases: ["verifying", "resolved", "not_resolved", "closed_no_action"] },
];

function Progress({ phase }: { phase: Phase }) {
  const at = STEPS.findIndex((s) => s.phases.includes(phase));
  const done = phase === "resolved" || phase === "closed_no_action" || phase === "not_resolved";
  return (
    <ol className="grid grid-cols-5 border-b border-line" aria-label="Incident progress">
      {STEPS.map((s, i) => {
        const state = i < at || done ? "done" : i === at ? "now" : "todo";
        return (
          <li key={s.label} aria-current={state === "now" ? "step" : undefined} className="px-2 py-2.5 first:pl-4">
            <span
              className={cn(
                "block h-0.5 w-full transition-colors duration-300",
                state === "done" ? "bg-fg" : state === "now" ? "animate-pulse-soft bg-warn" : "bg-line-strong",
              )}
            />
            <span className={cn("mt-1.5 block text-[11px]", state === "todo" ? "text-fg-3" : "text-fg")}>{s.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Block({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="relative border-b border-line px-4 py-4 last:border-b-0">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h3 className="eyebrow">{title}</h3>
        {right}
      </header>
      {children}
    </section>
  );
}

function Bar({ value, tone = "warn" }: { value: number; tone?: "warn" | "water" | "fault" }) {
  const c = tone === "water" ? "bg-water" : tone === "fault" ? "bg-fault" : "bg-warn";
  return (
    <span className="block h-1 w-full bg-fg/10" aria-hidden>
      <span className={cn("block h-full transition-[width] duration-500 ease-out", c)} style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </span>
  );
}

const range = (r: Range3, d = 2) => (
  <>
    {num(r.expected, d)}
    {r.high - r.low > 0.5 * 10 ** -d && (
      <span className="ml-1.5 text-[10.5px] text-fg-2">
        ({num(r.low, d)} to {num(r.high, d)})
      </span>
    )}
  </>
);

function OutcomeGrid({ o, base }: { o: InterventionOutcome; base: InterventionOutcome }) {
  const rows: [string, ReactNode, ReactNode][] = [
    ["Water lost", <>{range(o.water_loss_m3)} m³</>, <>{num(base.water_loss_m3.expected, 2)} m³</>],
    ["Pump energy", <>{range(o.pump_energy_kwh)} kWh</>, <>{num(base.pump_energy_kwh.expected, 2)} kWh</>],
    ["Unserved demand", <>{num(o.unserved_demand_m3, 3)} m³</>, <>{num(base.unserved_demand_m3, 3)} m³</>],
    ["Min. pressure", <>{num(o.min_pressure_m, 1)} m</>, <>{num(base.min_pressure_m, 1)} m</>],
  ];
  return (
    <table className="w-full text-left text-[12px]">
      <caption className="sr-only">Predicted outcome over {o.horizon_h} hours, compared with doing nothing</caption>
      <thead>
        <tr className="text-fg-2">
          <th className="pb-1.5 font-normal">Over {o.horizon_h} h</th>
          <th className="pb-1.5 font-normal">This plan</th>
          <th className="pb-1.5 font-normal">Do nothing</th>
        </tr>
      </thead>
      <tbody className="num">
        {rows.map(([k, a, b]) => (
          <tr key={k} className="border-t border-line">
            <th className="py-1.5 pr-2 font-sans font-normal text-fg-2">{k}</th>
            <td className="py-1.5 pr-2">{a}</td>
            <td className="py-1.5 text-fg-2">{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function actionText(a: Intervention["actions"][number]) {
  if (a.type === "close_valve") return `Close ${a.target}`;
  if (a.type === "open_valve") return `Open ${a.target}`;
  if (a.type === "set_pump_speed") return `Pump speed ${num((a.value ?? 0) * 100, 0)}%`;
  if (a.type === "dispatch") return a.note ?? "Dispatch crew";
  return a.note ?? "Schedule";
}

function PlanBlock({ incident }: { incident: Incident }) {
  const plan = incident.plan!;
  const pending = useAqx((s) => s.pending);
  const { approve, reject } = useAqx.getState();
  const requestFocus = useTwinUi((s) => s.requestFocus);
  const [showAll, setShowAll] = useState(false);
  const rec = plan.interventions.find((i) => i.id === plan.recommended_id) ?? null;
  const others = plan.interventions.filter((i) => i.id !== plan.recommended_id);
  const awaiting = incident.phase === "awaiting_approval";

  return (
    <Block
      title="Response plan"
      right={<Chip tone={plan.status === "recommended" ? "ok" : "plain"}>{plan.status === "recommended" ? "Validated" : plan.status === "no_action" ? "No action" : "More evidence needed"}</Chip>}
    >
      {rec ? (
        <>
          <p className="text-[15px] font-medium leading-snug tracking-[-0.01em]">{rec.title}</p>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">{prose(plan.rationale)}</p>
          <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Actions">
            {rec.actions.map((a, i) => (
              <li key={i}>
                <button
                  type="button"
                  disabled={!a.target}
                  onClick={() => a.target && requestFocus(a.target)}
                  className="border border-line-strong px-2 py-1 font-mono text-[11px] hover:border-fg disabled:hover:border-line-strong"
                >
                  {actionText(a)}
                </button>
              </li>
            ))}
          </ul>
          {rec.outcome && (
            <div className="mt-4">
              <OutcomeGrid o={rec.outcome} base={plan.baseline} />
              {rec.outcome.affected_levels.length > 0 && (
                <p className="mt-2 text-[12px] text-fg-2">
                  Service interrupted on {rec.outcome.affected_levels.join(", ")} ({rec.outcome.affected_nodes.length} fixture groups).
                </p>
              )}
            </div>
          )}
          {rec.safety && (
            <ul className="mt-4 space-y-1.5" aria-label="Safety validation">
              {rec.safety.checks.map((c) => (
                <li key={c.id} className="flex items-start gap-2 text-[12px] leading-snug">
                  {c.passed ? (
                    <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-ok" aria-label="Passed" />
                  ) : (
                    <X className="mt-0.5 size-3.5 shrink-0 text-fault" aria-label="Failed" />
                  )}
                  <span>
                    <span className="font-medium">{c.label}</span>
                    <span className="block text-fg-2">{c.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {plan.tradeoffs.length > 0 && (
            <ul className="mt-4 space-y-1.5 border-t border-line pt-3 text-[12.5px] leading-relaxed text-fg-2">
              {plan.tradeoffs.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-[13px] leading-relaxed text-fg-2">{prose(plan.rationale)}</p>
      )}

      {(others.length > 0 || plan.rejected.length > 0) && (
        <div className="mt-4 border-t border-line pt-3">
          <button
            type="button"
            aria-expanded={showAll}
            onClick={() => setShowAll((v) => !v)}
            className="text-[12px] text-fg-2 underline underline-offset-2 hover:text-fg"
          >
            {showAll ? "Hide" : "Show"} {others.length} alternative{others.length === 1 ? "" : "s"} considered
          </button>
          {showAll && (
            <ul className="mt-3 space-y-3">
              {others.map((i) => {
                const rej = plan.rejected.find((r) => r.id === i.id);
                const failed = i.safety && !i.safety.passed;
                return (
                  <li key={i.id} className="text-[12px] leading-snug">
                    <p className="flex items-start justify-between gap-2">
                      <span className="font-medium">{i.title}</span>
                      <Chip tone={failed ? "fault" : i.pareto ? "water" : "plain"} className="shrink-0">
                        {failed ? "Rejected" : i.pareto ? "Pareto" : i.outcome ? "Dominated" : "Not run"}
                      </Chip>
                    </p>
                    {i.outcome && (
                      <p className="num mt-1 text-fg-2">
                        {num(i.outcome.water_loss_m3.expected, 2)} m³ · {num(i.outcome.pump_energy_kwh.expected, 2)} kWh ·{" "}
                        {num(i.outcome.unserved_demand_m3, 3)} m³ unserved
                      </p>
                    )}
                    {(rej || failed) && <p className="mt-1 text-fault">{rej?.reason ?? i.safety?.violations.join("; ")}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {awaiting && rec && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" loading={pending === "approve"} onClick={() => approve(rec.id)}>
              Approve simulated action
            </Button>
            <Button size="sm" variant="outline" loading={pending === "reject"} onClick={() => reject()}>
              Reject
            </Button>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-fg-2">
            Applies to the simulation only. No physical valve or pump is controlled.
          </p>
        </div>
      )}
      {awaiting && !rec && (
        <Button size="sm" variant="outline" className="mt-4 w-full" loading={pending === "reject"} onClick={() => reject()}>
          Close incident without action
        </Button>
      )}
    </Block>
  );
}

export function IncidentPanel() {
  const incident = useAqx((s) => s.incident);
  const network = useAqx((s) => s.network);
  const twin = useAqx((s) => s.twin);
  const events = useAqx((s) => s.events);
  const pending = useAqx((s) => s.pending);
  const { reveal } = useAqx.getState();
  const { requestFocus, select, setXray } = useTwinUi.getState();
  const idx = useMemo(() => (network ? indexNetwork(network) : null), [network]);

  const suspects = twin?.suspects;
  const live = useMemo(() => {
    if (!idx || !suspects) return [];
    return Object.entries(suspects)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, p]) => ({ id, p, label: elementLabel(idx, kindOf(idx, id) ?? "pipe", id) }));
  }, [idx, suspects]);

  if (!incident) {
    return (
      <div className="px-4 py-10 text-center">
        <p className="text-[15px] font-medium tracking-[-0.01em]">No active incident</p>
        <p className="mx-auto mt-2 max-w-[30ch] text-[12.5px] leading-relaxed text-fg-2">
          Start the simulation and inject a hidden event. The anomaly, the investigation and the proposed response will
          appear here.
        </p>
      </div>
    );
  }

  const inv = incident.investigation;
  const a = incident.anomaly;
  const focus = (id: string) => {
    if (!idx) return;
    const kind = kindOf(idx, id);
    setXray(true);
    if (kind) select({ type: kind, id });
    requestFocus(id);
  };
  const canReveal = !incident.truth && ["awaiting_approval", "verifying", "resolved", "not_resolved", "closed_no_action"].includes(incident.phase);
  const recent = events.filter((e) => e.type !== "tool_call").slice(-3).reverse();
  type Row = { id: string; p: number; label: string; kind?: "leak" | "demand_surge"; q?: number };
  const ranked: Row[] | null =
    inv?.ranking.slice(0, 5).map((h) => ({ id: h.element_id, p: h.probability, label: h.label, kind: h.kind, q: h.best_magnitude_lps })) ?? null;
  const rows: Row[] = ranked ?? live;

  return (
    <div>
      <Progress phase={incident.phase} />

      {a && (
        <Block title="Anomaly" right={<span className="num text-[11px] text-fg-2">{a.clock}</span>}>
          <p className="num text-[26px] leading-none tracking-[-0.03em] text-warn">
            {num(a.score, 1)}
            <span className="ml-1.5 text-[11px] tracking-normal text-fg-2">score, limit {num(a.threshold, 1)}</span>
          </p>
          <p className="mt-2.5 text-[12.5px] leading-snug">
            {a.confidence >= 0.9995
              ? "Higher than every score recorded in normal operation."
              : `Higher than ${pct(a.confidence, 1)} of the scores recorded in normal operation.`}
          </p>
          <p className="mt-1 text-[11.5px] leading-snug text-fg-2">{a.method}</p>
          <ul className="mt-3 space-y-1.5">
            {a.affected_sensors.slice(0, 4).map((s) => (
              <li key={s.sensor_id} className="grid grid-cols-[1fr_auto] items-baseline gap-3 text-[12px]">
                <button type="button" onClick={() => focus(s.sensor_id)} className="truncate text-left hover:underline" title={s.label}>
                  {s.label}
                </button>
                <span className="num text-fg-2">
                  {num(s.observed, 2)} vs {num(s.expected, 2)} {s.unit} <span className="text-warn">{signed(s.z, 1)}σ</span>
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}

      {(inv || incident.phase === "investigating") && (
        <Block
          title="Investigation"
          right={
            inv ? (
              <Chip tone={inv.status === "localized" ? "ok" : inv.status === "no_leak" ? "water" : "warn"}>
                {inv.status === "localized" ? "Localised" : inv.status === "no_leak" ? "Not a leak" : inv.status === "ambiguous" ? "Ambiguous" : "Inconclusive"}
              </Chip>
            ) : (
              <Chip tone="warn" className="animate-pulse-soft">
                Working
              </Chip>
            )
          }
        >
          {inv && <p className="text-[13px] leading-relaxed">{prose(inv.conclusion)}</p>}
          {!inv && recent.length > 0 && (
            <ul className="space-y-1 text-[12px] leading-snug text-fg-2" aria-live="polite">
              {recent.map((e) => (
                <li key={e.id} className="truncate first:text-fg" title={e.title}>
                  {e.title}
                </li>
              ))}
            </ul>
          )}

          <ol className="mt-3 space-y-2.5" aria-label="Ranked suspects">
            {rows.map((h, i) => (
              <li key={h.id}>
                <div className="flex items-baseline justify-between gap-2 text-[12px]">
                  <button type="button" onClick={() => focus(h.id)} className="flex min-w-0 items-baseline gap-2 text-left hover:underline">
                    <span className="num text-fg-3">{i + 1}</span>
                    <span className="truncate" title={h.label}>
                      {h.label}
                    </span>
                  </button>
                  <span className="num shrink-0">{pct(h.p, 0)}</span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <Bar value={h.p} tone={h.kind === "demand_surge" ? "water" : "warn"} />
                </div>
                <p className="num mt-0.5 text-[10.5px] text-fg-2">
                  {h.id}
                  {h.kind ? ` · ${h.kind === "leak" ? "leak" : "demand"} ≈ ${num(h.q, 2)} L/s` : ""}
                </p>
              </li>
            ))}
          </ol>

          {inv && (
            <>
              <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3">
                <div>
                  <dt className="eyebrow">Uncertainty</dt>
                  <dd className="num mt-1 text-[13px]">
                    {num(inv.entropy_bits.initial, 1)} → {num(inv.entropy_bits.final, 1)} <span className="text-[10.5px] text-fg-2">bits</span>
                  </dd>
                </div>
                <div>
                  <dt className="eyebrow">Simulated</dt>
                  <dd className="num mt-1 text-[13px]">{inv.simulations_run}</dd>
                </div>
                <div>
                  <dt className="eyebrow">Evidence cost</dt>
                  <dd className="num mt-1 text-[13px]">
                    {num(inv.cost_min, 0)}/{num(inv.budget_min, 0)} <span className="text-[10.5px] text-fg-2">min</span>
                  </dd>
                </div>
              </dl>
              {inv.measurements.length > 0 && (
                <div className="mt-4 border-t border-line pt-3">
                  <p className="eyebrow mb-2">Evidence requested</p>
                  <ol className="space-y-2">
                    {inv.measurements.map((m, i) => (
                      <li key={m.sensor_id + i} className="text-[12px] leading-snug">
                        <div className="flex items-baseline justify-between gap-2">
                          <button type="button" onClick={() => focus(m.sensor_id)} className="truncate text-left hover:underline" title={m.label}>
                            {m.label}
                          </button>
                          <span className="num shrink-0 text-water">{num(m.eig_bits, 2)} bit</span>
                        </div>
                        <p className="num text-[10.5px] text-fg-2">
                          read {num(m.value, 3)} {m.unit}, no-fault {num(m.expected_no_fault, 3)} · {num(m.cost_min, 0)} min ·{" "}
                          {num(m.entropy_before_bits, 1)} → {num(m.entropy_after_bits, 1)} bits
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </>
          )}

          <div className="mt-4 flex items-center justify-between">
            <Link href="/workflow" className="inline-flex items-center gap-1 text-[12px] font-medium underline-offset-2 hover:underline">
              Open agent workflow
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
            {rows[0] && (
              <button
                type="button"
                onClick={() => focus(rows[0].id)}
                className="inline-flex items-center gap-1.5 text-[12px] text-fg-2 hover:text-fg"
              >
                <Crosshair className="size-3.5" aria-hidden />
                Focus
              </button>
            )}
          </div>
        </Block>
      )}

      {incident.plan && <PlanBlock incident={incident} />}

      {incident.executed && (
        <Block
          title="Verification"
          right={
            incident.verification ? (
              <Chip tone={incident.verification.status === "verified" ? "ok" : incident.verification.status === "partial" ? "warn" : "fault"}>
                {incident.verification.status === "verified" ? "Verified" : incident.verification.status === "partial" ? "Partial" : "Not resolved"}
              </Chip>
            ) : (
              <Chip tone="warn" className="animate-pulse-soft">
                Measuring
              </Chip>
            )
          }
        >
          <p className="text-[13px] leading-relaxed">
            {prose(incident.verification?.summary) || `${incident.executed.title} applied to the twin. Waiting for fresh readings.`}
          </p>
          {incident.verification && (
            <table className="mt-3 w-full text-left text-[12px]">
              <caption className="sr-only">Predicted and observed values after the intervention</caption>
              <thead>
                <tr className="text-fg-2">
                  <th className="pb-1.5 font-normal">Metric</th>
                  <th className="pb-1.5 pl-2 text-right font-normal">Before</th>
                  <th className="pb-1.5 pl-2 text-right font-normal">Predicted</th>
                  <th className="pb-1.5 pl-2 text-right font-normal">Observed</th>
                </tr>
              </thead>
              <tbody className="num">
                {incident.verification.metrics.map((m) => (
                  <tr key={m.name} className="border-t border-line align-top">
                    <th className="py-1.5 pr-1 font-sans font-normal leading-snug text-fg-2">
                      {m.name} <span className="whitespace-nowrap text-[10.5px]">{m.unit}</span>
                    </th>
                    <td className="py-1.5 pl-2 text-right">{num(m.before, 2)}</td>
                    <td className="py-1.5 pl-2 text-right">{num(m.predicted_after, 2)}</td>
                    <td className="py-1.5 pl-2 text-right">{num(m.observed_after, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Block>
      )}

      {(canReveal || incident.truth) && (
        <Block title="Ground truth">
          {!incident.truth ? (
            <>
              <p className="text-[12.5px] leading-relaxed text-fg-2">
                The simulator knows where the event really is. Reveal it to check the investigation.
              </p>
              <Button size="sm" variant="outline" className="mt-3 w-full" loading={pending === "reveal"} onClick={() => reveal()}>
                <Eye className="size-3.5" aria-hidden />
                Reveal actual leak
              </Button>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-px border border-line bg-line text-[12px]">
                <div className="bg-panel p-3">
                  <p className="eyebrow">Predicted</p>
                  <p className="mt-1.5 font-medium leading-snug">{incident.comparison?.predicted_label ?? "No single suspect"}</p>
                  <p className="num mt-0.5 text-[10.5px] text-fg-2">{incident.comparison?.predicted_id ?? "—"}</p>
                </div>
                <div className="bg-panel p-3">
                  <p className="eyebrow text-fault">Actual</p>
                  <p className="mt-1.5 font-medium leading-snug">
                    {incident.truth.kind === "none" ? "No fault was injected" : (incident.truth.label ?? incident.truth.element_id)}
                  </p>
                  <p className="num mt-0.5 text-[10.5px] text-fg-2">
                    {incident.truth.element_id ?? "—"}
                    {incident.truth.magnitude_lps !== null && ` · ${num(incident.truth.magnitude_lps, 2)} L/s`}
                  </p>
                </div>
              </div>
              {incident.comparison && (
                <>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Chip tone={incident.comparison.classification_correct ? "ok" : "fault"}>
                      {incident.comparison.classification_correct ? "Cause identified" : "Cause missed"}
                    </Chip>
                    {incident.truth.kind === "leak" && (
                      <>
                        <Chip tone={incident.comparison.pipe_match ? "ok" : "fault"}>{incident.comparison.pipe_match ? "Exact pipe" : "Pipe missed"}</Chip>
                        <Chip tone={incident.comparison.zone_match ? "ok" : "fault"}>{incident.comparison.zone_match ? "Right zone" : "Wrong zone"}</Chip>
                      </>
                    )}
                  </div>
                  <p className="mt-3 text-[12.5px] leading-relaxed">{incident.comparison.verdict}</p>
                </>
              )}
              {incident.truth.element_id && (
                <button
                  type="button"
                  onClick={() => focus(incident.truth!.element_id!)}
                  className="mt-3 inline-flex items-center gap-1.5 text-[12px] text-fg-2 hover:text-fg"
                >
                  <Crosshair className="size-3.5" aria-hidden />
                  Focus actual location
                </button>
              )}
            </>
          )}
        </Block>
      )}

      {(incident.verification || incident.truth || incident.phase === "closed_no_action") && (
        <Block title="Report">
          <p className="text-[12.5px] leading-relaxed text-fg-2">
            Everything above, with the evidence trail, the options compared, the safety checks, the outcome and the
            benchmark against two baselines, in one PDF.
          </p>
          <a
            href={api.reportUrl(incident.session_id)}
            download
            className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 bg-invert px-4 text-[13px] font-medium text-on-invert transition-opacity hover:opacity-90"
          >
            <Download className="size-4" aria-hidden />
            Download incident report (PDF)
          </a>
        </Block>
      )}
    </div>
  );
}
