"use client";

import { Check, LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn, prose } from "@/lib/format";
import { linkOf, ROLE_NAME, type Hop, type Role, type Story } from "./story";

/** The drawing is laid out once at this size and scaled down to fit its column. */
const W = 1080;
const H = 452;

type Box = { x: number; y: number; w: number; h: number };
const ROW = 168;
const BOX: Record<Exclude<Role, "detector">, Box> = {
  orchestrator: { x: 449, y: 70, w: 210, h: 58 },
  simulator: { x: 0, y: ROW, w: 176, h: 58 },
  investigation: { x: 214, y: ROW, w: 176, h: 58 },
  response: { x: 466, y: ROW, w: 176, h: 58 },
  safety: { x: 680, y: ROW, w: 176, h: 58 },
  you: { x: 904, y: ROW, w: 176, h: 58 },
};
const centre = (b: Box) => b.x + b.w / 2;

type Pt = [number, number];
/** Each link from its upper end (the parent) to its lower end; a message going up runs it backwards. */
const LINK: Record<Exclude<Role, "orchestrator">, Pt[]> = {
  detector: [
    [554, 70],
    [554, 38],
  ],
  investigation: [
    [449, 99],
    [centre(BOX.investigation), 99],
    [centre(BOX.investigation), ROW],
  ],
  response: [
    [554, 128],
    [554, ROW],
  ],
  you: [
    [659, 99],
    [centre(BOX.you), 99],
    [centre(BOX.you), ROW],
  ],
  simulator: [
    [BOX.investigation.x, ROW + 29],
    [BOX.simulator.x + BOX.simulator.w, ROW + 29],
  ],
  safety: [
    [BOX.response.x + BOX.response.w, ROW + 29],
    [BOX.safety.x, ROW + 29],
  ],
};

const OUT_Y = 262;
/** Every box but the orchestrator hands down to the picture of its work below it. */
const DROPS: number[] = [centre(BOX.simulator), centre(BOX.investigation), centre(BOX.response), centre(BOX.safety), centre(BOX.you)];

const pathOf = (pts: Pt[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");

function hopPoints(h: Hop): Pt[] {
  const pts = LINK[linkOf(h) as Exclude<Role, "orchestrator">];
  // drawn parent to child; a message from the child travels the other way
  return PARENT_OF_LINK[linkOf(h)] === h.to ? [...pts].reverse() : pts;
}
const PARENT_OF_LINK: Record<string, Role> = {
  detector: "orchestrator",
  investigation: "orchestrator",
  response: "orchestrator",
  you: "orchestrator",
  simulator: "investigation",
  safety: "response",
};

/** Where the word riding the wire sits: the middle of the longest straight run of the route. */
function tagPoint(hops: Hop[]): Pt | null {
  let best: [Pt, Pt] | null = null;
  let len = -1;
  for (const h of hops) {
    const pts = hopPoints(h);
    for (let i = 1; i < pts.length; i++) {
      const l = Math.abs(pts[i][0] - pts[i - 1][0]) + Math.abs(pts[i][1] - pts[i - 1][1]);
      if (l > len) {
        len = l;
        best = [pts[i - 1], pts[i]];
      }
    }
  }
  if (!best) return null;
  const [[x0, y0], [x1, y1]] = best;
  // a short tool link is narrower than the word: it rides just above the wire instead of on it
  const lift = y0 === y1 && Math.abs(x1 - x0) < 70 ? 17 : 0;
  return [(x0 + x1) / 2, (y0 + y1) / 2 - lift];
}

const GO = "#12805c";

/** The mark before a role's name, here and in the line above the drawing. */
export function RoleMark({ role, className }: { role: Role; className?: string }) {
  if (role === "simulator" || role === "safety") return <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[2px] bg-ink", className)} />;
  if (role === "you") return <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full border-[1.5px] border-ink", className)} />;
  if (role === "orchestrator") return <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full bg-ink", className)} />;
  const tone = role === "detector" ? "bg-[#d97706]" : role === "investigation" ? "bg-brand-600" : "bg-[#0d9488]";
  return <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", tone, className)} />;
}

function Node({ role, story, style, tool }: { role: Role; story: Story; style: CSSProperties; tool?: boolean }) {
  const v = story.roles[role];
  const speaking = story.from === role || (story.to === role && story.current?.type === "tool_call");
  const ask = v.state === "ask";
  return (
    <div
      style={style}
      data-role={role}
      className={cn(
        "absolute flex flex-col justify-center border bg-white px-3.5 transition-[opacity,border-color,box-shadow] duration-300",
        tool ? "rounded-[5px] border-ink/70" : "rounded-[10px] border-line-strong",
        speaking && "border-ink shadow-[0_6px_18px_-8px_rgb(15_27_45/0.45)] [border-width:1.5px]",
        ask && "border-brand-600 shadow-[0_0_0_4px_rgb(37_99_235/0.14)] [border-width:1.5px]",
        v.state === "idle" && !speaking && "opacity-40",
      )}
    >
      <p className={cn("flex items-center gap-2 text-[14px] font-semibold leading-tight tracking-[-0.01em] text-ink", tool && "font-mono text-[13px] font-medium")}>
        {role === "orchestrator" ? (
          v.state === "done" ? (
            <Check aria-hidden className="size-3.5 shrink-0 text-[#12805c]" strokeWidth={2.6} />
          ) : (
            <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-[spin_2.4s_linear_infinite] text-ink-2 motion-reduce:animate-none" strokeWidth={2.2} />
          )
        ) : (
          <RoleMark role={role} />
        )}
        <span className="truncate">{ROLE_NAME[role]}</span>
      </p>
      <p
        data-status
        className={cn(
          "mt-1 truncate pl-[18px] text-[12.5px] leading-tight",
          ask ? "font-semibold text-brand-700" : speaking ? "font-medium text-ink" : "text-ink-2",
        )}
      >
        {v.text}
      </p>
    </div>
  );
}

function Section({ title, x, w, faded, children }: { title: string; x: number; w: number; faded: boolean; children: ReactNode }) {
  return (
    <section className={cn("absolute transition-opacity duration-300", faded && "opacity-40")} style={{ left: x, top: OUT_Y, width: w }}>
      <h2 className="border-b-2 border-line-strong pb-1.5 text-[14px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
      <div className="pt-3">{children}</div>
    </section>
  );
}

const COLS = 28;

function Suspects({ s }: { s: Story["suspects"] }) {
  const { total, tested, possible, found } = s;
  const legend: [string, string, number][] = [
    ["bg-fault", "leak found", found],
    ["bg-[#e0a526]", "possible", possible - found],
    ["bg-[#cfd5dd]", "ruled out", tested - possible],
    ["border border-[#b9c2cd] bg-white", "not simulated", total - tested],
  ];
  return (
    <>
      <div aria-hidden className="grid gap-[4.6px]" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            className={cn(
              "aspect-square rounded-full transition-colors duration-500",
              i < found ? "bg-fault" : i < possible ? "bg-[#e0a526]" : i < tested ? "bg-[#cfd5dd]" : "border border-[#b9c2cd] bg-white",
            )}
          />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-2" aria-label="Suspect pipes">
        {legend
          .filter(([, , n]) => n > 0)
          .map(([tone, label, n]) => (
            <li key={label} className="flex items-center gap-1.5">
              <span aria-hidden className={cn("size-2.5 rounded-[2px]", tone)} />
              <span className="num text-ink">{n}</span> {label}
            </li>
          ))}
      </ul>
    </>
  );
}

function Options({ story }: { story: Story }) {
  const opts = story.options;
  return (
    <>
      <ul className="grid grid-cols-4 gap-2" aria-label="Options the response agent simulated">
        {(opts.length ? opts : Array.from({ length: 8 }, (_, i) => ({ id: `_${i}`, state: "listed" as const }))).map((o) => {
          const empty = o.id.startsWith("_");
          const checking = story.checking === o.id;
          return (
            <li
              key={o.id}
              className={cn(
                "flex h-[30px] min-w-0 items-center justify-center gap-1 rounded-md border px-1.5 font-mono text-[11.5px] transition-[background-color,border-color,color,box-shadow] duration-300",
                o.state === "listed" && "border-dashed border-line-strong text-ink-2",
                o.state === "passed" && "border-line-strong bg-white text-ink",
                o.state === "blocked" && "border-fault/35 bg-fault/[0.07] text-fault",
                o.state === "chosen" && "border-ink bg-ink text-white",
                checking && "border-[#12805c] shadow-[0_0_0_3px_rgb(18_128_92/0.16)]",
              )}
            >
              {o.state === "chosen" && <Check aria-hidden className="size-3 shrink-0" strokeWidth={2.8} />}
              {o.state === "blocked" && <X aria-hidden className="size-3 shrink-0" strokeWidth={2.8} />}
              {!empty && <span className={cn("truncate", o.state === "blocked" && "line-through")}>{o.id}</span>}
              {!empty && (
                <span className="sr-only">
                  {o.state === "chosen" ? " recommended" : o.state === "blocked" ? " blocked by the safety rules" : o.state === "passed" ? " passed" : " not checked yet"}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {story.blocked && (
        <p className="mt-2.5 line-clamp-2 text-[12px] leading-snug text-ink-2">
          <span className="font-mono font-medium text-fault">{story.blocked.id}</span> blocked: {prose(story.blocked.reason)}
        </p>
      )}
    </>
  );
}

function Twin({ story, live }: { story: Story; live: boolean }) {
  const { actions, approved, verified } = story.twin;
  if (approved === false) return <p className="text-[12.5px] leading-snug text-ink-2">You rejected the plan. Nothing was changed.</p>;
  if (approved === null)
    return story.stage === "approval" ? (
      <div className="text-[12.5px] leading-snug">
        <p className="font-medium text-brand-700">Waiting for you.</p>
        {live && (
          <Link href="/twin" className="mt-1 inline-block font-medium text-brand-700 underline underline-offset-2">
            Approve in the Digital Twin
          </Link>
        )}
      </div>
    ) : (
      <p className="text-[12.5px] leading-snug text-ink-2">Nothing changes until you approve.</p>
    );
  const shown = actions.slice(0, 3);
  return (
    <div className="text-[12.5px] leading-snug">
      <ul className="space-y-1 font-mono text-[11.5px] text-ink">
        {shown.map((a) => (
          <li key={a}>{a}</li>
        ))}
        {actions.length > shown.length && <li className="text-ink-2">and {actions.length - shown.length} more</li>}
      </ul>
      <p className={cn("mt-2 flex items-center gap-1.5 font-medium", verified === null ? "text-ink-2" : verified ? "text-[#12805c]" : "text-fault")}>
        {verified === null ? null : verified ? <Check aria-hidden className="size-3.5" strokeWidth={2.6} /> : <X aria-hidden className="size-3.5" strokeWidth={2.6} />}
        {verified === null ? "Checking the readings…" : verified ? "Verified on the readings" : "Not confirmed by the readings"}
      </p>
    </div>
  );
}

/** Scale a fixed-size drawing down to the width it is given. */
function useFit(width: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, e.contentRect.width / width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  return { ref, scale };
}

export function RunDiagram({ story, live }: { story: Story; live: boolean }) {
  const { ref, scale } = useFit(W);
  const lit = new Set(story.hops.map(linkOf));
  const tag = story.tag ? tagPoint(story.hops) : null;
  const last = story.hops.at(-1);
  const det = story.roles.detector;
  const detSpeaking = story.from === "detector";
  const reached = (r: Role) => story.roles[r].state !== "idle";

  return (
    <div ref={ref} className="mx-auto w-full max-w-[1080px]" style={{ height: H * scale }}>
      <div className="relative origin-top-left" style={{ width: W, height: H, transform: `scale(${scale})` }}>
        <svg aria-hidden className="absolute inset-0 overflow-visible" width={W} height={H}>
          <defs>
            <marker id="aqx-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="#b9c2cd" />
            </marker>
            <marker id="aqx-arrow-go" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={GO} />
            </marker>
          </defs>
          {(Object.keys(LINK) as (keyof typeof LINK)[]).map((k) => (
            <path key={k} d={pathOf(LINK[k])} fill="none" stroke="#c9d1db" strokeWidth={1.25} markerEnd={k === "simulator" || k === "safety" ? "url(#aqx-arrow)" : undefined} />
          ))}
          {DROPS.map((x) => (
            <path key={x} d={`M${x} ${ROW + 58} V${OUT_Y - 6}`} fill="none" stroke="#c9d1db" strokeWidth={1.25} markerEnd="url(#aqx-arrow)" />
          ))}
          {story.hops.map((h) => (
            <path
              key={`${h.from}>${h.to}`}
              d={pathOf(hopPoints(h))}
              fill="none"
              stroke={GO}
              strokeWidth={2}
              strokeLinejoin="round"
              className="aqx-flow"
              markerEnd={h === last ? "url(#aqx-arrow-go)" : undefined}
            />
          ))}
        </svg>

        {/* the trigger: the detector, above the orchestrator */}
        <div
          data-role="detector"
          className={cn(
            "absolute left-[554px] top-0 flex h-[38px] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border bg-white px-4 text-[13.5px] transition-[border-color,box-shadow] duration-300",
            detSpeaking ? "border-ink shadow-[0_6px_18px_-8px_rgb(15_27_45/0.45)] [border-width:1.5px]" : "border-line-strong",
          )}
        >
          <RoleMark role="detector" />
          <span className="font-semibold text-ink">Detector</span>
          <span data-status className={cn(detSpeaking ? "font-medium text-ink" : "text-ink-2")}>
            {det.text}
          </span>
        </div>

        {(Object.keys(BOX) as (keyof typeof BOX)[]).map((r) => {
          const b = BOX[r];
          return <Node key={r} role={r} story={story} tool={r === "simulator" || r === "safety"} style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />;
        })}

        {tag && story.tag && (
          <span
            key={`${story.current?.id}`}
            className="aqx-tag absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[4px] border bg-white px-1.5 py-[1px] font-mono text-[11.5px] font-semibold leading-[16px]"
            style={{ left: tag[0], top: tag[1], color: GO, borderColor: GO }}
          >
            {story.tag}
          </span>
        )}

        <Section title="Suspect pipes" x={0} w={390} faded={!reached("investigation")}>
          <Suspects s={story.suspects} />
        </Section>
        <Section title="Options" x={466} w={390} faded={!reached("response")}>
          <Options story={story} />
        </Section>
        <Section title="The digital twin" x={904} w={176} faded={!reached("you") && story.twin.approved === null}>
          <Twin story={story} live={live} />
        </Section>
        {/* keeps the linked roles' names in the accessibility tree once, in reading order */}
        <span className="sr-only">{lit.size ? `${ROLE_NAME[story.from]} to ${story.to ? ROLE_NAME[story.to] : ""}` : ""}</span>
      </div>
    </div>
  );
}
