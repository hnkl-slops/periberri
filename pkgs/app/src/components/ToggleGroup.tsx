import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";
import { cn } from "../utils/cn.ts";

export type ToggleGroupOption<T extends string = string> = {
  value: T;
  label?: ReactNode;
  icon?: ReactNode;
  title?: string;
};

export type ToggleGroupProps<T extends string = string> = {
  options: readonly ToggleGroupOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
  "aria-label"?: string;
};

/** A row of buttons of which exactly one is pressed. */
export function ToggleGroup<T extends string = string>({
  options,
  value,
  onValueChange,
  className,
  "aria-label": ariaLabel,
}: ToggleGroupProps<T>) {
  return (
    <BaseToggleGroup
      aria-label={ariaLabel}
      value={[value]}
      onValueChange={([next]) => {
        // Pressing the pressed button would leave none pressed.
        if (next !== undefined) onValueChange(next);
      }}
      className={cn(
        "inline-flex items-center rounded-md border border-studio-border bg-studio-subtle p-0.5 gap-0.5 select-none",
        className,
      )}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          title={option.title}
          className={cn(
            "inline-flex h-6 items-center justify-center gap-1 rounded-[5px] px-2.5 text-xs font-medium transition-colors cursor-pointer [&_svg]:size-3.5",
            "text-studio-secondary hover:text-studio-fg",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50",
            "data-pressed:bg-studio-elevated data-pressed:text-studio-fg data-pressed:shadow-2xs data-pressed:ring-1 data-pressed:ring-studio-border/80",
          )}
        >
          {option.icon}
          {option.label}
        </Toggle>
      ))}
    </BaseToggleGroup>
  );
}
