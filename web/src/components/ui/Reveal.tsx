"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/format";

/**
 * Fades content up as it enters the viewport. Content is visible by default:
 * the hidden state is only applied after hydration to elements still below
 * the fold, so nothing depends on JavaScript to be readable.
 */
export function Reveal({
  children,
  className,
  delay = 0,
  as: Tag = "div",
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  as?: "div" | "section" | "li" | "article";
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (el.getBoundingClientRect().top < window.innerHeight * 0.92) return;
    el.dataset.reveal = "pending";
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        el.dataset.reveal = "in";
        io.disconnect();
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <Tag
      ref={ref as never}
      style={{ "--reveal-delay": `${delay}ms` } as CSSProperties}
      className={cn(
        "transition-[opacity,transform] duration-700 ease-out [transition-delay:var(--reveal-delay)]",
        "data-[reveal=pending]:translate-y-3 data-[reveal=pending]:opacity-0",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
