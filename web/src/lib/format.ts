import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const nf = (digits: number) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cache = new Map<number, Intl.NumberFormat>();

/** Fixed-decimal number, or an em dash when the value is missing. */
export function num(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  let f = cache.get(digits);
  if (!f) cache.set(digits, (f = nf(digits)));
  // avoid "-0.00"
  const v = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value;
  // a true minus sign: the same width as "+", so signed columns line up
  return f.format(v).replace("-", "−");
}

export function signed(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const s = num(value, digits);
  return value > 0 && s !== num(0, digits) ? `+${s}` : s;
}

export function pct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${num(value * 100, digits)}%`;
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon 10:35" from simulated minutes since Monday 00:00. */
export function simClock(min: number | null | undefined): string {
  if (min === null || min === undefined) return "—";
  const m = Math.max(0, Math.round(min));
  const day = DAYS[Math.floor(m / 1440) % 7];
  const hh = String(Math.floor((m % 1440) / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return `${day} ${hh}:${mm}`;
}

export function wallTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-GB", { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0");
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${num(ms / 1000, ms < 10000 ? 2 : 1)} s`;
}

export const PHASE_LABEL: Record<string, string> = {
  idle: "Idle",
  monitoring: "Monitoring",
  anomaly: "Anomaly detected",
  investigating: "Investigating",
  planning: "Planning response",
  awaiting_approval: "Awaiting approval",
  executing: "Applying action",
  verifying: "Verifying",
  resolved: "Resolved",
  not_resolved: "Not resolved",
  closed_no_action: "Closed, no action",
};

/**
 * Phase as shown to the operator. An action that did what was predicted but could not stop the
 * leak (a pump trim where isolation is unsafe) ends "not resolved" in the lifecycle; on screen it
 * is named for what is left to do.
 */
export function phaseLabel(phase: string | null | undefined, verification?: { status: string } | null, long = false): string {
  if (phase === "not_resolved" && verification?.status === "partial") return long ? "Reduced, needs repair" : "Needs repair";
  return PHASE_LABEL[phase ?? "idle"] ?? PHASE_LABEL.idle;
}

/** Sentences written by the backend: give negative numbers a true minus sign, as the tables have. */
export function prose(text: string | null | undefined): string {
  return (text ?? "").replace(/(^|[\s(])-(?=\d)/g, "$1−");
}

export const SOURCE_LABEL: Record<string, string> = {
  model_estimate: "Model estimate",
  best_fit_hypothesis: "Best-fit hypothesis",
  post_intervention_estimate: "Post-intervention estimate",
  ground_truth: "Ground truth, revealed",
};
