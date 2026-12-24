import { Button as BaseButton } from "@base-ui/react/button";
import { tv, type VariantProps } from "tailwind-variants";
import { cn } from "../utils/cn.ts";

const iconButtonVariants = tv({
  base: [
    "inline-flex items-center justify-center rounded-md transition-colors duration-100 shrink-0 select-none cursor-pointer",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50",
    "disabled:pointer-events-none disabled:opacity-40",
  ],
  variants: {
    variant: {
      default:
        "bg-studio-elevated text-studio-fg border border-studio-border hover:bg-studio-subtle hover:border-studio-border-strong",
      secondary:
        "bg-studio-subtle text-studio-secondary border border-studio-border hover:text-studio-fg hover:border-studio-border-strong",
      ghost:
        "bg-transparent text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg",
      accent:
        "bg-studio-accent-soft text-studio-accent-ink border border-studio-accent/25 hover:bg-studio-accent/20",
      danger:
        "bg-transparent text-studio-secondary hover:bg-studio-danger/12 hover:text-studio-danger",
    },
    size: {
      xs: "h-6 w-6 [&_svg]:size-3.5",
      sm: "h-7 w-7 [&_svg]:size-3.5",
      md: "h-8 w-8 [&_svg]:size-4",
      lg: "h-9 w-9 [&_svg]:size-4",
    },
    pressed: {
      true: "bg-studio-subtle text-studio-fg border border-studio-border-strong shadow-2xs",
      false: "",
    },
  },
  defaultVariants: {
    variant: "ghost",
    size: "sm",
    pressed: false,
  },
});

export type IconButtonProps = Omit<BaseButton.Props, "className"> &
  VariantProps<typeof iconButtonVariants> & {
    className?: string;
    /** Accessible label and native tooltip text. */
    label: string;
  };

export function IconButton({
  className,
  variant,
  size,
  pressed = false,
  label,
  title,
  ...props
}: IconButtonProps) {
  return (
    <BaseButton
      aria-label={label}
      aria-pressed={pressed || undefined}
      title={title ?? label}
      className={cn(iconButtonVariants({ variant, size, pressed }), className)}
      {...props}
    />
  );
}
