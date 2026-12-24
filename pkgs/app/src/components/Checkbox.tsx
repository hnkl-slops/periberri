import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check, Minus } from "lucide-react";
import { cn } from "../utils/cn.ts";

export type CheckboxProps = {
  checked: boolean;
  indeterminate?: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
};

export function Checkbox({
  checked,
  indeterminate = false,
  onCheckedChange,
  label,
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: CheckboxProps) {
  // A label around the box makes a click on its text toggle the box.
  const Wrapper = label ? "label" : "span";
  return (
    <Wrapper
      className={cn(
        "inline-flex items-center gap-2 select-none",
        disabled && "opacity-45 pointer-events-none",
        className,
      )}
    >
      <BaseCheckbox.Root
        checked={checked}
        indeterminate={indeterminate}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer",
          "bg-studio-input border-studio-border-strong hover:border-studio-fg/60",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-studio-canvas",
          "data-checked:bg-studio-primary data-checked:border-studio-primary data-checked:text-studio-primary-fg",
          "data-indeterminate:bg-studio-primary data-indeterminate:border-studio-primary data-indeterminate:text-studio-primary-fg",
        )}
      >
        <BaseCheckbox.Indicator>
          {indeterminate ? <Minus className="size-3 stroke-[3]" /> : <Check className="size-3 stroke-[3]" />}
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      {label && <span className="cursor-pointer text-xs leading-tight text-studio-fg">{label}</span>}
    </Wrapper>
  );
}
