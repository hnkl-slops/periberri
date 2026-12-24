import { Slider as BaseSlider } from "@base-ui/react/slider";
import { cn } from "../utils/cn.ts";

export type SliderProps = {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  label: string;
  unit?: string;
};

/** A slider with its name and current value above the track. */
export function Slider({ value, min, max, step, onChange, label, unit }: SliderProps) {
  return (
    <BaseSlider.Root
      value={value}
      min={min}
      max={max}
      step={step}
      onValueChange={onChange}
      className="flex flex-col gap-1 select-none"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <BaseSlider.Label className="text-studio-secondary truncate">{label}</BaseSlider.Label>
        <span className="font-mono tabular-nums text-studio-fg shrink-0">
          {`${value}${unit ? ` ${unit}` : ""}`}
        </span>
      </div>

      <BaseSlider.Control className="group flex h-4 w-full items-center touch-none cursor-pointer">
        <BaseSlider.Track className="h-1.5 w-full rounded-full bg-studio-subtle ring-1 ring-inset ring-studio-border/60">
          <BaseSlider.Indicator className="rounded-full bg-studio-fg" />
          <BaseSlider.Thumb
            className={cn(
              "size-3 rounded-full border-2 border-studio-fg bg-studio-elevated shadow-xs",
              "group-hover:scale-110 data-dragging:scale-115 data-dragging:ring-2 data-dragging:ring-studio-accent/30",
              "has-focus-visible:ring-2 has-focus-visible:ring-studio-accent/60",
            )}
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
