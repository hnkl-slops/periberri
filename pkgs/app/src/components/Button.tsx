import { Button as BaseButton } from "@base-ui/react/button";
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { tv, type VariantProps } from "tailwind-variants";
import { cn } from "../utils/cn.ts";

const buttonVariants = tv({
  base: [
    "inline-flex items-center justify-center gap-1.5 rounded-md font-medium select-none shrink-0",
    "transition-colors duration-100 cursor-pointer",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-studio-canvas",
    "disabled:pointer-events-none disabled:opacity-45",
  ],
  variants: {
    variant: {
      primary:
        "bg-studio-primary text-studio-primary-fg hover:bg-studio-primary-hover shadow-2xs",
      secondary:
        "bg-studio-elevated text-studio-fg border border-studio-border hover:bg-studio-subtle hover:border-studio-border-strong",
      outline:
        "bg-transparent text-studio-fg border border-studio-border hover:bg-studio-subtle",
      ghost:
        "bg-transparent text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg",
      danger:
        "bg-studio-danger text-white hover:opacity-90 active:opacity-85 shadow-2xs",
      success:
        "bg-studio-success text-white hover:opacity-90 active:opacity-85 shadow-2xs",
      amber:
        "bg-studio-warm text-white hover:opacity-90 active:opacity-85 shadow-2xs",
    },
    size: {
      xs: "h-6 px-2 text-xs leading-none",
      sm: "h-7 px-2.5 text-xs leading-none",
      md: "h-8 px-3 text-[13px] leading-none",
      lg: "h-9 px-4 text-sm leading-none",
    },
    active: {
      true: "bg-studio-subtle text-studio-fg border-studio-fg/35 font-medium",
    },
  },
  defaultVariants: {
    variant: "secondary",
    size: "sm",
  },
});

export type ButtonProps = Omit<BaseButton.Props, "className"> &
  VariantProps<typeof buttonVariants> & {
    className?: string;
    loading?: boolean;
    leftIcon?: ReactNode;
  };

export function Button({
  className,
  variant,
  size,
  active,
  loading = false,
  disabled,
  leftIcon,
  children,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size, active }), className)}
      {...props}
    >
      {loading ? (
        <Loader2 className="size-3.5 animate-spin shrink-0" />
      ) : (
        leftIcon && <span className="shrink-0 flex items-center">{leftIcon}</span>
      )}
      {children}
    </BaseButton>
  );
}
