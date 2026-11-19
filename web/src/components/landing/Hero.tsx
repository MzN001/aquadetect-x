"use client";

import { ArrowRight, ArrowUpRight, Bot, Droplets, Leaf, MapPin, ShieldCheck, Waves } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { ReactNode } from "react";
import { LinkButton } from "@/components/ui/Button";
import { SceneBoundary } from "@/components/ui/SceneBoundary";
import { cn } from "@/lib/format";

const HeroScene = dynamic(() => import("@/components/three/HeroScene"), { ssr: false });

export interface HeroFacts {
  pipes: number;
  points: number;
  valves: number;
  lat: number;
  lon: number;
}

/** A small glass card that drifts beside the building: one moment of the product, from the seeded demo run. */
function FloatCard({ className, delay, icon, tone, title, note }: { className: string; delay: string; icon: ReactNode; tone: string; title: string; note: string }) {
  return (
    <div className={cn("animate-float absolute", className)} style={{ animationDelay: delay }}>
      <div className="flex items-center gap-3 rounded-2xl border border-white/80 bg-white/80 py-2.5 pl-2.5 pr-4 shadow-[0_18px_40px_-20px_rgb(15_27_45/0.45)] backdrop-blur-md">
        <span className={cn("grid size-9 place-items-center rounded-xl", tone)}>{icon}</span>
        <span>
          <span className="block text-[13px] font-semibold leading-tight tracking-[-0.01em] text-ink">{title}</span>
          <span className="mt-0.5 block text-[11.5px] leading-tight text-ink-2">{note}</span>
        </span>
      </div>
    </div>
  );
}

export function Hero({ facts }: { facts: HeroFacts }) {
  const stats: [ReactNode, string, string][] = [
    [<Waves key="h" className="size-3.5" aria-hidden />, "Hydraulics", "EPANET 2.2, pressure-driven"],
    [<Bot key="a" className="size-3.5" aria-hidden />, "Agents", "Two, tool-calling, bounded"],
    [<Droplets key="n" className="size-3.5" aria-hidden />, "Network", `${facts.pipes} pipes · ${facts.points} measurement points`],
    [<MapPin key="c" className="size-3.5" aria-hidden />, "Campus", `${facts.lat.toFixed(4)}° N, ${facts.lon.toFixed(4)}° E`],
  ];

  return (
    <section className="relative isolate overflow-hidden pt-(--nav-h)">
      {/* light: a soft blue glow behind the building, a cooler one below it, a dot grid that fades out */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute -top-[18%] right-[-12%] h-[85vh] w-[72vw] rounded-full bg-[radial-gradient(closest-side,rgb(96_165_250/0.30),transparent)]" />
        <div className="absolute bottom-[-18%] right-[18%] h-[55vh] w-[55vw] rounded-full bg-[radial-gradient(closest-side,rgb(34_211_238/0.16),transparent)]" />
        <div className="absolute left-[-18%] top-[6%] h-[70vh] w-[50vw] rounded-full bg-[radial-gradient(closest-side,rgb(37_99_235/0.09),transparent)]" />
        <div className="absolute inset-0 bg-[radial-gradient(rgb(15_27_45/0.075)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_68%_42%,black_20%,transparent_72%)]" />
      </div>

      {/* The building. Sits behind the type on wide screens, below it on narrow ones. */}
      <div className="absolute inset-x-0 bottom-[12rem] top-[46%] lg:inset-y-0 lg:left-[34%] lg:right-0">
        <div aria-hidden className="absolute bottom-[9%] left-[16%] h-[20%] w-[72%] rounded-[50%] bg-[radial-gradient(closest-side,rgb(37_99_235/0.22),transparent)]" />
        <SceneBoundary>
          <HeroScene />
        </SceneBoundary>

        {/* three moments from the seeded demo run, drifting around the tower */}
        <div aria-hidden className="pointer-events-none absolute inset-0 hidden lg:block">
          <FloatCard
            className="left-[31%] top-[12%]"
            delay="0s"
            tone="bg-[#fff1e6] text-[#c2410c]"
            icon={<span className="size-2.5 animate-pulse-soft rounded-full bg-[#ea580c]" />}
            title="Hidden leak found"
            note="L02 feed A · 7 readings"
          />
          <FloatCard
            className="right-[5%] top-[44%]"
            delay="1.4s"
            tone="bg-brand-50 text-brand-600"
            icon={<ShieldCheck className="size-4.5" />}
            title="Fix approved by you"
            note="7 of 7 safety checks passed"
          />
          <FloatCard
            className="bottom-[20%] left-[12%]"
            delay="2.6s"
            tone="bg-[#e8f8ee] text-[#2e6b41]"
            icon={<Leaf className="size-4.5" />}
            title="≈ 640 m³ of water a month"
            note="and 2,750 kWh of desalination"
          />
        </div>

        <p className="pointer-events-none absolute bottom-5 right-5 hidden rounded-full border border-white/70 bg-white/70 px-3.5 py-1.5 text-right backdrop-blur md:right-8 lg:block">
          <span className="eyebrow">Baniyas Tower B · reference model · Abu Dhabi</span>
        </p>
      </div>

      <div className="pointer-events-none relative mx-auto flex min-h-[calc(100svh-var(--nav-h))] max-w-[1680px] flex-col px-5 md:px-8">
        <p className="animate-rise pt-8 md:pt-10">
          <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-brand-100 bg-white/75 py-1 pl-1 pr-3.5 shadow-[0_8px_22px_-14px_rgb(29_78_216/0.55)] backdrop-blur">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-brand-500 to-brand-700 px-2.5 py-0.5 text-[11px] font-semibold text-white">
              <span aria-hidden className="size-1.5 animate-pulse-soft rounded-full bg-white" />
              Live
            </span>
            <span className="eyebrow truncate !text-ink">AquaDetect X / Team MAZE</span>
            <span aria-hidden className="hidden text-ink-3 sm:inline">
              ·
            </span>
            <span className="hidden text-[12.5px] text-ink-2 sm:inline">Liwa University, Abu Dhabi</span>
          </span>
        </p>

        <div className="flex flex-1 flex-col justify-start pt-[6svh] lg:justify-center lg:pb-[6svh] lg:pt-0">
          <h1 className="display animate-rise max-w-[11ch] [animation-delay:60ms]">
            The Invisible,{" "}
            <span className="bg-gradient-to-r from-brand-700 via-brand-500 to-[#06b6d4] bg-clip-text text-transparent">Made&nbsp;Visible.</span>
          </h1>
          <p className="animate-rise mt-7 max-w-[36ch] text-lg leading-[1.5] text-fg-2 [animation-delay:140ms] md:mt-9 md:text-xl">
            Autonomous AI investigation and digital twin intelligence for smarter water infrastructure.
          </p>
          <div className="pointer-events-auto animate-rise mt-9 flex flex-wrap items-center gap-3 [animation-delay:220ms] md:mt-11">
            <LinkButton href="/twin?intro=1" size="lg" className="!shadow-[0_16px_34px_-14px_rgb(37_99_235/0.8),inset_0_1px_0_rgb(255_255_255/0.25)]">
              Enter Digital Twin
              <ArrowRight className="size-4 transition-transform duration-200 group-hover/btn:translate-x-0.5" aria-hidden />
            </LinkButton>
            <Link
              href="/workflow"
              className="group inline-flex h-12 items-center gap-2 rounded-xl border border-line bg-white/75 px-5 text-[15px] font-medium text-ink shadow-[0_8px_22px_-16px_rgb(15_27_45/0.45)] backdrop-blur transition-[border-color,background-color] duration-200 hover:border-brand-300 hover:bg-white"
            >
              Explore the AI System
              <ArrowUpRight className="size-4 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
        </div>

        <dl className="relative grid grid-cols-2 gap-3 pb-8 max-lg:mt-[44svh] lg:max-w-[50%] lg:grid-cols-4">
          {stats.map(([icon, k, v], i) => (
            <div
              key={k}
              className="animate-rise rounded-2xl border border-white/80 bg-white/70 p-3.5 shadow-[0_14px_32px_-22px_rgb(29_78_216/0.6)] backdrop-blur-md"
              style={{ animationDelay: `${300 + i * 70}ms` }}
            >
              <dt className="eyebrow flex items-center gap-1.5 !text-brand-600">
                {icon}
                {k}
              </dt>
              <dd className="mt-1.5 text-[13px] leading-snug text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
