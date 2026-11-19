// Water use, as the building's meters and the twin's demand model see it.
//
// Metered: the main inflow and the four riser meters, every simulated tick (five minutes).
// Estimated: the split by floor, by use and by fixture group, from each group's base demand and
// the hourly pattern of its use (the same model the twin and the detector use). Nothing here reads
// the hidden plant.
import type { History, NetNode, Network } from "./types";

export const TICK_S = 300;
/** m³ carried by one five-minute tick at q L/s */
export const tickM3 = (q: number) => (q * TICK_S) / 1000;

export type Tower = "B" | "A";

export const USE_LABEL: Record<string, string> = {
  washroom: "Washrooms",
  pantry: "Pantries and fountains",
  lab: "Lab sinks",
  kitchen: "Cafeteria kitchen",
  ablution: "Ablution",
  safety: "Safety showers",
  roof: "Roof services",
};

/** Tower B is the campus; Tower A is the block's other wing on the same pump. */
export function towerOf(zone: string | null | undefined): Tower {
  const z = zone ?? "";
  if (z === "ROOF-CD" || /^R[CD]-S\d$/.test(z) || /^L\d\d-[CD]$/.test(z)) return "A";
  return "B";
}

export interface Group {
  id: string;
  label: string;
  level: string;
  tower: Tower;
  category: string;
  /** expected m³ over a whole day */
  dayM3: number;
}

/**
 * Expected use per hour of day, m³, from the hourly patterns. Demand moves linearly between the
 * hourly values (as in the backend's demand model), so an hour's mean is the mean of its two ends.
 */
function hourlyM3(baseLps: number, pattern: number[]): number[] {
  return pattern.map((p, h) => baseLps * ((p + pattern[(h + 1) % 24]) / 2) * 3.6);
}

export interface Model {
  groups: Group[];
  /** expected m³ per hour of day, whole block */
  hourly: number[];
  dayM3: number;
  byLevel: { level: string; B: number; A: number }[];
  byUse: { category: string; label: string; m3: number }[];
}

export function demandModel(net: Network): Model {
  const demand = net.nodes.filter((n): n is NetNode & { demand: NonNullable<NetNode["demand"]> } => n.kind === "demand" && !!n.demand);
  const hourly = new Array(24).fill(0);
  const groups: Group[] = [];
  for (const n of demand) {
    const pattern = net.demand_patterns[n.demand.category] ?? new Array(24).fill(1);
    const h = hourlyM3(n.demand.base_lps, pattern);
    h.forEach((v, i) => (hourly[i] += v));
    groups.push({
      id: n.id,
      label: n.label,
      level: n.level ?? "ROOF",
      tower: towerOf(n.zone),
      category: n.demand.category,
      dayM3: h.reduce((a, b) => a + b, 0),
    });
  }
  const levels = [...net.levels.map((l) => l.id), "ROOF"];
  const byLevel = levels.map((level) => ({
    level,
    B: groups.filter((g) => g.level === level && g.tower === "B").reduce((a, g) => a + g.dayM3, 0),
    A: groups.filter((g) => g.level === level && g.tower === "A").reduce((a, g) => a + g.dayM3, 0),
  }));
  const cats = [...new Set(groups.map((g) => g.category))];
  const byUse = cats
    .map((category) => ({ category, label: USE_LABEL[category] ?? category, m3: groups.filter((g) => g.category === category).reduce((a, g) => a + g.dayM3, 0) }))
    .sort((a, b) => b.m3 - a.m3);
  return { groups, hourly, dayM3: hourly.reduce((a, b) => a + b, 0), byLevel, byUse };
}

export interface Metered {
  /** start of the simulated day the latest tick is in, minutes */
  dayStart: number;
  /** metered and expected m³ per hour of that day; null where no tick has been recorded */
  hourly: (number | null)[];
  hourlyExpected: (number | null)[];
  m3: number;
  expectedM3: number;
  /** metered minus expected over the last hour, m³ */
  lastHourExcessM3: number;
  /** per riser meter: metered and expected m³ so far today */
  risers: Record<string, { m3: number; expectedM3: number }>;
  ticks: number;
}

/** What the meters recorded on the latest simulated day in the history. */
export function metered(history: History): Metered | null {
  const ts = history.sim_time_min;
  if (!ts.length) return null;
  const now = ts[ts.length - 1];
  const dayStart = Math.floor(now / 1440) * 1440;
  const hourly: (number | null)[] = new Array(24).fill(null);
  const hourlyExpected: (number | null)[] = new Array(24).fill(null);
  let m3 = 0;
  let expectedM3 = 0;
  let ticks = 0;
  const risers: Metered["risers"] = {};
  for (const id of Object.keys(history.risers ?? {})) risers[id] = { m3: 0, expectedM3: 0 };
  ts.forEach((t, i) => {
    if (t < dayStart || t > now) return;
    const h = Math.min(23, Math.floor((t - dayStart) / 60));
    const q = tickM3(history.inflow_lps[i] ?? 0);
    const e = tickM3(history.expected_inflow_lps[i] ?? 0);
    hourly[h] = (hourly[h] ?? 0) + q;
    hourlyExpected[h] = (hourlyExpected[h] ?? 0) + e;
    m3 += q;
    expectedM3 += e;
    ticks++;
    for (const id of Object.keys(risers)) {
      risers[id].m3 += tickM3(history.risers?.[id]?.[i] ?? 0);
      risers[id].expectedM3 += tickM3(history.risers_expected?.[id]?.[i] ?? 0);
    }
  });
  const recent = ts.map((t, i) => [t, i] as const).filter(([t]) => t > now - 60);
  const lastHourExcessM3 = recent.reduce((a, [, i]) => a + tickM3((history.inflow_lps[i] ?? 0) - (history.expected_inflow_lps[i] ?? 0)), 0);
  return { dayStart, hourly, hourlyExpected, m3, expectedM3, lastHourExcessM3, risers, ticks };
}
