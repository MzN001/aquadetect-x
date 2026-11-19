"use client";

// The pipe view, either in the Inspect panel or popped out into its own browser window. Both read
// the same live state, so the window follows whatever is selected in the twin, tick by tick.
import { MousePointerClick } from "lucide-react";
import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { num, pct } from "@/lib/format";
import { indexNetwork, pipeFlow } from "@/lib/network";
import { useAqx, useTwinUi } from "@/lib/store";
import { Hologram, holoScene, holoVelocity, type HoloDamage } from "./Hologram";

type HologramProps = Parameters<typeof Hologram>[0];

/** What the pipe view shows for the current selection, or null when there is nothing to show. */
export function useHologramProps(): Omit<HologramProps, "win" | "onPopOut"> | null {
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
    readouts,
    damage,
    label: type === "pipe" ? "Pipe view" : type === "node" ? "Fixture view" : `${type} view`,
  };
}

const ROOT_ID = "aqx-pipe-view";

/**
 * Opens (or brings forward) the pipe-view window and gives it this page's styles. Called from the
 * click itself, so the browser lets the window open. Returns null when the browser blocks it.
 */
export function openHologramWindow(): Window | null {
  const w = window.open("", "aqx-pipe-view", "popup=yes,width=1180,height=780");
  if (!w) return null;
  const d = w.document;
  if (!d.getElementById(ROOT_ID)) {
    d.title = "Pipe view · AquaDetect X";
    const meta = d.createElement("meta");
    meta.name = "viewport";
    meta.content = "width=device-width, initial-scale=1";
    d.head.appendChild(meta);
    // the same stylesheets and font classes as this page, so the view looks the same in its window
    document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style').forEach((node) => {
      const copy = node.cloneNode(true) as HTMLLinkElement | HTMLStyleElement;
      if (copy instanceof HTMLLinkElement) copy.href = (node as HTMLLinkElement).href;
      d.head.appendChild(copy);
    });
    d.documentElement.className = document.documentElement.className;
    d.body.className = document.body.className;
    d.body.style.margin = "0";
    d.body.style.background = "#081226";
    const root = d.createElement("div");
    root.id = ROOT_ID;
    root.style.cssText = "position:fixed;inset:0;padding:12px;box-sizing:border-box";
    d.body.appendChild(root);
  }
  w.focus();
  return w;
}

function titleWindow(w: Window, title: string) {
  w.document.title = title;
}

/** Lives on the twin page; renders the pipe view into its window while one is open. */
export function HologramWindow() {
  const win = useTwinUi((s) => s.holoWindow);
  const props = useHologramProps();

  // closing the window by hand puts the view back in the panel
  useEffect(() => {
    if (!win) return;
    const gone = () => {
      if (useTwinUi.getState().holoWindow === win) useTwinUi.getState().setHoloWindow(null);
    };
    win.addEventListener("pagehide", gone);
    const check = setInterval(() => win.closed && gone(), 800);
    return () => {
      win.removeEventListener("pagehide", gone);
      clearInterval(check);
    };
  }, [win]);

  // leaving the twin page closes the window with it
  useEffect(
    () => () => {
      const w = useTwinUi.getState().holoWindow;
      if (w && !w.closed) w.close();
      useTwinUi.getState().setHoloWindow(null);
    },
    [],
  );

  const id = props?.title;
  useEffect(() => {
    if (win && !win.closed) titleWindow(win, id ? `${id} · Pipe view · AquaDetect X` : "Pipe view · AquaDetect X");
  }, [win, id]);

  const root = win && !win.closed ? win.document.getElementById(ROOT_ID) : null;
  if (!win || !root) return null;
  return createPortal(
    props ? (
      <Hologram {...props} win={win} onPopOut={() => win.close()} />
    ) : (
      <div className="grid h-full place-items-center text-center text-[#bae6fd]">
        <div>
          <MousePointerClick className="mx-auto size-7" aria-hidden />
          <p className="mt-3 font-mono text-[12px] uppercase tracking-[0.14em]">Nothing selected</p>
          <p className="mt-1.5 text-[14px] text-[#e0f2fe]">Click a pipe, valve or sensor in the twin to show it here.</p>
        </div>
      </div>
    ),
    root,
  );
}
