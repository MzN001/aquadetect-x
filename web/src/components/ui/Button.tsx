import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/format";

type Variant = "primary" | "outline" | "quiet" | "danger";
type Size = "sm" | "md" | "lg";

const base =
  "group/btn inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] font-medium tracking-[-0.01em] " +
  "transition-[background-color,color,border-color,opacity,transform,box-shadow,filter] duration-[160ms] ease-out " +
  "active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 select-none";

const variants: Record<Variant, string> = {
  primary:
    "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-[0_6px_16px_-6px_rgb(37_99_235/0.6),inset_0_1px_0_rgb(255_255_255/0.22)] hover:brightness-110",
  outline: "border border-line-strong bg-panel/70 text-fg hover:border-brand-400 hover:bg-brand-50/60",
  quiet: "text-fg-2 hover:text-fg hover:bg-fg/[0.06]",
  danger: "border border-fault/50 text-fault hover:bg-fault/10",
};

const sizes: Record<Size, string> = {
  sm: "h-9 px-3.5 text-[13px]",
  md: "h-10 px-4 text-sm",
  lg: "h-12 rounded-xl px-6 text-[15px]",
};

interface Common {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: Common & ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(base, variants[variant], sizes[size], className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function LinkButton({
  variant = "primary",
  size = "md",
  className,
  children,
  ...rest
}: Omit<Common, "loading"> & ComponentProps<typeof Link>) {
  return (
    <Link className={cn(base, variants[variant], sizes[size], className)} {...rest}>
      {children}
    </Link>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent", className)}
    />
  );
}
