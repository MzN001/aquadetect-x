"use client";

// The pipe view's data, shared by the Inspect panel and the larger view, and the larger view itself:
// a window over the page. Both read the same live state, so they move with the simulation.
import * as Dialog from "@radix-ui/react-dialog";
import { MousePointerClick, X } from "lucide-react";
import { useMemo } from "react";
import { num, pct } from "@/lib/format";
import { indexNetwork, pipeFlow } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import { Hologram, holoScene, holoVelocity, type HoloDamage } from "./Hologram";

type HologramProps = Parameters<typeof Hologram>[0];

/** What the pipe view shows for the current selection, or null when there is nothing to show. */
export function useHologramProps(): Omit<HologramProps, "variant" | "onOpen"> | null {
  const network = useAqx((s) => s.network);
  const twin = useAqx((s) => s.twin);
  const incident = useAqx((s) => s.incident);
  const selection = useTwinUi((s) => s.selection);
  const idx = useMemo(() => (network ? indexNetwork(network) : null), [network]);
  // the geometry is built once per selection; only its flow speed and damage follow the ticks
  const holo = useMemo(() => (idx && selection ? holoScene(idx, selection.type, selection.id) : null), [idx, selection]);
  if (!idx || !selection || !holo) return null;
  const { type, id } = selection;

  // one line under the view: what it is and what it is doing
  const stats = (() => {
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

  // Damage on the pipe the view shows. What it may say follows what is known at this moment:
  // before the reveal only the agents' belief (amber) or their located leak (red, at mid-pipe, where
  // the model puts its leaks); the actual point and size only once the operator has revealed them.
  const damage = ((): HoloDamage | null => {
    const pipeId = holo.flowPipe;
    const pipe = pipeId ? idx.pipe.get(pipeId) : null;
    if (!pipeId || !pipe || !holo.ends) return null;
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

  return {
    scene: holo,
    velocity: holoVelocity(idx, twin, holo.flowPipe),
    stats,
    title: id,
    name:
      type === "pipe"
        ? idx.pipe.get(id)?.label
        : type === "valve"
          ? idx.valve.get(id)?.label
          : type === "sensor"
            ? idx.sensor.get(id)?.label
            : type === "node"
              ? idx.node.get(id)?.label
              : idx.net.pumps[0]?.label,
    readouts,
    damage,
    label: type === "pipe" ? "Pipe view" : type === "node" ? "Fixture view" : `${type} view`,
  };
}

/**
 * The larger pipe view: a window over the page, not a separate browser window. It reads the same
 * live state as the panel, so its numbers and damage move with the simulation while it is open.
 */
export function PipeViewDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const props = useHologramProps();
  const damage = props?.damage ?? null;
  const rate = damage?.lines.find(([k]) => k === "Leak rate" || k === "Est. loss")?.[1];
  const headline = damage ? `${damage.title}${rate && rate !== "—" ? ` · ${rate}` : ""}` : (props?.name ?? "Pipe view");
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="aqx-fade fixed inset-0 z-[100] bg-[#0f1b2d]/50 backdrop-blur-[2px]" />
        <Dialog.Content className="aqx-pop fixed left-1/2 top-1/2 z-[101] flex max-h-[94svh] w-[min(1080px,95vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-white p-5 text-fg shadow-[0_30px_80px_-24px_rgb(8_18_38/0.55)] outline-none sm:p-6">
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="truncate text-[12.5px] text-fg-2">
                <span className="num">{props?.title ?? "—"}</span>
                {props?.name ? ` · ${props.name}` : ""}
              </p>
              <Dialog.Title className="mt-1 text-[22px] font-semibold leading-tight tracking-[-0.02em]">{headline}</Dialog.Title>
            </div>
            <Dialog.Close
              aria-label="Close the larger view"
              className="grid size-9 shrink-0 place-items-center rounded-lg border border-line text-fg-2 transition-colors hover:border-brand-300 hover:text-fg"
            >
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </header>
          <div className="mt-4 h-[min(560px,64svh)] min-h-[320px]">
            {props ? (
              <Hologram {...props} variant="dialog" />
            ) : (
              <div className="grid h-full place-items-center rounded-2xl bg-[#081226] text-center text-[#bae6fd]">
                <div>
                  <MousePointerClick className="mx-auto size-7" aria-hidden />
                  <p className="mt-3 text-[14px]">Click a pipe, valve or sensor in the twin to show it here.</p>
                </div>
              </div>
            )}
          </div>
          <Dialog.Description className="mt-3 text-[13px] leading-relaxed text-fg-2">
            An illustration drawn from this simulation&rsquo;s readings on a representative network, not a scan of the building. Drag to
            turn it, scroll to zoom.
          </Dialog.Description>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
