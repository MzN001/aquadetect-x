"use client";

import { ArrowRight, ArrowUpRight } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { LinkButton } from "@/components/ui/Button";
import { SceneBoundary } from "@/components/ui/SceneBoundary";

const HeroScene = dynamic(() => import("@/components/three/HeroScene"), { ssr: false });

export interface HeroFacts {
  pipes: number;
  points: number;
  valves: number;
  lat: number;
  lon: number;
}

export function Hero({ facts }: { facts: HeroFacts }) {
  const meta = [
    ["Hydraulics", "EPANET 2.2, pressure-driven"],
    ["Agents", "Two, tool-calling, bounded"],
    ["Network", `${facts.pipes} pipes · ${facts.points} measurement points`],
    ["Campus", `${facts.lat.toFixed(4)}° N, ${facts.lon.toFixed(4)}° E`],
  ];

  return (
    <section className="relative overflow-hidden pt-(--nav-h)">
      {/* The building. Sits behind the type on wide screens, below it on narrow ones. */}
      <div className="absolute inset-x-0 bottom-0 top-[46%] lg:inset-y-0 lg:left-[34%] lg:right-0">
        <SceneBoundary>
          <HeroScene />
        </SceneBoundary>
        <p className="eyebrow pointer-events-none absolute bottom-5 right-5 hidden text-right md:right-8 lg:block">
          Baniyas Tower B, reference model
          <br />
          Abu Dhabi campus
        </p>
      </div>

      <div className="pointer-events-none relative mx-auto flex min-h-[calc(100svh-var(--nav-h))] max-w-[1680px] flex-col px-5 md:px-8">
        <p className="eyebrow animate-rise pt-8 md:pt-10">AquaDetect X / Team MAZE</p>

        <div className="flex flex-1 flex-col justify-start pt-[7svh] lg:justify-center lg:pb-[8svh] lg:pt-0">
          <h1 className="display animate-rise max-w-[11ch] [animation-delay:60ms]">
            The Invisible, Made&nbsp;Visible.
          </h1>
          <p className="animate-rise mt-7 max-w-[34ch] text-lg leading-[1.45] text-fg-2 [animation-delay:140ms] md:mt-9 md:text-xl">
            Autonomous AI investigation and digital twin intelligence for smarter water infrastructure.
          </p>
          <div className="pointer-events-auto animate-rise mt-9 flex flex-wrap items-center gap-x-7 gap-y-4 [animation-delay:220ms] md:mt-11">
            <LinkButton href="/twin?intro=1" size="lg">
              Enter Digital Twin
              <ArrowRight className="size-4 transition-transform duration-200 group-hover/btn:translate-x-0.5" aria-hidden />
            </LinkButton>
            <Link
              href="/workflow"
              className="group inline-flex items-center gap-1.5 border-b border-fg/30 pb-0.5 text-[15px] font-medium transition-colors hover:border-fg"
            >
              Explore the AI System
              <ArrowUpRight className="size-4 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
        </div>

        <dl className="relative grid grid-cols-2 gap-x-6 gap-y-5 border-t border-line bg-bg/70 py-5 backdrop-blur-sm max-lg:mt-[44svh] lg:max-w-[46%] lg:grid-cols-4 lg:bg-transparent lg:backdrop-blur-none">
          {meta.map(([k, v]) => (
            <div key={k}>
              <dt className="eyebrow">{k}</dt>
              <dd className="mt-1 text-[13px] leading-snug text-fg">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
