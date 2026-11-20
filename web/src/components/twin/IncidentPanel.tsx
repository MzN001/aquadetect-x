"use client";

import { Building2, Check as CheckIcon, Crosshair, Download, Eye, X } from "lucide-react";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Button, Spinner } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Controls";
import { api } from "@/lib/api";
import { cn, num, pct, prose } from "@/lib/format";
import { elementLabel, indexNetwork, kindOf } from "@/lib/network";
import { saveFile } from "@/lib/save";
import { useAqx, useTwinUi } from "@/lib/store";
import type { Incident, Intervention, InterventionOutcome, Phase } from "@/lib/types";
import { ImpactBlock } from "./Impact";

const STEPS: { label: string; phases: Phase[] }[] = [
  { label: "Detect", phases: ["anomaly"] },
  { label: "Investigate", phases: ["investigating"] },
  { label: "Plan", phases: ["planning"] },
  { label: "Approve", phases: ["awaiting_approval", "executing"] },
  { label: "Verify", phases: ["verifying", "resolved", "not_resolved", "closed_no_action"] },
];
const AFTER_DECISION: Phase[] = ["verifying", "resolved", "not_resolved", "closed_no_action"];

function Progress({ phase }: { phase: Phase }) {
  const at = STEPS.findIndex((s) => s.phases.includes(phase));
  const done = phase === "resolved" || phase === "closed_no_action" || phase === "not_resolved";
  return (
    <ol className="mx-3 mt-3 grid grid-cols-5 gap-1.5 rounded-2xl border border-line bg-white/80 px-3 pb-2.5 pt-3" aria-label="Incident progress">
      {STEPS.map((s, i) => {
        const state = i < at || done ? "done" : i === at ? "now" : "todo";
        return (
          <li key={s.label} aria-current={state === "now" ? "step" : undefined}>
            <span
              className={cn(
                "block h-1.5 w-full rounded-full transition-colors duration-500",
                state === "done" ? "bg-gradient-to-r from-brand-500 to-brand-700" : state === "now" ? "animate-pulse-soft bg-[#f2a04a]" : "bg-fg/10",
              )}
            />
            <span className={cn("mt-1.5 block text-[10.5px] tracking-[-0.01em]", state === "todo" ? "text-fg-2" : "font-medium text-fg")}>{s.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** One rounded card of the panel, in the same style as the workflow page's details. */
function Block({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="relative rounded-2xl border border-line bg-white/80 px-4 py-3.5 shadow-[0_1px_2px_rgb(15_27_45/0.04)]">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h3 className="eyebrow">{title}</h3>
        {right}
      </header>
      {children}
    </section>
  );
}

/** Before any incident: the building, what the twin can see, and the three steps of a run. */
function Welcome() {
  const network = useAqx((s) => s.network);
  const building = useAqx((s) => s.building);
  const sim = useAqx((s) => s.sim);
  const c = network?.meta.counts;
  const facts: [string, number | undefined][] = [
    ["Levels", network?.levels.length],
    ["Pipes", c?.pipes],
    ["Live sensors", c?.telemetry_sensors],
    ["Test points", c?.on_demand_points],
  ];
  const at = !sim?.running ? 0 : !sim.fault_injected ? 1 : 2;
  const steps: [string, string][] = [
    ["Start", "Run a normal day in the building"],
    ["Inject hidden leak", "A pipe starts leaking. Nobody is told which"],
    ["Approve the plan", "The agents find it. Nothing runs until you approve"],
  ];
  return (
    <div className="space-y-2.5 p-3">
      <section className="rounded-2xl border border-line bg-white/80 p-4 shadow-[0_1px_2px_rgb(15_27_45/0.04)]">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_8px_18px_-8px_rgb(37_99_235/0.8)]"
          >
            <Building2 className="size-5" strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <p className="eyebrow">No active incident</p>
            <h3 className="mt-0.5 truncate text-[17px] font-semibold leading-tight tracking-[-0.02em]">{building?.building ?? "Baniyas Tower B"}</h3>
          </div>
        </div>
        <p className="mt-2.5 text-[12.5px] leading-snug text-fg-2">
          {building?.name ?? "Liwa University — Abu Dhabi Campus"}. One pump serves both towers, so the network below
          covers Tower A as well.
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-2">
          {facts.map(([k, v]) => (
            // the number sits above its label on screen; in the markup the label still comes first
            <div key={k} className="flex flex-col-reverse justify-end gap-1 rounded-xl border border-line bg-bg-2/70 px-3 py-2.5">
              <dt className="text-[11.5px] leading-tight text-fg-2">{k}</dt>
              <dd className="num text-[20px] font-medium leading-none tracking-[-0.02em]">{v ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-2xl border border-line bg-white/80 p-4 shadow-[0_1px_2px_rgb(15_27_45/0.04)]" aria-labelledby="aqx-how">
        <h3 id="aqx-how" className="eyebrow mb-2.5">
          How it works
        </h3>
        <ol className="space-y-1.5">
          {steps.map(([title, note], i) => {
            const state = i < at ? "done" : i === at ? "now" : "todo";
            return (
              <li
                key={title}
                aria-current={state === "now" ? "step" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-[background-color,border-color] duration-300",
                  state === "now" ? "border-brand-200 bg-gradient-to-b from-brand-50 to-white shadow-[0_8px_18px_-14px_rgb(29_78_216/0.7)]" : "border-transparent",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "num grid size-7 shrink-0 place-items-center rounded-full text-[12px] font-semibold",
                    state === "done"
                      ? "bg-[#e8f8ee] text-[#2e6b41] ring-1 ring-inset ring-[#bbe5c8]"
                      : state === "now"
                        ? "bg-gradient-to-b from-brand-600 to-brand-700 text-white shadow-[0_4px_10px_-4px_rgb(37_99_235/0.8)]"
                        : "bg-bg-2 text-fg-2 ring-1 ring-inset ring-line",
                  )}
                >
                  {state === "done" ? <CheckIcon className="size-3.5" strokeWidth={3} /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold leading-tight">{title}</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-fg-2">{note}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}

function Bar({ value, tone = "warn" }: { value: number; tone?: "warn" | "water" }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-fg/[0.08]" aria-hidden>
      <span
        className={cn("block h-full rounded-full transition-[width] duration-700 ease-out", tone === "water" ? "bg-water" : "bg-gradient-to-r from-warn/70 to-warn")}
        style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
      />
    </span>
  );
}

function OutcomeGrid({ o, base }: { o: InterventionOutcome; base: InterventionOutcome }) {
  const rows: [string, string, string][] = [
    ["Water lost", `${num(o.water_loss_m3.expected, 2)} m³`, `${num(base.water_loss_m3.expected, 2)} m³`],
    ["Pump energy", `${num(o.pump_energy_kwh.expected, 2)} kWh`, `${num(base.pump_energy_kwh.expected, 2)} kWh`],
    ["Unserved demand", `${num(o.unserved_demand_m3, 3)} m³`, `${num(base.unserved_demand_m3, 3)} m³`],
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

/**
 * The decision, pinned to the top of the panel while a plan waits: what will be done, what it saves,
 * whether every safety check passed, and the two buttons. Nothing to scroll past.
 */
function Decision({ incident }: { incident: Incident }) {
  const plan = incident.plan!;
  const pending = useAqx((s) => s.pending);
  const { approve, reject } = useAqx.getState();
  const rec = plan.interventions.find((i) => i.id === plan.recommended_id) ?? null;
  const saved = rec?.outcome ? plan.baseline.water_loss_m3.expected - rec.outcome.water_loss_m3.expected : null;
  const checks = rec?.safety?.checks ?? [];
  const passed = checks.filter((c) => c.passed).length;

  return (
    <section
      aria-label="Your decision"
      className="animate-rise sticky top-2 z-10 mx-3 mt-2.5 rounded-2xl border border-brand-200 bg-gradient-to-b from-brand-50 to-panel px-4 py-3.5 shadow-[0_12px_28px_-18px_rgb(29_78_216/0.7)]"
    >
      <p className="eyebrow !text-brand-600">Waiting for your approval</p>
      {rec ? (
        <>
          <p className="mt-1.5 text-[14px] font-medium leading-snug tracking-[-0.01em]">{rec.title}</p>
          <p className="num mt-1 text-[12px] leading-snug text-fg-2">
            {saved !== null && saved > 0.0005 && <>Saves {num(saved, 2)} m³ of water over {rec.outcome!.horizon_h} h · </>}
            {checks.length > 0 && (
              <span className={passed === checks.length ? "text-ok" : "text-fault"}>
                {passed} of {checks.length} safety checks passed
              </span>
            )}
          </p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" className="flex-1" loading={pending === "approve"} onClick={() => approve(rec.id)}>
              Approve simulated action
            </Button>
            <Button size="sm" variant="outline" loading={pending === "reject"} onClick={() => reject()}>
              Reject
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1.5 text-[13px] leading-snug text-fg-2">{prose(plan.rationale)}</p>
          <Button size="sm" variant="outline" className="mt-3 w-full" loading={pending === "reject"} onClick={() => reject()}>
            Close incident without action
          </Button>
        </>
      )}
    </section>
  );
}

function PlanBlock({ incident }: { incident: Incident }) {
  const plan = incident.plan!;
  const requestFocus = useTwinUi((s) => s.requestFocus);
  const [showAll, setShowAll] = useState(false);
  const rec = plan.interventions.find((i) => i.id === plan.recommended_id) ?? null;
  const others = plan.interventions.filter((i) => i.id !== plan.recommended_id);
  const decided = AFTER_DECISION.includes(incident.phase) || incident.phase === "executing";
  if (!rec) return null;

  return (
    <Block
      title={incident.executed ? "Approved plan" : decided ? "Plan, not applied" : "Plan details"}
      right={<Chip tone={plan.status === "recommended" ? "ok" : "plain"}>{plan.status === "recommended" ? "Validated" : "No action"}</Chip>}
    >
      {decided && <p className="mb-3 text-[13px] font-medium leading-snug">{rec.title}</p>}
      <ul className="flex flex-wrap gap-1.5" aria-label="Actions">
        {rec.actions.map((a, i) => (
          <li key={i}>
            <button
              type="button"
              disabled={!a.target}
              onClick={() => a.target && requestFocus(a.target)}
              className="rounded-lg border border-line bg-fg/[0.03] px-2 py-1 font-mono text-[11px] transition-colors hover:border-brand-400 hover:bg-brand-50 disabled:hover:border-line disabled:hover:bg-fg/[0.03]"
            >
              {actionText(a)}
            </button>
          </li>
        ))}
      </ul>
      {!decided && (
        <>
          {rec.outcome && (
            <div className="mt-4">
              <OutcomeGrid o={rec.outcome} base={plan.baseline} />
              {rec.outcome.affected_levels.length > 0 && (
                <p className="mt-2 text-[12px] text-fg-2">Supply paused on {rec.outcome.affected_levels.join(", ")} until the repair.</p>
              )}
            </div>
          )}
          {rec.safety && (
            <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="Safety validation">
              {rec.safety.checks.map((c) => (
                <li
                  key={c.id}
                  title={c.detail}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]",
                    c.passed ? "border-ok/25 bg-ok/[0.07] text-fg" : "border-fault/40 bg-fault/10 text-fault",
                  )}
                >
                  {c.passed ? <CheckIcon className="size-3 text-ok" aria-label="Passed" /> : <X className="size-3" aria-label="Failed" />}
                  {c.label}
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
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
                <ul className="mt-3 space-y-2.5">
                  {others.map((i) => {
                    const rej = plan.rejected.find((r) => r.id === i.id);
                    const failed = i.safety && !i.safety.passed;
                    return (
                      <li key={i.id} className="text-[12px] leading-snug">
                        <p className="flex items-start justify-between gap-2">
                          <span className="font-medium">{i.title}</span>
                          <Chip tone={failed ? "fault" : "plain"} className="shrink-0">
                            {failed ? "Rejected" : i.pareto ? "Pareto" : i.outcome ? "Dominated" : "Not run"}
                          </Chip>
                        </p>
                        {(rej || failed) && <p className="mt-1 text-fault">{rej?.reason ?? i.safety?.violations.join("; ")}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Block>
  );
}

/**
 * The report button. A click fetches the PDF and hands it to the browser as a file, because a
 * plain link can be answered by a backend copy that does not hold the run (see `api.report`).
 * It stays a link, so a new tab and "save link as" still have an address to open.
 */
function ReportLink({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const busy = state === "busy";

  const download = async (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (busy) return;
    setState("busy");
    try {
      saveFile(await api.report(sessionId), api.reportName(sessionId));
      setState("idle");
    } catch {
      setState("failed");
    }
  };

  return (
    <div>
      <a
        href={api.reportUrl(sessionId)}
        download={api.reportName(sessionId)}
        onClick={download}
        aria-busy={busy || undefined}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-brand-600 to-brand-700 px-4 text-[13px] font-medium text-white shadow-[0_10px_22px_-10px_rgb(37_99_235/0.75),inset_0_1px_0_rgb(255_255_255/0.2)] transition-[filter] hover:brightness-110"
      >
        {busy ? <Spinner className="size-4" /> : <Download className="size-4" aria-hidden />}
        Download incident report (PDF)
      </a>
      {state === "failed" && (
        <p role="alert" className="mt-2 text-center text-[12px] leading-snug text-fault">
          The report did not download. Press the button again.
        </p>
      )}
    </div>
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
      .slice(0, 3)
      .map(([id, p]) => ({ id, p, label: elementLabel(idx, kindOf(idx, id) ?? "pipe", id) }));
  }, [idx, suspects]);

  if (!incident) return <Welcome />;

  const inv = incident.investigation;
  const a = incident.anomaly;
  const focus = (id: string) => {
    if (!idx) return;
    const kind = kindOf(idx, id);
    setXray(true);
    if (kind) select({ type: kind, id });
    requestFocus(id);
  };
  const awaiting = incident.phase === "awaiting_approval" && !!incident.plan;
  const canReveal = !incident.truth && AFTER_DECISION.includes(incident.phase);
  const recent = events.filter((e) => e.type !== "tool_call").slice(-2).reverse();
  type Row = { id: string; p: number; label: string; kind?: "leak" | "demand_surge" };
  const ranked: Row[] | null = inv?.ranking.slice(0, 3).map((h) => ({ id: h.element_id, p: h.probability, label: h.label, kind: h.kind })) ?? null;
  const rows: Row[] = ranked ?? live;

  return (
    <div className="pb-3">
      <Progress phase={incident.phase} />
      {awaiting && <Decision incident={incident} />}

      <div className="space-y-2.5 px-3 pt-2.5">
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
                      <td className="py-1.5 pl-2 text-right">{num(m.predicted_after, 2)}</td>
                      <td className="py-1.5 pl-2 text-right">{num(m.observed_after, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Block>
        )}

        <ImpactBlock />

        {(canReveal || incident.truth) && (
          <Block title="Ground truth">
            {!incident.truth ? (
              <Button size="sm" variant="outline" className="w-full" loading={pending === "reveal"} onClick={() => reveal()}>
                <Eye className="size-3.5" aria-hidden />
                Reveal actual leak
              </Button>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 text-[12px]">
                  <div className="rounded-xl border border-line bg-fg/[0.025] p-3">
                    <p className="eyebrow">Predicted</p>
                    <p className="mt-1.5 font-medium leading-snug">{incident.comparison?.predicted_label ?? "No single suspect"}</p>
                    <p className="num mt-0.5 text-[10.5px] text-fg-2">{incident.comparison?.predicted_id ?? "—"}</p>
                  </div>
                  <div className="rounded-xl border border-line bg-fg/[0.025] p-3">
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
          <ReportLink key={incident.session_id} sessionId={incident.session_id} />
        )}

        {incident.plan && <PlanBlock incident={incident} />}

        {(inv || a || incident.phase === "investigating") && (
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
            {a && (
              <p className="num mb-2.5 text-[12px] text-fg-2">
                Alarm {a.clock} · score <span className="text-warn">{num(a.score, 1)}</span> against a limit of {num(a.threshold, 1)}
              </p>
            )}
            {inv && <p className="line-clamp-3 text-[13px] leading-relaxed">{prose(inv.conclusion)}</p>}
            {!inv && recent.length > 0 && (
              <ul className="space-y-1 text-[12px] leading-snug text-fg-2" aria-live="polite">
                {recent.map((e) => (
                  <li key={e.id} className="truncate first:text-fg" title={e.title}>
                    {e.title}
                  </li>
                ))}
              </ul>
            )}

            {rows.length > 0 && (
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
                    <div className="mt-1">
                      <Bar value={h.p} tone={h.kind === "demand_surge" ? "water" : "warn"} />
                    </div>
                  </li>
                ))}
              </ol>
            )}

            {inv && inv.measurements.length > 0 && (
              <details className="group mt-4 border-t border-line pt-3">
                <summary className="flex cursor-pointer list-none items-center justify-between text-[12px] text-fg-2 hover:text-fg">
                  <span>
                    {inv.measurements.length} reading{inv.measurements.length === 1 ? "" : "s"} requested · {num(inv.cost_min, 0)} technician-min
                  </span>
                  <span aria-hidden className="transition-transform group-open:rotate-180">
                    ⌄
                  </span>
                </summary>
                <ol className="mt-2 space-y-1.5">
                  {inv.measurements.map((m, i) => (
                    <li key={m.sensor_id + i} className="flex items-baseline justify-between gap-2 text-[12px] leading-snug">
                      <button type="button" onClick={() => focus(m.sensor_id)} className="truncate text-left hover:underline" title={m.label}>
                        {m.label}
                      </button>
                      <span className="num shrink-0 text-fg-2">
                        {num(m.value, 2)} {m.unit}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </Block>
        )}
      </div>
    </div>
  );
}
