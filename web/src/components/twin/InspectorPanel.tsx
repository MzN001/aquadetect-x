"use client";

import { Crosshair, MousePointerClick, ScanEye } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Chip, Switch } from "@/components/ui/Controls";
import { num, pct } from "@/lib/format";
import { indexNetwork, pipeFlow } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import { Hologram, holoScene, holoVelocity, type HoloDamage } from "./Hologram";

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="text-[12.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[42%_1fr] gap-3 border-t border-line py-2 first:border-t-0">
          <dt className="text-fg-2">{k}</dt>
          <dd className="num min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const CARD = "rounded-2xl border border-line bg-white/80 shadow-[0_1px_2px_rgb(15_27_45/0.04)]";

function Head({ kind, id, label, children }: { kind: string; id: string; label: string; children?: ReactNode }) {
  return (
    <header className={`${CARD} p-4`}>
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">{kind}</p>
        <span className="num rounded-full bg-fg/[0.05] px-2 py-0.5 text-[10.5px] text-fg-2">{id}</span>
      </div>
      <h3 className="mt-2 text-[17px] font-semibold leading-snug tracking-[-0.02em]">{label}</h3>
      {children && <div className="mt-2.5 flex flex-wrap gap-1.5">{children}</div>}
    </header>
  );
}

export function InspectorPanel() {
  const network = useAqx((s) => s.network);
  const twin = useAqx((s) => s.twin);
  const incident = useAqx((s) => s.incident);
  const { selection, trace, setTrace, requestFocus, xray, setXray } = useTwinUi();
  const idx = useMemo(() => (network ? indexNetwork(network) : null), [network]);
  // the hologram's geometry is built once per selection; only its flow speed follows the ticks
  const holo = useMemo(() => (idx && selection ? holoScene(idx, selection.type, selection.id) : null), [idx, selection]);

  if (!network || !idx) return <p className="px-4 py-8 text-[12.5px] text-fg-2">Loading the network definition…</p>;

  if (!selection) {
    return (
      <div className="p-3">
        <div className={`${CARD} px-5 py-7 text-center`}>
          <span aria-hidden className="mx-auto grid size-11 place-items-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100">
            <MousePointerClick className="size-5" />
          </span>
          <p className="mt-3 text-[15px] font-semibold tracking-[-0.01em]">Nothing selected</p>
          <p className="mx-auto mt-1.5 max-w-[32ch] text-[12.5px] leading-relaxed text-fg-2">
            {xray
              ? "Click a pipe, valve, sensor or fixture group in the model to read its simulated values."
              : "Switch on X-ray to open the facade, then click any pipe, valve, sensor or fixture group."}
          </p>
          {!xray && (
            <button
              type="button"
              onClick={() => setXray(true)}
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl border border-brand-200 bg-brand-50/80 px-3.5 text-[12.5px] font-medium text-brand-700 transition-colors hover:border-brand-300 hover:bg-brand-50"
            >
              <ScanEye className="size-3.5" aria-hidden />
              Switch on X-ray
            </button>
          )}
        </div>
      </div>
    );
  }

  const { type, id } = selection;
  const suspect = twin?.suspects[id];
  // one line under the hologram: what it is and what it is doing
  const holoStats = (() => {
    if (type === "pipe") {
      const pp = idx.pipe.get(id);
      const ff = pipeFlow(idx, twin, id);
      return pp ? `Ø ${num(pp.diameter_mm, 0)} mm · ${num(pp.length, 1)} m${ff ? ` · ${num(Math.abs(ff.q), 3)} L/s` : ""}` : undefined;
    }
    if (type === "valve") {
      const vv = idx.valve.get(id);
      return vv ? `${vv.type === "prv" ? "Pressure-reducing" : "Isolation"} · ${twin?.valves[id] ?? vv.normal} · on ${vv.pipe}` : undefined;
    }
    if (type === "sensor") {
      const ss = idx.sensor.get(id);
      const live = twin?.telemetry[id];
      return ss ? `${ss.kind} · ${live ? `${num(live.value, 3)} ${ss.unit}` : ss.mode === "on_demand" ? "read on demand" : "no reading"}` : undefined;
    }
    if (type === "node") {
      const nn = idx.node.get(id);
      const pr = twin ? twin.node_p[idx.nodeIdx.get(id)!] : null;
      return nn ? `${nn.demand ? nn.demand.category : nn.kind}${pr !== null ? ` · ${num(pr, 1)} m of pressure` : ""}` : undefined;
    }
    return twin ? `${num(twin.pump.flow_lps, 3)} L/s · ${num(twin.pump.head_m, 1)} m head` : undefined;
  })();
  // Damage on the pipe the hologram shows. What it may say follows what is known at this moment:
  // before the reveal only the agents' belief (amber) or their located leak (red, at mid-pipe, where
  // the model puts its leaks); the actual point and size only once the operator has revealed them.
  const damage = ((): HoloDamage | null => {
    const pipeId = holo?.flowPipe;
    const pipe = pipeId ? idx.pipe.get(pipeId) : null;
    if (!pipeId || !pipe || !holo?.ends) return null;
    const isolated = !!pipeFlow(idx, twin, pipeId)?.closed;
    const state: [string, string] = ["Status", isolated ? "isolated, no flow" : "water escaping"];
    const truth = incident?.truth;
    if (truth?.kind === "leak" && truth.element_id === pipeId) {
      const at = truth.position_fraction ?? 0.5;
      return {
        level: "confirmed",
        fraction: at,
        title: isolated ? "Leak isolated" : "Pipe leak, confirmed",
        lines: [
          ["Where", `${pct(at, 0)} along from ${pipe.from}`],
          ["Leak rate", truth.magnitude_lps !== null ? `${num(truth.magnitude_lps, 3)} L/s` : "—"],
          state,
        ],
        isolated,
      };
    }
    const inv = incident?.investigation;
    const top = inv?.ranking[0];
    if (inv?.status === "localized" && top?.kind === "leak" && top.element_id === pipeId)
      return {
        level: "located",
        fraction: 0.5,
        title: isolated ? "Leak isolated" : "Leak located",
        lines: [
          ["Confidence", pct(top.probability, 0)],
          ["Est. loss", `${num(top.best_magnitude_lps, 3)} L/s`],
          isolated ? state : ["Where", "this pipe; exact point on site"],
        ],
        isolated,
      };
    const belief = twin?.suspects[pipeId] ?? 0;
    if (belief > 0.05) {
      const h = inv?.ranking.find((x) => x.element_id === pipeId);
      return {
        level: "suspect",
        fraction: 0.5,
        title: "Suspected leak",
        lines: [
          ["Agent belief", pct(belief, 0)],
          ...(h ? ([["Est. loss", `${num(h.best_magnitude_lps, 3)} L/s`]] as [string, string][]) : []),
          ["Status", "under investigation"],
        ],
        isolated: false,
      };
    }
    return null;
  })();
  const readouts = ((): [string, string][] => {
    if (type === "pipe") {
      const ff = pipeFlow(idx, twin, id);
      return ff ? [["Flow", `${num(Math.abs(ff.q), 3)} L/s`], ["Pressure", `${num(Math.max(ff.p_from, ff.p_to), 1)} m`]] : [];
    }
    if (type === "valve") return [["State", twin?.valves[id] ?? idx.valve.get(id)?.normal ?? "—"]];
    if (type === "sensor") {
      const live = twin?.telemetry[id];
      const s = idx.sensor.get(id);
      return live && s ? [["Reading", `${num(live.value, 3)} ${s.unit}`], ["Deviation", `${num(live.z, 1)} σ`]] : [];
    }
    return [];
  })();
  const hologram = holo && (
    <Hologram
      scene={holo}
      velocity={holoVelocity(idx, twin, holo.flowPipe)}
      stats={holoStats}
      title={id}
      readouts={readouts}
      damage={damage}
      label={type === "pipe" ? "Pipe hologram" : type === "node" ? "Fixture hologram" : `${type} hologram`}
    />
  );
  const tools = (
    <div className={`${CARD} px-4 py-3`}>
      <Switch checked={trace} onChange={setTrace} label="Trace supply route" hint="Follow the simulated flow back to the pump" />
      <button
        type="button"
        onClick={() => requestFocus(id)}
        className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-[12px] font-medium text-fg-2 transition-colors hover:border-brand-300 hover:text-fg"
      >
        <Crosshair className="size-3.5" aria-hidden />
        Centre the camera here
      </button>
    </div>
  );
  const body = (rows: [string, ReactNode][]) => (
    <>
      <div className={`${CARD} px-4 py-1`}>
        <Rows rows={rows} />
      </div>
      {tools}
    </>
  );

  if (type === "pipe") {
    const p = idx.pipe.get(id);
    if (!p) return null;
    const f = pipeFlow(idx, twin, id);
    const valves = idx.valvesOnPipe.get(id) ?? [];
    return (
      <div className="space-y-2.5 p-3">
        <Head kind={`Pipe · ${p.kind}`} id={p.id} label={p.label}>
          {f?.closed && <Chip tone="warn">No flow path</Chip>}
          {suspect !== undefined && suspect > 0.005 && <Chip tone="warn">Suspect {pct(suspect)}</Chip>}
          {incident?.truth?.element_id === id && <Chip tone="fault">Actual leak</Chip>}
          {!p.leak_candidate && <Chip>Exposed plant pipe</Chip>}
        </Head>
        {hologram}
        {body([
          ["Flow", f ? `${num(Math.abs(f.q), 3)} L/s ${f.q >= 0 ? `→ ${p.to}` : `→ ${p.from}`}` : "—"],
          ["Velocity", f ? `${num(f.v, 2)} m/s` : "—"],
          ["Pressure", f ? `${num(f.p_from, 1)} m at ${p.from}, ${num(f.p_to, 1)} m at ${p.to}` : "—"],
          ["Bore", `${num(p.diameter_mm, 0)} mm`],
          ["Length", `${num(p.length, 1)} m`],
          ["Level / zone", `${p.level ?? "Plant"} / ${p.zone}`],
          ["Valves", valves.length ? valves.map((v) => `${v.id} (${twin?.valves[v.id] ?? v.normal})`).join(", ") : "None"],
        ])}
      </div>
    );
  }

  if (type === "node") {
    const n = idx.node.get(id);
    if (!n) return null;
    const p = twin ? twin.node_p[idx.nodeIdx.get(id)!] : null;
    const min = network.hydraulics.constraints.min_service_pressure_m;
    return (
      <div className="space-y-2.5 p-3">
        <Head kind={n.kind === "demand" ? "Fixture group" : n.kind === "reservoir" ? "Break tank" : "Junction"} id={n.id} label={n.label}>
          {n.demand?.protected && <Chip tone="water">Protected service</Chip>}
          {n.kind === "demand" && p !== null && <Chip tone={p >= min ? "ok" : "fault"}>{p >= min ? "Served" : "Below minimum"}</Chip>}
          {suspect !== undefined && suspect > 0.005 && <Chip tone="warn">Demand suspect {pct(suspect)}</Chip>}
        </Head>
        {hologram}
        {body([
          ["Pressure", p !== null ? `${num(p, 1)} m` : "—"],
          ["Elevation", `${num(n.elevation, 1)} m`],
          ...(n.demand
            ? ([
                ["Use", n.demand.category],
                ["Mean demand", `${num(n.demand.base_lps, 3)} L/s`],
                ["Minimum service", `${min} m`],
              ] as [string, ReactNode][])
            : []),
          ...(n.head !== undefined ? ([["Water level", `${num(n.head, 1)} m`]] as [string, ReactNode][]) : []),
          ["Level / zone", `${n.level ?? "Plant"} / ${n.zone ?? "—"}`],
        ])}
      </div>
    );
  }

  if (type === "valve") {
    const v = idx.valve.get(id);
    if (!v) return null;
    const state = twin?.valves[id] ?? v.normal;
    const changed = state !== v.normal;
    return (
      <div className="space-y-2.5 p-3">
        <Head kind={v.type === "prv" ? "Pressure-reducing valve" : "Isolation valve"} id={v.id} label={v.label}>
          <Chip tone={changed ? "warn" : "plain"}>{state}</Chip>
          {changed && <Chip>Normally {v.normal}</Chip>}
        </Head>
        {hologram}
        {body([
          ["State", state],
          ["Normal position", v.normal],
          ["On pipe", `${v.pipe}, ${v.at} end`],
          ...(v.setting_m !== undefined ? ([["Setpoint", `${v.setting_m} m`]] as [string, ReactNode][]) : []),
          ["Level / zone", `${v.level ?? "Plant"} / ${v.zone}`],
        ])}
      </div>
    );
  }

  if (type === "sensor") {
    const s = idx.sensor.get(id);
    if (!s) return null;
    const live = twin?.telemetry[id];
    const read = incident?.investigation?.measurements.find((m) => m.sensor_id === id);
    return (
      <div className="space-y-2.5 p-3">
        <Head kind={s.mode === "telemetry" ? "Live sensor" : "On-demand test point"} id={s.id} label={s.label}>
          {live && Math.abs(live.z) >= 3 && <Chip tone="warn">{num(live.z, 1)}σ off expected</Chip>}
          {read && <Chip tone="water">Read by the agent</Chip>}
        </Head>
        {hologram}
        {body([
          ...(live
            ? ([
                ["Reading", `${num(live.value, 3)} ${s.unit}`],
                ["Expected", `${num(live.expected, 3)} ${s.unit}`],
                ["Deviation", `${num(live.z, 2)} σ`],
              ] as [string, ReactNode][])
            : read
              ? ([
                  ["Reading", `${num(read.value, 3)} ${s.unit}`],
                  ["No-fault value", `${num(read.expected_no_fault, 3)} ${s.unit}`],
                  ["Information gained", `${num(read.eig_bits, 2)} bit expected`],
                ] as [string, ReactNode][])
              : ([["Reading", "Not read. An agent must request it."]] as [string, ReactNode][])),
          ["Measures", `${s.kind} on ${s.target.id}`],
          ...(s.mode === "on_demand" ? ([["Cost to read", `${s.cost_min} technician-minutes`]] as [string, ReactNode][]) : []),
          ["Level / zone", `${s.level ?? "Plant"} / ${s.zone}`],
        ])}
      </div>
    );
  }

  const pump = network.pumps[0];
  return (
    <div className="space-y-2.5 p-3">
      <Head kind="Booster pump" id={pump.id} label={pump.label}>
        <Chip tone={twin && twin.pump.flow_lps > 0.001 ? "ok" : "plain"}>{twin && twin.pump.flow_lps > 0.001 ? "Running" : "No data"}</Chip>
      </Head>
      {body([
        ["Speed", twin ? `${num(twin.pump.speed * 100, 0)}% of rated` : `${num(pump.speed.default * 100, 0)}% default`],
        ["Flow", twin ? `${num(twin.pump.flow_lps, 3)} L/s` : "—"],
        ["Head", twin ? `${num(twin.pump.head_m, 1)} m` : "—"],
        ["Electrical power", twin ? `${num(twin.pump.power_kw, 2)} kW` : "—"],
        ["Pump efficiency", twin ? pct(twin.pump.efficiency, 0) : "—"],
      ])}
    </div>
  );
}
