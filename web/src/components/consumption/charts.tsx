"use client";

// Small, dependency-free charts for the consumption page: a liquid gauge, the hourly chart,
// sparklines, a donut and the two towers drawn floor by floor.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn, num } from "@/lib/format";

/**
 * Eases a number to its new value when it changes; the first value shows at once. A new `key`
 * means a different quantity, so the number jumps rather than counting from the old one.
 */
export function useTween(value: number, ms = 700, key: string = ""): number {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  const lastKey = useRef(key);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const jump = reduce || lastKey.current !== key || !Number.isFinite(current.current);
    lastKey.current = key;
    const from = jump ? value : current.current;
    const span = jump ? 0 : ms;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = span > 0 ? Math.min(1, (t - t0) / span) : 1;
      const v = from + (value - from) * (1 - (1 - k) ** 3);
      current.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms, key]);
  return shown;
}

/** A glass bowl that fills with water to `fraction`, the surface rolling gently. */
export function LiquidGauge({ fraction, size = 168 }: { fraction: number; size?: number }) {
  const id = useId().replace(/:/g, "");
  // a full bowl still shows its rolling surface just under the rim
  const f = Math.max(0, Math.min(0.93, Number.isFinite(fraction) ? fraction : 0));
  // the surface sits at y = 96 - f * 92 in a 0..100 box
  const level = 96 - f * 92;
  const wave = (amp: number) => `M -100 0 Q -87.5 ${-amp} -75 0 T -50 0 T -25 0 T 0 0 T 25 0 T 50 0 T 75 0 T 100 0 T 125 0 T 150 0 T 175 0 T 200 0 V 120 H -100 Z`;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden className="overflow-visible">
      <defs>
        <clipPath id={`${id}-clip`}>
          <circle cx="50" cy="50" r="45" />
        </clipPath>
        <linearGradient id={`${id}-water`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#22d3ee" />
          <stop offset="0.55" stopColor="#3b82f6" />
          <stop offset="1" stopColor="#1d4ed8" />
        </linearGradient>
        <radialGradient id={`${id}-glass`} cx="34%" cy="26%" r="82%">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#dbeafe" />
        </radialGradient>
      </defs>
      <circle cx="50" cy="50" r="49" fill={`url(#${id}-glass)`} stroke="#bfdbfe" strokeWidth="1" />
      <g clipPath={`url(#${id}-clip)`}>
        <g style={{ transform: `translateY(${level}px)`, transition: "transform 1.1s cubic-bezier(0.22, 1, 0.36, 1)" }}>
          <path className="aqx-wave aqx-wave-back" d={wave(3.2)} fill={`url(#${id}-water)`} opacity="0.45" />
          <path className="aqx-wave" d={wave(2.4)} fill={`url(#${id}-water)`} />
        </g>
      </g>
      <circle cx="50" cy="50" r="45" fill="none" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="0.8" />
      <ellipse cx="35" cy="22" rx="14" ry="5.5" fill="#ffffff" opacity="0.55" transform="rotate(-24 35 22)" />
    </svg>
  );
}

/** A tidy step for gridlines: 1, 2 or 5 times a power of ten. */
export function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-6)));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** A smooth curve through the points (Catmull-Rom as cubic Béziers), kept inside the box. */
function smooth(pts: [number, number][], floor = 100) {
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1y = Math.min(floor, p1[1] + (p2[1] - p0[1]) / 6);
    const c2y = Math.min(floor, p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C ${p1[0] + (p2[0] - p0[0]) / 6} ${c1y} ${p2[0] - (p3[0] - p1[0]) / 6} ${c2y} ${p2[0]} ${p2[1]}`;
  }
  return d;
}

const hh = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;

/**
 * Metered use per hour as bars over the model's expected profile, drawn as a soft area.
 * `nowFrac` places the "now" line within the day. The hover readout is decorative; the summary
 * in `summary` is what assistive technology reads.
 */
export function HourlyChart({ expected, measured, nowFrac, summary }: { expected: number[]; measured: (number | null)[]; nowFrac: number | null; summary: string }) {
  const id = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(...expected, ...measured.map((v) => v ?? 0), 0.1) * 1.15;
  const step = niceStep(top / 5);
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const y = (v: number) => 100 - (v / top) * 100;
  const pts: [number, number][] = [[0, y(expected[0])], ...expected.map((e, h): [number, number] => [h * 10 + 5, y(e)]), [240, y(expected[23])]];
  const line = smooth(pts);
  const hovered = hover === null ? null : { h: hover, m: measured[hover], e: expected[hover] };

  return (
    <figure className="flex h-full flex-col">
      <div role="img" aria-label={summary} className="relative h-64 lg:h-auto lg:min-h-[320px] lg:flex-1" onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <div key={v} aria-hidden className="absolute left-9 right-0 border-t border-dashed border-line" style={{ bottom: `${(v / top) * 100}%` }}>
            <span className="num absolute -left-9 top-0 w-7 -translate-y-1/2 text-right text-[10.5px] text-fg-2">{num(v, step < 1 ? 1 : 0)}</span>
          </div>
        ))}
        <div aria-hidden className="absolute inset-y-0 left-9 right-0">
          <svg viewBox="0 0 240 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            <defs>
              <linearGradient id={`${id}-area`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#60a5fa" stopOpacity="0.32" />
                <stop offset="1" stopColor="#60a5fa" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <path d={`${line} L 240 100 L 0 100 Z`} fill={`url(#${id}-area)`} />
            <path d={line} fill="none" stroke="#60a5fa" strokeWidth="1.6" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="absolute inset-0 grid grid-cols-24 items-end gap-[3px]">
            {expected.map((_, h) => {
              const m = measured[h];
              const now = nowFrac !== null && h === Math.min(23, Math.floor(nowFrac * 24));
              return (
                <div key={h} className="relative h-full" onMouseEnter={() => setHover(h)}>
                  {hover === h && <div className="absolute inset-0 rounded-md bg-brand-500/[0.07]" />}
                  {m !== null && (
                    <div
                      className={cn(
                        "absolute inset-x-[14%] bottom-0 rounded-t-[6px] bg-gradient-to-t transition-[height] duration-700 ease-out",
                        now
                          ? "from-[#0891b2] to-[#67e8f9] shadow-[0_0_18px_-2px_rgb(34_211_238/0.75)]"
                          : "from-brand-700 via-brand-600 to-brand-400 shadow-[0_8px_18px_-8px_rgb(29_78_216/0.8)]",
                      )}
                      style={{ height: `${Math.max((m / top) * 100, 1.5)}%` }}
                    >
                      <span className="absolute inset-x-[18%] top-[3px] h-[3px] rounded-full bg-white/35" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {nowFrac !== null && (
            <div className="pointer-events-none absolute inset-y-0" style={{ left: `${nowFrac * 100}%` }}>
              <span className="absolute inset-y-0 -translate-x-1/2 border-l-[1.5px] border-dashed border-[#0891b2]/70" />
              <span className="absolute -top-2.5 -translate-x-1/2 rounded-full bg-gradient-to-b from-[#0e7490] to-[#155e75] px-2 py-[3px] text-[10px] font-semibold uppercase leading-none tracking-[0.08em] text-white shadow-[0_4px_12px_-4px_rgb(8_145_178/0.8)]">
                Now
              </span>
            </div>
          )}
          {hovered && (
            <div
              className="glass pointer-events-none absolute top-1 z-10 w-[154px] -translate-x-1/2 !rounded-xl px-3 py-2 text-[11.5px]"
              style={{ left: `${Math.min(88, Math.max(12, ((hovered.h + 0.5) / 24) * 100))}%` }}
            >
              <p className="num font-semibold text-ink">
                {hh(hovered.h)}–{hh(hovered.h + 1)}
              </p>
              <p className="mt-1 flex justify-between gap-2 text-fg-2">
                Metered <span className="num text-ink">{hovered.m === null ? "—" : `${num(hovered.m, 2)} m³`}</span>
              </p>
              <p className="flex justify-between gap-2 text-fg-2">
                Expected <span className="num text-ink">{num(hovered.e, 2)} m³</span>
              </p>
            </div>
          )}
        </div>
      </div>
      <div aria-hidden className="ml-9 mt-2 grid grid-cols-24 gap-[3px]">
        {expected.map((_, h) => (
          <span key={h} className="num text-center text-[10.5px] text-fg-2">
            {h % 3 === 0 ? String(h).padStart(2, "0") : ""}
          </span>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-fg-2">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-gradient-to-t from-brand-700 to-brand-400" />
          Metered (main meter)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px] bg-gradient-to-t from-[#0891b2] to-[#67e8f9]" />
          This hour, so far
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-0 w-3.5 border-t-[1.5px] border-dashed border-brand-400" />
          Expected by the model
        </span>
        <span className="ml-auto">m³ per hour · hour of day</span>
      </figcaption>
    </figure>
  );
}

/** A small trace of metered against expected flow, for the riser cards. */
export function Sparkline({ values, expected, className }: { values: number[]; expected?: number[]; className?: string }) {
  const id = useId().replace(/:/g, "");
  if (values.length < 2) return <div aria-hidden className={cn("h-9 rounded-lg bg-fg/[0.03]", className)} />;
  const all = [...values, ...(expected ?? [])];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo) * 0.18 || 0.001;
  const y = (v: number) => 34 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * 32;
  const path = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${((i / (arr.length - 1)) * 120).toFixed(2)} ${y(v).toFixed(2)}`).join(" ");
  return (
    <svg viewBox="0 0 120 36" preserveAspectRatio="none" aria-hidden className={cn("h-9 w-full", className)}>
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3b82f6" stopOpacity="0.28" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${path(values)} L 120 36 L 0 36 Z`} fill={`url(#${id}-fill)`} />
      {expected && expected.length > 1 && <path d={path(expected)} fill="none" stroke="#94a3b8" strokeWidth="1.2" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      <path d={path(values)} fill="none" stroke="#2563eb" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A ring split into parts; whatever is passed as children sits in the middle. */
export function Donut({ parts, size = 132, thickness = 13, children }: { parts: { value: number; color: string }[]; size?: number; thickness?: number; children?: ReactNode }) {
  const r = 50 - thickness / 2;
  const c = 2 * Math.PI * r;
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const gap = parts.length > 1 ? 1.4 : 0;
  const lens = parts.map((p) => (p.value / total) * c);
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" aria-hidden className="size-full -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" stroke="rgb(15 27 45 / 0.06)" strokeWidth={thickness} />
        {parts.map((p, i) => (
          <circle
            key={i}
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke={p.color}
            strokeWidth={thickness}
            strokeDasharray={`${Math.max(lens[i] - gap, 0)} ${c}`}
            strokeDashoffset={-starts[i]}
          />
        ))}
      </svg>
      {children && <div className="absolute inset-0 grid place-items-center text-center">{children}</div>}
    </div>
  );
}

const SLAB = "h-[15px] rounded-[4px] shadow-[inset_0_1px_0_rgb(255_255_255/0.4),0_1px_2px_rgb(15_27_45/0.08)]";

/**
 * The two towers side by side, floor by floor, each slab shaded by how much water that floor of
 * that tower is expected to use in a day. The values are in the right-hand column.
 */
export function FloorTowers({ byLevel }: { byLevel: { level: string; B: number; A: number }[] }) {
  const max = Math.max(...byLevel.flatMap((l) => [l.A, l.B]), 0.001);
  const tint = (v: number, tower: "A" | "B") => {
    const t = Math.round(14 + (v / max) * 86);
    return tower === "B" ? `color-mix(in oklab, #1d4ed8 ${t}%, #eff6ff)` : `color-mix(in oklab, #0891b2 ${t}%, #ecfeff)`;
  };
  const cols = "grid grid-cols-[minmax(0,1fr)_34px_minmax(0,1fr)_52px] items-center gap-x-2";
  return (
    <div>
      <div className={cn(cols, "mb-1.5 text-[11.5px] font-medium text-fg-2")}>
        <span className="text-center">Tower B · campus</span>
        <span />
        <span className="text-center">Tower A</span>
        <span className="text-right">m³ a day</span>
      </div>
      <ul className="grid gap-[3px]">
        {[...byLevel].reverse().map((l) => {
          const roof = l.level === "ROOF";
          return (
            <li key={l.level} className={cols}>
              <span aria-hidden className={cn(SLAB, roof && "mx-[18%] h-[9px]")} style={{ background: tint(l.B, "B") }} />
              <span className="num text-center text-[11px] text-fg-2">{roof ? "Roof" : l.level}</span>
              <span aria-hidden className={cn(SLAB, roof && "mx-[18%] h-[9px]")} style={{ background: tint(l.A, "A") }} />
              <span className="num text-right text-[12px] text-ink">
                {num(l.A + l.B, 1)}
                <span className="sr-only">
                  {" "}
                  m³: Tower B {num(l.B, 1)}, Tower A {num(l.A, 1)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <div aria-hidden className={cn(cols, "mt-1")}>
        <span className="h-1.5 rounded-full bg-gradient-to-r from-fg/10 via-fg/20 to-fg/10" />
        <span />
        <span className="h-1.5 rounded-full bg-gradient-to-r from-fg/10 via-fg/20 to-fg/10" />
        <span />
      </div>
      <div className="mt-3 flex items-center gap-3 text-[11.5px] text-fg-2">
        <span>Less</span>
        <span aria-hidden className="h-2 w-16 rounded-full bg-gradient-to-r from-[#dbe7fb] to-[#1d4ed8]" />
        <span aria-hidden className="h-2 w-16 rounded-full bg-gradient-to-r from-[#d3f4f8] to-[#0891b2]" />
        <span>More</span>
      </div>
    </div>
  );
}
