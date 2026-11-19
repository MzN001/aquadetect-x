"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/lib/format";
import { useAqx } from "@/lib/store";

/** The four experiences, in the order a visitor meets them. */
const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/twin", label: "Digital Twin" },
  { href: "/workflow", label: "Agent Workflow" },
  { href: "/consumption", label: "Consumption" },
];

/** The team's mark: a shield round a drop that listens, over a pipe with its sensor. */
export function Wordmark({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-[16px] font-bold tracking-[-0.025em] text-[#0a1c38]", className)}>
      {/* served as is: the Vercel services deployment has no /_next/image optimiser */}
      <Image src="/brand/aquadetect-mark.png" alt="" width={26} height={28} priority unoptimized className="h-7 w-auto shrink-0" />
      <span className={cn(compact && "max-[480px]:sr-only")}>AquaDetect X</span>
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

  const status =
    conn === "online"
      ? { text: "Simulation online", dot: "bg-ok" }
      : conn === "connecting"
        ? { text: "Connecting", dot: "bg-warn animate-pulse-soft" }
        : { text: "Simulation offline", dot: "bg-fg-3" };

  return (
    <header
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
