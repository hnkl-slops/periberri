import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../utils/cn.ts";

export type SelectOption<T extends string = string> = {
  value: T;
  label: string;
};

export type SelectProps<T extends string = string> = {
  value: T;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  size?: "xs" | "sm" | "md";
  className?: string;
  "aria-label"?: string;
};

const SIZE_CLASSES = {
  xs: "h-6 px-2 text-xs",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-[13px]",
} as const;

/** The look that `Select` and `SearchSelect` share. */
export const selectClassNames = {
  trigger: (size: keyof typeof SIZE_CLASSES) =>
    cn(
      "group flex w-full items-center justify-between gap-2 rounded-md border border-studio-border bg-studio-input text-left text-studio-fg transition-colors cursor-pointer select-none",
      "hover:border-studio-border-strong focus-visible:outline-none focus-visible:border-studio-fg focus-visible:ring-1 focus-visible:ring-studio-fg/20",
      SIZE_CLASSES[size],
    ),
  icon: "shrink-0 text-studio-muted transition-transform duration-150 group-data-popup-open:rotate-180 group-data-popup-open:text-studio-fg",
  popup:
    "studio-popover min-w-[max(var(--anchor-width),140px)] max-w-(--available-width) rounded-lg border border-studio-border bg-studio-elevated outline-none",
  item: cn(
    "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-studio-secondary outline-none cursor-pointer select-none",
    "data-highlighted:bg-studio-subtle data-highlighted:text-studio-fg data-selected:font-medium data-selected:text-studio-fg",
  ),
};

export function Select<T extends string = string>({
  value,
  onChange,
  options,
  size = "sm",
  className,
  "aria-label": ariaLabel,
}: SelectProps<T>) {
  return (
    <BaseSelect.Root
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <BaseSelect.Trigger
        aria-label={ariaLabel}
        className={cn(selectClassNames.trigger(size), className)}
      >
        <BaseSelect.Value className="min-w-0 truncate" />
        <BaseSelect.Icon className={selectClassNames.icon}>
          <ChevronDown className="size-3.5" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>

      <BaseSelect.Portal>
        <BaseSelect.Positioner align="start" sideOffset={4} alignItemWithTrigger={false} className="z-50 outline-none">
          <BaseSelect.Popup className={cn(selectClassNames.popup, "max-h-[min(var(--available-height),15rem)] overflow-y-auto p-1")}>
            {options.map((option) => (
              <BaseSelect.Item key={option.value} value={option.value} className={selectClassNames.item}>
                <BaseSelect.ItemText className="min-w-0 truncate">{option.label}</BaseSelect.ItemText>
                <BaseSelect.ItemIndicator>
                  <Check className="size-3.5 shrink-0 text-studio-accent-ink" />
                </BaseSelect.ItemIndicator>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
