"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/lib/format";
import { useAqx, useTwinUi } from "@/lib/store";

const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/twin", label: "Digital Twin" },
  { href: "/workflow", label: "Agent Workflow" },
  { href: "/results", label: "Results" },
];

export function Wordmark({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.02em]", className)}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
        <circle cx="9" cy="9" r="8.25" stroke="currentColor" strokeWidth="1.5" />
        <path d="M9 4.2c2 2.5 3 4.1 3 5.6a3 3 0 1 1-6 0c0-1.5 1-3.1 3-5.6Z" fill="currentColor" />
      </svg>
      <span className={cn(compact && "max-[480px]:sr-only")}>
        AquaDetect <span className="font-mono text-[13px] font-medium">X</span>
      </span>
    </span>
  );
}

/** Starts the live connection once and keeps it for the whole visit. */
export function LiveConnection() {
  const connect = useAqx((s) => s.connect);
  const loadStatic = useAqx((s) => s.loadStatic);
  useEffect(() => {
    void loadStatic();
    connect();
  }, [connect, loadStatic]);
  return null;
}

export function Nav() {
  const pathname = usePathname();
  const conn = useAqx((s) => s.conn);
  const engine = useAqx((s) => s.health?.engine ?? s.sim?.engine ?? null);
  const xray = useTwinUi((s) => s.xray);
  const night = pathname.startsWith("/twin") && xray;
  // the agent workflow is the white-and-blue page; the bar follows it
  const theme = night ? "night" : pathname.startsWith("/workflow") ? "sky" : undefined;

  const status =
    conn === "online"
      ? { text: "Simulation online", dot: "bg-ok" }
      : conn === "connecting"
        ? { text: "Connecting", dot: "bg-warn animate-pulse-soft" }
        : { text: "Simulation offline", dot: "bg-fg-3" };

  return (
    <header
      data-theme={theme}
      className={cn(
        "fixed inset-x-0 top-0 z-50 h-(--nav-h) border-b border-line bg-bg/92 text-fg backdrop-blur-md transition-colors duration-500",
      )}
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:bg-invert focus:px-3 focus:py-1.5 focus:text-sm focus:text-on-invert"
      >
        Skip to content
      </a>
      <div className="mx-auto flex h-full max-w-[1680px] items-center justify-between gap-3 px-4 sm:gap-6 sm:px-5 md:px-8">
        <Link href="/" aria-label="AquaDetect X, overview" className="shrink-0">
          <Wordmark compact />
        </Link>

        <nav aria-label="Primary" className="flex min-w-0 items-center gap-0 md:gap-1">
          {LINKS.map((l) => {
            const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-label={l.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative px-2.5 py-2 text-[13px] font-medium tracking-[-0.01em] transition-colors duration-150 md:px-3.5",
                  active ? "text-fg" : "text-fg-2 hover:text-fg",
                )}
              >
                <span aria-hidden className="max-sm:hidden">
                  {l.label}
                </span>
                <span aria-hidden className="sm:hidden">
                  {l.label.split(" ").pop()}
                </span>
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-x-2.5 -bottom-px h-px origin-left bg-invert transition-transform duration-300 ease-out md:inset-x-3.5",
                    active ? "scale-x-100" : "scale-x-0",
                  )}
                />
              </Link>
            );
          })}
        </nav>

        <div className="hidden shrink-0 items-center gap-4 lg:flex" role="status" aria-live="polite">
          {engine && conn === "online" && (
            <span className="eyebrow" title={engine.note}>
              {engine.mode === "llm" ? (engine.model ?? "LLM engine") : "Policy engine"}
            </span>
          )}
          <span className="eyebrow inline-flex items-center gap-2">
            <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
            {status.text}
          </span>
        </div>
      </div>
    </header>
  );
}
