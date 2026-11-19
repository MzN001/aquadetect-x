"use client";

import { useEffect, useMemo, useRef } from "react";
import { cn, prose } from "@/lib/format";
import type { WorkflowEvent } from "@/lib/types";
import { RoleMark } from "./RunDiagram";
import { callRows } from "./story";

function took(ms: number | null) {
  if (ms === null) return "";
  if (ms < 1) return "<1 ms";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The agents' tool calls as a log table, growing as the run plays; the newest call is marked. */
export function CallLog({ events }: { events: WorkflowEvent[] }) {
  const rows = useMemo(() => callRows(events), [events]);
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // follow the newest call, unless the reader has scrolled back up to look at an earlier one
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (rows.length === 0) pinned.current = true;
    if (pinned.current) el.scrollTop = el.scrollHeight;
  }, [rows.length]);

  return (
    <section aria-labelledby="aqx-calls" className="mt-9">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b-2 border-line-strong pb-1.5">
        <h2 id="aqx-calls" className="text-[14px] font-semibold tracking-[-0.01em] text-ink">
          Agent call log
        </h2>
        <p className="text-[12.5px] text-ink-2">
          <span className="num text-ink">{rows.length}</span> tool calls, each recorded with what came back
        </p>
      </div>
      <div
        ref={box}
        tabIndex={0}
        aria-label="Agent call log, scrollable"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="scroll-quiet max-h-[262px] overflow-auto rounded-b-lg focus-visible:outline-2 focus-visible:outline-brand-500"
      >
        <table className="w-full min-w-[760px] table-fixed border-collapse text-left text-[12.5px] leading-snug">
          <colgroup>
            <col className="w-[68px]" />
            <col className="w-[124px]" />
            <col className="w-[214px]" />
            <col />
            <col />
            <col className="w-[64px]" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-white/95 text-[11.5px] text-ink-2 backdrop-blur">
            <tr className="border-b border-line">
              <th scope="col" className="py-2 pr-2 font-medium">Time</th>
              <th scope="col" className="py-2 pr-2 font-medium">Agent</th>
              <th scope="col" className="py-2 pr-3 font-medium">Tool called</th>
              <th scope="col" className="py-2 pr-3 font-medium">Asked</th>
              <th scope="col" className="py-2 pr-3 font-medium">Returned</th>
              <th scope="col" className="py-2 text-right font-medium">Took</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const latest = i === rows.length - 1;
              const bad = r.status === "rejected" || r.status === "failed";
              return (
                <tr key={r.id} className={cn("border-b border-line/70 transition-colors duration-300", latest && "bg-[#12805c]/[0.07]")}>
                  <td className="num py-1.5 pr-2 text-ink-2">+{r.t.toFixed(1)} s</td>
                  <td className="py-1.5 pr-2">
                    <span className="flex items-center gap-1.5 text-ink">
                      <RoleMark role={r.agent} className="size-2" />
                      {r.agent === "investigation" ? "Investigation" : "Response"}
                    </span>
                  </td>
                  <td className="truncate py-1.5 pr-3 font-mono text-[11.5px] text-ink" title={r.tool}>
                    {r.tool}
                  </td>
                  <td className="truncate py-1.5 pr-3 text-ink-2" title={r.asked}>
                    {prose(r.asked)}
                  </td>
                  <td className={cn("truncate py-1.5 pr-3", bad ? "font-medium text-fault" : "text-ink")} title={r.returned ?? undefined}>
                    {r.returned ? prose(r.returned) : <span className="text-ink-2">running…</span>}
                  </td>
                  <td className="num py-1.5 text-right text-ink-2">{took(r.ms)}</td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-ink-2">
                  No calls yet. The agents start calling their tools once the detector raises the alarm.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
