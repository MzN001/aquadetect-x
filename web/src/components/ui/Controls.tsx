"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/format";

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("grid auto-cols-fr grid-flow-col gap-0.5 rounded-[10px] bg-fg/[0.06] p-0.5", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-8 rounded-lg px-3 text-[12.5px] font-medium transition-[background-color,color,box-shadow] duration-200",
              on ? "bg-panel text-fg shadow-[0_1px_3px_rgb(15_27_45/0.18)]" : "text-fg-2 hover:text-fg",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="group flex w-full items-center justify-between gap-4 py-1.5 text-left"
    >
      <span>
        <span className="block text-[13px] font-medium">{label}</span>
        {hint && <span className="block text-[11.5px] leading-snug text-fg-2">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={cn(
          "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200",
          checked ? "bg-brand-600" : "bg-fg/15 group-hover:bg-fg/25",
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] size-4 rounded-full bg-white shadow-[0_1px_3px_rgb(15_27_45/0.3)] transition-[left] duration-200 ease-out",
            checked ? "left-[18px]" : "left-[2px]",
          )}
        />
      </span>
    </button>
  );
}

export function Check({
  checked,
  onChange,
  label,
  glyph,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  /** the marker this layer draws in the 3D view, so the checkbox doubles as a legend */
  glyph?: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 py-1 text-[12.5px] text-fg-2 hover:text-fg">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className={cn(
          "grid size-4 place-items-center rounded-[5px] border transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-500",
          checked ? "border-brand-600 bg-brand-600" : "border-line-strong",
        )}
      >
        {checked && <span className="size-1.5 rounded-[2px] bg-white" />}
      </span>
      {label}
      {glyph && (
        <span aria-hidden className="ml-auto grid size-3.5 place-items-center text-fg">
          {glyph}
        </span>
      )}
    </label>
  );
}

/** Label over a value, the value set in the data face. */
export function Stat({
  label,
  value,
  unit,
  tone,
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tone?: "water" | "warn" | "fault" | "ok";
  className?: string;
}) {
  const color = tone === "water" ? "text-water" : tone === "warn" ? "text-warn" : tone === "fault" ? "text-fault" : tone === "ok" ? "text-ok" : "";
  return (
    <div className={className}>
      <p className="eyebrow">{label}</p>
      <p className={cn("num mt-1 text-[15px] leading-none", color)}>
        {value}
        {unit && <span className="ml-1 text-[11px] text-fg-2">{unit}</span>}
      </p>
    </div>
  );
}

export function Chip({ children, tone = "plain", className }: { children: ReactNode; tone?: "plain" | "water" | "warn" | "fault" | "ok" | "invert"; className?: string }) {
  const tones = {
    plain: "border-line bg-fg/[0.04] text-fg-2",
    water: "border-water/25 bg-water/10 text-water",
    warn: "border-warn/25 bg-warn/10 text-warn",
    fault: "border-fault/25 bg-fault/10 text-fault",
    ok: "border-ok/25 bg-ok/10 text-ok",
    invert: "border-transparent bg-invert text-on-invert",
  } as const;
  return (
    <span
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 font-mono text-[10.5px] uppercase leading-none tracking-[0.07em]",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Two-series sparkline. Draws nothing until there are at least two points. */
export function Spark({
  a,
  b,
  threshold,
  width = 140,
  height = 30,
  label,
  tone = "water",
}: {
  a: number[];
  b?: number[];
  threshold?: number;
  width?: number;
  height?: number;
  label: string;
  tone?: "water" | "warn";
}) {
  if (a.length < 2) return <div style={{ width, height }} aria-hidden />;
  const all = [...a, ...(b ?? []), ...(threshold !== undefined ? [threshold] : [])];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const path = (s: number[]) =>
    s.map((v, i) => `${i ? "L" : "M"}${((i / (s.length - 1)) * width).toFixed(1)} ${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join("");
  const ty = threshold !== undefined ? height - 2 - ((threshold - min) / span) * (height - 4) : null;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="overflow-visible">
      {ty !== null && <line x1={0} x2={width} y1={ty} y2={ty} stroke="var(--fault)" strokeWidth={1} strokeDasharray="3 3" opacity={0.7} />}
      {b && b.length > 1 && <path d={path(b)} fill="none" stroke="var(--fg-3)" strokeWidth={1} strokeDasharray="2 2" />}
      <path d={path(a)} fill="none" stroke={tone === "warn" ? "var(--warn)" : "var(--water)"} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}
