import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { LinkButton } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";

function SectionHead({ index, label, title, children }: { index: string; label: string; title: string; children?: ReactNode }) {
  return (
    <Reveal className="grid gap-6 lg:grid-cols-12 lg:gap-8">
      <p className="eyebrow lg:col-span-3 lg:pt-3">
        <span className="text-fg">{index}</span>
        <span className="mx-2 text-fg-3">—</span>
        {label}
      </p>
      <div className="lg:col-span-9">
        <h2 className="title max-w-[18ch]">{title}</h2>
        {children && <div className="mt-6 max-w-[58ch] text-lg leading-relaxed text-fg-2">{children}</div>}
      </div>
    </Reveal>
  );
}

const shell = "mx-auto max-w-[1680px] px-5 md:px-8";

// ─────────────────────────────────────────────────────────── 01 problem ──

const PROBLEMS = [
  {
    k: "Hidden leaks",
    v: "Pipes run inside risers, ceilings and walls. A leak can run for weeks before a stain shows it.",
  },
  {
    k: "Wasted water",
    v: "A steady 0.2 L/s is more than 17 m³ a day. In the Gulf, that water was desalinated first.",
  },
  {
    k: "Pumping energy",
    v: "Every lost litre was lifted and pressurised before it escaped. The pump bill carries the leak.",
  },
  {
    k: "Maintenance uncertainty",
    v: "Crews know something is wrong, not where. The wrong valve cuts supply to the wrong floors.",
  },
];

export function Problem() {
  return (
    <section className={`${shell} border-t border-line py-24 md:py-36`} aria-labelledby="problem">
      <SectionHead index="01" label="The problem" title="Most leaks are never seen. They are only paid for." />
      <ul className="mt-16 grid border-t border-line md:mt-24 md:grid-cols-2 lg:grid-cols-4">
        {PROBLEMS.map((p, i) => (
          <Reveal
            as="li"
            key={p.k}
            delay={i * 60}
            className="border-b border-line py-8 md:px-8 md:first:pl-0 lg:border-b-0 lg:border-l lg:first:border-l-0 lg:[&:nth-child(n)]:py-10 md:[&:nth-child(odd)]:pl-0 lg:[&:nth-child(odd)]:pl-8 lg:first:!pl-0"
          >
            <p className="num text-[13px] text-fg-3">0{i + 1}</p>
            <h3 className="mt-10 text-xl font-medium tracking-[-0.02em]">{p.k}</h3>
            <p className="mt-3 max-w-[32ch] text-[15px] leading-relaxed text-fg-2">{p.v}</p>
          </Reveal>
        ))}
      </ul>
    </section>
  );
}

// ────────────────────────────────────────────────────────── 02 solution ──

export function Solution({ counts }: { counts: { pipes: number; valves: number; points: number; telemetry: number } }) {
  const spec = [
    [String(counts.pipes), "pipes, each one a real element of the hydraulic model"],
    [String(counts.valves), "isolation valves the planner can open or close in simulation"],
    [String(counts.points), "measurement points, " + counts.telemetry + " of them live"],
    ["1", "variable-speed booster pump, with a modelled power curve"],
  ];
  return (
    <section className={`${shell} border-t border-line py-24 md:py-36`}>
      <SectionHead index="02" label="The solution" title="An investigator that can run the physics.">
        AquaDetect X pairs two AI agents with a hydraulic digital twin. The agents reason about an incident; the twin
        tells them, by calculation, whether they are right.
      </SectionHead>

      <div className="mt-16 grid gap-px border border-line bg-line md:mt-24 lg:grid-cols-2">
        <Reveal className="bg-bg p-8 md:p-12">
          <p className="eyebrow">AI investigation</p>
          <p className="mt-8 max-w-[40ch] text-2xl leading-[1.25] tracking-[-0.02em] md:text-[1.75rem]">
            It forms hypotheses, tests each one in the hydraulic model, and asks for the single reading that would
            settle the question.
          </p>
          <p className="mt-6 max-w-[46ch] text-[15px] leading-relaxed text-fg-2">
            When two pipes explain the data equally well, it does not guess. It computes which measurement would
            separate them, weighs that against the cost of sending someone to take it, and requests it.
          </p>
        </Reveal>
        <Reveal delay={80} className="bg-bg p-8 md:p-12">
          <p className="eyebrow">Hydraulic digital twin</p>
          <p className="mt-8 max-w-[40ch] text-2xl leading-[1.25] tracking-[-0.02em] md:text-[1.75rem]">
            A pressure-driven EPANET model of the building&rsquo;s water network, aligned pipe for pipe with the 3D
            model.
          </p>
          <dl className="mt-8 grid gap-y-3 border-t border-line pt-6">
            {spec.map(([n, t]) => (
              <div key={t} className="grid grid-cols-[4.5rem_1fr] items-baseline gap-3">
                <dt className="num text-2xl tracking-[-0.03em]">{n}</dt>
                <dd className="text-[15px] leading-snug text-fg-2">{t}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  );
}

// ───────────────────────────────────────────────────────── 03 how it works ──

const STEPS = [
  {
    k: "Detect",
    v: "A statistical control chart watches the live sensors against what the model expects for that hour of the day.",
  },
  {
    k: "Investigate",
    v: "The Investigation Agent simulates candidate leaks, ranks them, and requests the measurement with the highest expected information gain.",
  },
  {
    k: "Plan",
    v: "The Response Agent simulates isolations and pump adjustments, weighing water, energy and service. Unsafe options are rejected.",
  },
  {
    k: "Verify",
    v: "You approve. The twin applies the action and the outcome is checked against what was predicted.",
  },
];

export function HowItWorks() {
  return (
    <section className={`${shell} border-t border-line py-24 md:py-36`}>
      <SectionHead index="03" label="How it works" title="Detect. Investigate. Plan. Verify." />
      <ol className="relative mt-16 grid gap-y-12 md:mt-24 md:grid-cols-2 md:gap-x-8 lg:grid-cols-4">
        <span aria-hidden className="absolute inset-x-0 top-[5px] hidden h-px bg-line lg:block" />
        {STEPS.map((s, i) => (
          <Reveal as="li" key={s.k} delay={i * 90} className="relative">
            <span aria-hidden className="relative z-10 block size-[11px] rounded-full border border-fg bg-bg">
              <span className="absolute inset-[2px] rounded-full bg-fg" />
            </span>
            <p className="num mt-8 text-[13px] text-fg-3">Step 0{i + 1}</p>
            <h3 className="mt-2 text-[2rem] font-medium leading-none tracking-[-0.035em]">{s.k}</h3>
            <p className="mt-4 max-w-[34ch] text-[15px] leading-relaxed text-fg-2">{s.v}</p>
          </Reveal>
        ))}
      </ol>
    </section>
  );
}

// ───────────────────────────────────────────────────────────── 04 agents ──

const PIPELINE = [
  { label: "Sensors", agent: false },
  { label: "Anomaly detection", agent: false },
  { label: "Investigation Agent", agent: true },
  { label: "Response Agent", agent: true },
  { label: "Safety validation", agent: false },
  { label: "Human approval", agent: false },
  { label: "Twin execution", agent: false },
  { label: "Verification", agent: false },
];

const AGENTS = [
  {
    name: "Leak Investigation Agent",
    goal: "Find the most plausible fault, and decide which extra evidence is worth its cost.",
    tools: ["simulate_leak_candidate", "rank_leak_candidates", "estimate_information_gain", "request_available_measurement"],
    bound: "Never sees the injected fault. Stops on confidence, budget, or when the remaining candidates cannot be told apart.",
  },
  {
    name: "Response Planning Agent",
    goal: "Recommend the safest and most efficient response to what was found.",
    tools: ["simulate_valve_action", "simulate_pump_adjustment", "compare_interventions", "validate_safety"],
    bound: "Cannot recommend anything the deterministic safety validator rejects. Nothing runs without operator approval.",
  },
];

export function Agents() {
  return (
    <section className={`${shell} border-t border-line py-24 md:py-36`}>
      <SectionHead index="04" label="The AI system" title="Two agents. Everything else is physics.">
        Detection is statistics. Scoring, information gain and optimisation are numerical. Safety is a validator the
        agents cannot override. The agents do one thing: decide what to test, what to ask for, and what to recommend.
      </SectionHead>

      <Reveal className="mt-16 md:mt-24">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-3" aria-label="Processing pipeline">
          {PIPELINE.map((p, i) => (
            <li key={p.label} className="flex items-center gap-2">
              <span
                className={
                  p.agent
                    ? "bg-invert px-3 py-2 text-[13px] font-medium text-on-invert"
                    : "border border-line-strong px-3 py-2 text-[13px] text-fg-2"
                }
              >
                {p.label}
              </span>
              {i < PIPELINE.length - 1 && <ArrowRight className="size-3.5 text-fg-3" aria-hidden />}
            </li>
          ))}
        </ol>
      </Reveal>

      <div className="mt-10 grid gap-px border border-line bg-line lg:grid-cols-2">
        {AGENTS.map((a, i) => (
          <Reveal key={a.name} delay={i * 80} className="flex flex-col bg-bg p-8 md:p-12">
            <p className="eyebrow">Agent 0{i + 1}</p>
            <h3 className="mt-6 text-[1.75rem] font-medium leading-tight tracking-[-0.03em]">{a.name}</h3>
            <p className="mt-4 max-w-[44ch] text-[15px] leading-relaxed text-fg-2">{a.goal}</p>
            <ul className="mt-8 flex flex-wrap gap-2" aria-label={`${a.name} tools`}>
              {a.tools.map((t) => (
                <li key={t} className="border border-line bg-panel px-2.5 py-1.5 font-mono text-[11.5px] text-fg">
                  {t}
                </li>
              ))}
            </ul>
            <p className="mt-8 border-t border-line pt-5 text-[13px] leading-relaxed text-fg-2">{a.bound}</p>
          </Reveal>
        ))}
      </div>

      <Reveal className="mt-10">
        <Link
          href="/workflow"
          className="group inline-flex items-center gap-1.5 border-b border-fg/30 pb-0.5 text-[15px] font-medium transition-colors hover:border-fg"
        >
          Watch the agents work
          <ArrowUpRight className="size-4 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </Reveal>
    </section>
  );
}

// ────────────────────────────────────────────────────────────── final CTA ──

export function FinalCta() {
  return (
    <section data-theme="night" className="bg-bg text-fg">
      <div className={`${shell} flex flex-col items-start gap-12 py-28 md:py-40 lg:flex-row lg:items-end lg:justify-between`}>
        <div>
          <p className="eyebrow">Live demonstration</p>
          <h2 className="display mt-8 max-w-[12ch] !text-[clamp(2.75rem,7vw,7rem)]">Inject a leak. Watch it get found.</h2>
        </div>
        <div className="max-w-sm">
          <p className="text-[15px] leading-relaxed text-fg-2">
            The location stays hidden from the agents and from you until the investigation is over. Then reveal it and
            compare.
          </p>
          <LinkButton href="/twin?intro=1" size="lg" className="mt-8">
            Launch Simulation
            <ArrowRight className="size-4 transition-transform duration-200 group-hover/btn:translate-x-0.5" aria-hidden />
          </LinkButton>
        </div>
      </div>
    </section>
  );
}
