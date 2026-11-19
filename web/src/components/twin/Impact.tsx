"use client";

import { Coins, Droplets, Leaf, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { num } from "@/lib/format";
import { ABU_DHABI, IMPACT_SOURCES, impactOf, type Footprint, type Impact } from "@/lib/impact";
import { useAqx } from "@/lib/store";

/** Whole numbers with thousands separators for large values, one decimal for small ones. */
const big = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : num(v, Math.abs(v) >= 10 ? 0 : 1));

export function useImpact(): Impact | null {
  const incident = useAqx((s) => s.incident);
  return impactOf(incident);
}

function responseLine(i: Impact) {
  return i.responseMin !== null ? `found and isolated ${Math.round(i.responseMin)} min after the alarm` : "found and isolated within the hour";
}

/**
 * Shown over the twin as the building heals: what the fix saves each month, against the same leak
 * left to run until the next meter reading.
 */
export function ImpactCard() {
  const i = useImpact();
  if (!i) return null;
  const tiles: [ReactNode, string, string, string][] = [
    [<Droplets key="w" className="size-3.5" aria-hidden />, "Water saved", `${big(i.saved.waterM3)} m³`, "desalinated seawater"],
    [<Zap key="e" className="size-3.5" aria-hidden />, "Energy saved", `${big(i.saved.kwh)} kWh`, "desalination and pumping"],
    [<Leaf key="c" className="size-3.5" aria-hidden />, "CO₂ avoided", `${big(i.saved.kgCo2)} kg`, "on the Abu Dhabi grid"],
    [<Coins key="a" className="size-3.5" aria-hidden />, "Cost avoided", `AED ${big(i.saved.aed)}`, "ADDC commercial tariff"],
  ];
  return (
    <section aria-label="Impact of the fix" className="panel w-[348px] px-4 py-4 text-fg">
      <p className="eyebrow !text-ok">Healed · every month</p>
      <p className="mt-1.5 text-[12.5px] leading-snug text-fg-2">
        The leak was {responseLine(i)}. Without AquaDetect X it would run until the next monthly meter reading.
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        {tiles.map(([icon, k, v, note]) => (
          <div key={k} className="rounded-xl border border-ok/15 bg-gradient-to-b from-ok/[0.07] to-white/40 px-3 py-2.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.8)]">
            <dt className="eyebrow flex items-center gap-1.5 !text-fg-2">
              <span aria-hidden className="grid size-5 place-items-center rounded-md bg-white/90 text-ok ring-1 ring-inset ring-ok/15">
                {icon}
              </span>
              {k}
            </dt>
            <dd className="num mt-1 text-[19px] leading-none tracking-[-0.02em]">{v}</dd>
            <dd className="mt-1 text-[10.5px] leading-tight text-fg-2">{note}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2.5 text-[11.5px] leading-snug text-fg-2">
        A year: {big(i.savedYear.waterM3)} m³, {big(i.savedYear.kwh)} kWh, {big(i.savedYear.kgCo2 / 1000)} t CO₂, AED {big(i.savedYear.aed)}.
      </p>
    </section>
  );
}

function Row({ k, a, b }: { k: string; a: string; b: string }) {
  return (
    <tr className="border-t border-line">
      <th className="py-1.5 pr-2 font-sans font-normal text-fg-2">{k}</th>
      <td className="py-1.5 pr-2 text-right">{a}</td>
      <td className="py-1.5 text-right text-ok">{b}</td>
    </tr>
  );
}

const rows = (f: Footprint) => [`${big(f.waterM3)} m³`, `${big(f.kwh)} kWh`, `${big(f.kgCo2)} kg`, `AED ${big(f.aed)}`];

/** The same figures in the Incident panel, with and without the system side by side, and how they are counted. */
export function ImpactBlock() {
  const i = useImpact();
  if (!i) return null;
  const w = rows(i.without);
  const s = rows(i.withSystem);
  const pumpCut = i.pumpKw.before > 0 ? (i.pumpKw.before - i.pumpKw.after) / i.pumpKw.before : 0;
  return (
    <section
      className="relative rounded-2xl border border-ok/20 bg-gradient-to-b from-[#effaf3] to-white/90 px-4 py-3.5 shadow-[0_1px_2px_rgb(15_27_45/0.04)]"
      aria-label="Impact in Abu Dhabi"
    >
      <header className="mb-2 flex items-center justify-between gap-3">
        <h3 className="eyebrow flex items-center gap-1.5 !text-ok">
          <Leaf className="size-3.5" aria-hidden />
          Impact in Abu Dhabi
        </h3>
        <span className="num rounded-full bg-white/80 px-2 py-0.5 text-[11px] text-fg-2 ring-1 ring-inset ring-line">{num(i.leakLps, 3)} L/s leak</span>
      </header>
      <p className="text-[12.5px] leading-snug">The leak was {responseLine(i)}.</p>
      <table className="num mt-3 w-full text-left text-[12px]">
        <caption className="sr-only">The leak left until the next monthly meter reading, against the leak found by AquaDetect X</caption>
        <thead>
          <tr className="text-fg-2">
            <th className="pb-1.5 font-sans font-normal">
              <span className="sr-only">Measure</span>
            </th>
            <th className="pb-1.5 text-right font-sans font-normal">Without · 1 month</th>
            <th className="pb-1.5 text-right font-sans font-normal">With AquaDetect X</th>
          </tr>
        </thead>
        <tbody>
          <Row k="Water lost" a={w[0]} b={s[0]} />
          <Row k="Energy" a={w[1]} b={s[1]} />
          <Row k="CO₂" a={w[2]} b={s[2]} />
          <Row k="Cost" a={w[3]} b={s[3]} />
        </tbody>
      </table>
      {pumpCut > 0.005 && (
        <p className="mt-2.5 text-[12px] leading-snug text-fg-2">
          Booster pump {num(i.pumpKw.before, 2)} → {num(i.pumpKw.after, 2)} kW, {Math.round(pumpCut * 100)}% less, from the trim in the approved plan and the leak no longer drawing water.
        </p>
      )}
      <details className="group mt-3 border-t border-line pt-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[12px] text-fg-2 hover:text-fg">
          <span>How this is counted</span>
          <span aria-hidden className="transition-transform group-open:rotate-180">
            ⌄
          </span>
        </summary>
        <ul className="mt-2 space-y-1.5 text-[11.5px] leading-snug text-fg-2">
          <li>
            Abu Dhabi tap water is desalinated seawater: {ABU_DHABI.desalKwhPerM3} kWh per m³ to make and deliver (reverse osmosis takes about 3 at the
            plant, pumping the rest).
          </li>
          <li>Grid CO₂ {ABU_DHABI.gridKgCo2PerKwh} kg per kWh, EWEC&apos;s 2029 projection; it was 0.33 in 2019, so the CO₂ shown is a floor.</li>
          <li>
            ADDC 2025 commercial tariffs: AED {ABU_DHABI.waterAedPerM3} per m³ of water, {Math.round(ABU_DHABI.powerAedPerKwh * 100)} fils per kWh.
            The water tariff already covers desalination, so only the pump is billed as power.
          </li>
          <li>
            Without continuous monitoring a hidden leak is assumed to run until the next monthly meter reading ({ABU_DHABI.undetectedDays} days).
          </li>
          <li>The leak rate and the pump power are the twin&apos;s own readings before and after the fix.</li>
        </ul>
        <p className="mt-2 text-[11px] text-fg-2">
          Sources:{" "}
          {IMPACT_SOURCES.map((s, k) => (
            <span key={s.url}>
              {k > 0 && " · "}
              <a href={s.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-fg">
                {s.label}
              </a>
            </span>
          ))}
        </p>
      </details>
    </section>
  );
}
