"use client";

import { Crosshair } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Chip, Switch } from "@/components/ui/Controls";
import { num, pct } from "@/lib/format";
import { indexNetwork, pipeFlow } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";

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

function Head({ kind, id, label, children }: { kind: string; id: string; label: string; children?: ReactNode }) {
  return (
    <header className="border-b border-line px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">{kind}</p>
        <span className="num text-[11px] text-fg-2">{id}</span>
      </div>
      <h3 className="mt-2 text-[17px] font-medium leading-snug tracking-[-0.02em]">{label}</h3>
      {children && <div className="mt-2.5 flex flex-wrap gap-1.5">{children}</div>}
    </header>
  );
}

export function InspectorPanel() {
  const network = useAqx((s) => s.network);
  const building = useAqx((s) => s.building);
  const twin = useAqx((s) => s.twin);
  const incident = useAqx((s) => s.incident);
  const { selection, trace, setTrace, requestFocus, xray, setXray } = useTwinUi();
  const idx = useMemo(() => (network ? indexNetwork(network) : null), [network]);

  if (!network || !idx) return <p className="px-4 py-8 text-[12.5px] text-fg-2">Loading the network definition…</p>;

  if (!selection) {
    return (
      <div>
        <div className="px-4 py-6">
          <p className="text-[15px] font-medium tracking-[-0.01em]">Nothing selected</p>
          <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">
            {xray
              ? "Click a pipe, valve, sensor or fixture group in the model to read its simulated values."
              : "Switch on X-ray to open the facade, then click any pipe, valve, sensor or fixture group."}
          </p>
          {!xray && (
            <button type="button" onClick={() => setXray(true)} className="mt-3 text-[12.5px] font-medium underline underline-offset-2">
              Switch on X-ray
            </button>
          )}
        </div>
        <section className="border-t border-line px-4 py-4">
          <h3 className="eyebrow mb-1">Floor directory</h3>
          <p className="mb-3 text-[11.5px] leading-relaxed text-fg-2">
            Only uses marked published come from the university. The rest are assumed simulation zones.
          </p>
          <ul className="text-[12.5px]">
            {[...network.levels].reverse().map((lv) => (
              <li key={lv.id} className="grid grid-cols-[2.4rem_1fr_auto] items-baseline gap-2 border-t border-line py-1.5">
                <span className="num text-fg-2">{lv.id}</span>
                <span className="truncate" title={lv.use}>
                  {lv.use}
                </span>
                <span className={lv.documented ? "eyebrow !text-ok" : "eyebrow"}>{lv.documented ? "Published" : "Assumed"}</span>
              </li>
            ))}
          </ul>
          {building && <p className="mt-3 text-[11.5px] leading-relaxed text-fg-2">{building.disclaimer}</p>}
        </section>
      </div>
    );
  }

  const { type, id } = selection;
  const suspect = twin?.suspects[id];
  const tools = (
    <div className="border-t border-line px-4 py-3">
      <Switch checked={trace} onChange={setTrace} label="Trace supply route" hint="Follow the simulated flow back to the pump" />
      <button type="button" onClick={() => requestFocus(id)} className="mt-2 inline-flex items-center gap-1.5 text-[12px] text-fg-2 hover:text-fg">
        <Crosshair className="size-3.5" aria-hidden />
        Centre the camera here
      </button>
    </div>
  );
  const body = (rows: [string, ReactNode][]) => (
    <>
      <div className="px-4 py-1">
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
      <div>
        <Head kind={`Pipe · ${p.kind}`} id={p.id} label={p.label}>
          {f?.closed && <Chip tone="warn">No flow path</Chip>}
          {suspect !== undefined && suspect > 0.005 && <Chip tone="warn">Suspect {pct(suspect)}</Chip>}
          {incident?.truth?.element_id === id && <Chip tone="fault">Actual leak</Chip>}
          {!p.leak_candidate && <Chip>Exposed plant pipe</Chip>}
        </Head>
        {body([
          ["Flow", f ? `${num(Math.abs(f.q), 3)} L/s ${f.q >= 0 ? `→ ${p.to}` : `→ ${p.from}`}` : "—"],
          ["Velocity", f ? `${num(f.v, 2)} m/s` : "—"],
          ["Pressure", f ? `${num(f.p_from, 1)} m at ${p.from}, ${num(f.p_to, 1)} m at ${p.to}` : "—"],
          ["Bore", `${num(p.diameter_mm, 0)} mm`],
          ["Length", `${num(p.length, 1)} m`],
          ["Roughness", `${p.roughness_mm} mm`],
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
      <div>
        <Head kind={n.kind === "demand" ? "Fixture group" : n.kind === "reservoir" ? "Break tank" : "Junction"} id={n.id} label={n.label}>
          {n.demand?.protected && <Chip tone="water">Protected service</Chip>}
          {n.kind === "demand" && p !== null && <Chip tone={p >= min ? "ok" : "fault"}>{p >= min ? "Served" : "Below minimum"}</Chip>}
          {suspect !== undefined && suspect > 0.005 && <Chip tone="warn">Demand suspect {pct(suspect)}</Chip>}
        </Head>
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
      <div>
        <Head kind={v.type === "prv" ? "Pressure-reducing valve" : "Isolation valve"} id={v.id} label={v.label}>
          <Chip tone={changed ? "warn" : "plain"}>{state}</Chip>
          {changed && <Chip>Normally {v.normal}</Chip>}
        </Head>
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
      <div>
        <Head kind={s.mode === "telemetry" ? "Live sensor" : "On-demand test point"} id={s.id} label={s.label}>
          {live && Math.abs(live.z) >= 3 && <Chip tone="warn">{num(live.z, 1)}σ off expected</Chip>}
          {read && <Chip tone="water">Read by the agent</Chip>}
        </Head>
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
          ["Noise (1σ)", `${s.noise.abs} ${s.unit}${s.noise.rel ? ` + ${num(s.noise.rel * 100, 1)}%` : ""}`],
          ...(s.mode === "on_demand" ? ([["Cost to read", `${s.cost_min} technician-minutes`]] as [string, ReactNode][]) : []),
          ["Level / zone", `${s.level ?? "Plant"} / ${s.zone}`],
        ])}
      </div>
    );
  }

  const pump = network.pumps[0];
  return (
    <div>
      <Head kind="Booster pump" id={pump.id} label={pump.label}>
        <Chip tone={twin && twin.pump.flow_lps > 0.001 ? "ok" : "plain"}>{twin && twin.pump.flow_lps > 0.001 ? "Running" : "No data"}</Chip>
      </Head>
      {body([
        ["Speed", twin ? `${num(twin.pump.speed * 100, 0)}% of rated` : `${num(pump.speed.default * 100, 0)}% default`],
        ["Flow", twin ? `${num(twin.pump.flow_lps, 3)} L/s` : "—"],
        ["Head", twin ? `${num(twin.pump.head_m, 1)} m` : "—"],
        ["Electrical power", twin ? `${num(twin.pump.power_kw, 2)} kW` : "—"],
        ["Pump efficiency", twin ? pct(twin.pump.efficiency, 0) : "—"],
        ["Speed limits", `${num(pump.speed.min * 100, 0)}–${num(pump.speed.max * 100, 0)}%`],
        ["Curve at full speed", pump.curve.map(([q, h]) => `${q} L/s @ ${h} m`).join(", ")],
        ["Best efficiency", `${pct(pump.efficiency.bep_efficiency, 0)} at ${pump.efficiency.bep_flow_lps} L/s`],
      ])}
    </div>
  );
}
