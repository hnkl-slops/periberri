import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "../utils/cn.ts";

export type SwitchProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  "aria-label"?: string;
};

export function Switch({
  checked,
  onCheckedChange,
  label,
  "aria-label": ariaLabel,
}: SwitchProps) {
  // A label around the switch makes a click on its text toggle the switch.
  const Wrapper = label ? "label" : "span";
  return (
    <Wrapper className="inline-flex items-center gap-2 select-none">
      <BaseSwitch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={ariaLabel ?? label}
        className={cn(
          "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer",
          "bg-studio-subtle border-studio-border-strong hover:border-studio-muted",
          "data-checked:bg-studio-primary data-checked:border-studio-primary",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-studio-canvas",
        )}
      >
        <BaseSwitch.Thumb className="pointer-events-none block size-3 translate-x-0.5 rounded-full bg-studio-muted shadow-xs transition-transform duration-150 data-checked:translate-x-4 data-checked:bg-studio-primary-fg" />
      </BaseSwitch.Root>
      {label && <span className="cursor-pointer text-xs leading-tight text-studio-fg">{label}</span>}
    </Wrapper>
  );
}
