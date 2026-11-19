import type { Incident } from "./types";

/**
 * What a leak costs in Abu Dhabi, where every litre from the tap is desalinated seawater, and what
 * finding it early saves. The factors are published figures, chosen at the low end so the savings are
 * a floor; the leak rate and the pump power are the twin's own readings before and after the fix,
 * never the hidden truth.
 */
export const ABU_DHABI = {
  /**
   * kWh to make and deliver one m³ of tap water. Seawater reverse osmosis takes about 3 kWh/m³ at the
   * plant (Taweelah, Abu Dhabi's largest, is designed for under 3); pumping it inland and up adds the
   * rest. The backend reports the same figure (AQX_EMBEDDED_KWH_PER_M3).
   */
  desalKwhPerM3: 4.0,
  /** kg CO₂ per kWh on the Abu Dhabi grid: EWEC reported 0.33 in 2019 and projects 0.19 by 2029. The lower one is used. */
  gridKgCo2PerKwh: 0.19,
  /** ADDC 2025 tariffs for commercial customers. */
  waterAedPerM3: 7.84,
  powerAedPerKwh: 0.2,
  /** Without continuous monitoring, a hidden leak runs at least until the next monthly meter reading. */
  undetectedDays: 30,
};

export const IMPACT_SOURCES = [
  { label: "ADDC rates and tariffs 2025", url: "https://www.addc.ae/en-US/business/Pages/RatesAndTariffs2025.aspx" },
  { label: "EWEC carbon intensity, 2019 and 2029", url: "https://www.zawya.com/en/business/energy/ewec-leading-energy-sector-decarbonisation-efforts-and-driving-towards-net-zero-spwupfwo" },
  { label: "Taweelah reverse osmosis plant", url: "https://hydrocarbonprocessing.com/news/2019/09/world-s-largest-reverse-osmosis-desalination-project" },
];

export interface Footprint {
  waterM3: number;
  /** desalination and supply of the lost water, plus the building's own pumping */
  kwh: number;
  kgCo2: number;
  aed: number;
}

export interface Impact {
  /** measured: unaccounted flow before the fix minus after, L/s */
  leakLps: number;
  /** simulated minutes from the alarm to the approved action, or null if unknown */
  responseMin: number | null;
  pumpKw: { before: number; after: number };
  /** the same leak left to run until the next monthly meter reading */
  without: Footprint;
  /** what it cost while the system raised the alarm, searched, planned and waited for approval */
  withSystem: Footprint;
  /** per month, and per year */
  saved: Footprint;
  savedYear: Footprint;
}

function footprint(waterM3: number, pumpKwh: number): Footprint {
  const F = ABU_DHABI;
  const kwh = waterM3 * F.desalKwhPerM3 + pumpKwh;
  // the water tariff already pays for desalination; only the building's own pumping is billed as power
  return { waterM3, kwh, kgCo2: kwh * F.gridKgCo2PerKwh, aed: waterM3 * F.waterAedPerM3 + pumpKwh * F.powerAedPerKwh };
}

const minus = (a: Footprint, b: Footprint): Footprint => ({
  waterM3: a.waterM3 - b.waterM3,
  kwh: a.kwh - b.kwh,
  kgCo2: a.kgCo2 - b.kgCo2,
  aed: a.aed - b.aed,
});

const times = (a: Footprint, k: number): Footprint => ({ waterM3: a.waterM3 * k, kwh: a.kwh * k, kgCo2: a.kgCo2 * k, aed: a.aed * k });

/** The impact of a fixed leak, from the verification readings. Null until the fix has been measured. */
export function impactOf(inc: Incident | null | undefined): Impact | null {
  const v = inc?.verification;
  if (!inc || !v || !inc.executed) return null;
  const metric = (name: string) => v.metrics.find((m) => m.name.startsWith(name));
  const unaccounted = metric("Unaccounted flow");
  if (!unaccounted) return null;
  const leakLps = Math.max(0, unaccounted.before - Math.max(0, unaccounted.observed_after));
  if (leakLps < 0.005) return null;
  const power = metric("Pump power");
  const pumpKw = { before: power?.before ?? 0, after: power?.observed_after ?? power?.before ?? 0 };
  const savedKw = Math.max(0, pumpKw.before - pumpKw.after);

  const applied = inc.executed.applied_sim_min;
  const responseMin = inc.anomaly && applied ? Math.max(0, applied - inc.anomaly.sim_time_min) : null;
  const month = ABU_DHABI.undetectedDays * 24 * 3600;
  const respond = (responseMin ?? 0) * 60;

  const without = footprint((leakLps * month) / 1000, (savedKw * month) / 3600);
  const withSystem = footprint((leakLps * respond) / 1000, (savedKw * respond) / 3600);
  const saved = minus(without, withSystem);
  return { leakLps, responseMin, pumpKw, without, withSystem, saved, savedYear: times(saved, 12) };
}

/** Live: desalination power carried away by water the model cannot account for, kW. */
export function leakingKw(inflowLps: number | null | undefined, expectedLps: number | null | undefined): number {
  if (inflowLps == null || expectedLps == null) return 0;
  return Math.max(0, inflowLps - expectedLps) * 3.6 * ABU_DHABI.desalKwhPerM3;
}
