import type { HTMLAttributes } from "react";
import { tv, type VariantProps } from "tailwind-variants";
import { cn } from "../utils/cn.ts";

export const badgeVariants = tv({
  base: "inline-flex items-center gap-1 rounded-md font-medium tracking-tight select-none shrink-0 border",
  variants: {
    variant: {
      default: "bg-studio-subtle text-studio-secondary border-studio-border",
      zinc: "bg-studio-subtle text-studio-secondary border-studio-border",
      cyan: "bg-studio-accent-soft text-studio-accent-ink border-studio-accent/25",
      amber: "bg-studio-warm/12 text-studio-warm border-studio-warm/25",
      emerald: "bg-studio-success/12 text-studio-success border-studio-success/25",
      rose: "bg-studio-danger/12 text-studio-danger border-studio-danger/25",
      outline: "bg-transparent text-studio-secondary border-studio-border",
    },
    size: {
      xs: "h-4.5 px-1.5 text-[11px] leading-none",
      sm: "h-5 px-2 text-xs leading-none",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "xs",
  },
});

const DOT_COLORS = {
  default: "bg-studio-muted",
  zinc: "bg-studio-muted",
  cyan: "bg-studio-accent",
  amber: "bg-studio-warm",
  emerald: "bg-studio-success",
  rose: "bg-studio-danger",
  outline: "bg-studio-muted",
} as const;

export type BadgeProps = HTMLAttributes<HTMLSpanElement> &
  VariantProps<typeof badgeVariants> & {
    dot?: boolean;
  };

export function Badge({
  className,
  variant = "default",
  size = "xs",
  dot = false,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(badgeVariants({ variant, size }), className)}
      {...props}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn("size-1.5 rounded-full shrink-0", DOT_COLORS[variant])}
        />
      )}
      {children}
    </span>
  );
}
