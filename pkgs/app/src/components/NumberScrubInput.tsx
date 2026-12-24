import { useEffect, useRef, useState } from "react";
import { cn } from "../utils/cn.ts";
import { useEventCallback } from "../utils/hooks.ts";
import { useTranslation } from "../locales/index.ts";

export type NumberScrubLabelColor =
  | "default"
  | "x"
  | "y"
  | "z"
  | "w"
  | "cyan"
  | "amber"
  | "emerald";

export type NumberScrubInputProps = {
  value: number;
  onChange: (value: number) => void;
  /** Called once when a drag ends or an edited value is committed via Enter/blur. */
  onCommit?: (value: number) => void;
  /** Drag-to-scrub prefix label (e.g. "X", "Y", "Z", "Dur", "Speed"). */
  label?: string;
  labelColor?: NumberScrubLabelColor;
  min?: number;
  max?: number;
  /** Step increment per drag unit and arrow-key press. Default: 0.1. */
  step?: number;
  /** Decimal digits displayed when not editing. Defaults based on `step`. */
  precision?: number;
  /** Pixels of horizontal drag per `step`. Default: 4. */
  pixelsPerStep?: number;
  unit?: string;
  size?: "xs" | "sm";
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
};

const LABEL_COLOR_CLASSES: Record<NumberScrubLabelColor, string> = {
  default:
    "text-studio-muted hover:text-studio-fg bg-studio-subtle/60 border-r border-studio-border",
  x: "text-studio-danger bg-studio-danger/10 border-r border-studio-danger/20",
  y: "text-studio-success bg-studio-success/10 border-r border-studio-success/20",
  z: "text-studio-accent-ink bg-studio-accent-soft border-r border-studio-accent/20",
  w: "text-studio-warm bg-studio-warm/10 border-r border-studio-warm/20",
  cyan: "text-studio-accent-ink bg-studio-accent-soft border-r border-studio-accent/20",
  amber: "text-studio-warm bg-studio-warm/10 border-r border-studio-warm/20",
  emerald:
    "text-studio-success bg-studio-success/10 border-r border-studio-success/20",
};

function clampValue(val: number, min?: number, max?: number): number {
  let out = val;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

function inferPrecision(step: number): number {
  if (Number.isInteger(step)) return 0;
  const parts = String(step).split(".");
  return Math.min(4, parts[1]?.length ?? 2);
}

function roundToPrecision(val: number, precision: number): number {
  const factor = 10 ** precision;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Unity / Blender-style numeric input for Inspector fields (`x/y/z`, `duration`,
 * `f32` Behavior fields). Drag the label horizontally to scrub (`Shift` for 0.1x
 * fine precision, `Alt` for 10x coarse) or click the value to type directly.
 */
export function NumberScrubInput({
  value,
  onChange,
  onCommit,
  label,
  labelColor = "default",
  min,
  max,
  step = 0.1,
  precision,
  pixelsPerStep = 4,
  unit,
  size = "xs",
  disabled = false,
  className,
  "aria-label": ariaLabel,
}: NumberScrubInputProps) {
  const t = useTranslation();
  const resolvedPrecision = precision ?? inferPrecision(step);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const dragRef = useRef<{
    startX: number;
    startValue: number;
    latestValue: number;
    moved: boolean;
  } | null>(null);

  const formatted = Number.isFinite(value)
    ? roundToPrecision(value, resolvedPrecision).toFixed(resolvedPrecision)
    : "0";

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commitDraft = useEventCallback(() => {
    setEditing(false);
    const parsed = Number.parseFloat(draft.trim());
    if (!Number.isFinite(parsed)) return;
    const clamped = roundToPrecision(
      clampValue(parsed, min, max),
      resolvedPrecision,
    );
    if (clamped !== value) {
      onChange(clamped);
    }
    onCommit?.(clamped);
  });

  const handleLabelPointerDown = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        startX: e.clientX,
        startValue: value,
        latestValue: value,
        moved: false,
      };
      setScrubbing(true);
      document.body.style.cursor = "ew-resize";
      document.body.style.userSelect = "none";
    },
  );

  const handleLabelPointerMove = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) < 2) return;
      drag.moved = true;

      const multiplier = e.shiftKey ? 0.1 : e.altKey ? 10 : 1;
      const deltaSteps = dx / Math.max(1, pixelsPerStep);
      const rawNext = drag.startValue + deltaSteps * step * multiplier;
      const next = roundToPrecision(
        clampValue(rawNext, min, max),
        e.shiftKey ? Math.min(4, resolvedPrecision + 1) : resolvedPrecision,
      );
      if (next !== drag.latestValue) {
        drag.latestValue = next;
        onChange(next);
      }
    },
  );

  const finishDrag = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      setScrubbing(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (drag.moved) {
        onCommit?.(drag.latestValue);
      } else {
        setDraft(formatted);
        setEditing(true);
      }
    },
  );

  const handleKeyDown = useEventCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitDraft();
      } else if (e.key === "Escape") {
        e.preventDefault();
        setEditing(false);
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const dir = e.key === "ArrowUp" ? 1 : -1;
        const mult = e.shiftKey ? 0.1 : e.altKey ? 10 : 1;
        const current = Number.parseFloat(draft);
        const base = Number.isFinite(current) ? current : value;
        const next = roundToPrecision(
          clampValue(base + dir * step * mult, min, max),
          resolvedPrecision,
        );
        setDraft(next.toFixed(resolvedPrecision));
        onChange(next);
      }
    },
  );

  return (
    <div
      className={cn(
        "flex items-center rounded-md border bg-studio-input overflow-hidden transition-colors select-none",
        size === "xs" ? "h-6 text-xs" : "h-7 text-xs",
        scrubbing || editing
          ? "border-studio-fg ring-1 ring-studio-fg/20"
          : "border-studio-border hover:border-studio-border-strong",
        disabled && "opacity-45 pointer-events-none",
        className,
      )}
    >
      {label && (
        <div
          role="presentation"
          title={t('parts.scrubHint')}
          onPointerDown={handleLabelPointerDown}
          onPointerMove={handleLabelPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          className={cn(
            "flex h-full items-center justify-center px-1.5 font-semibold tracking-tight cursor-ew-resize touch-none shrink-0 transition-colors",
            LABEL_COLOR_CLASSES[labelColor],
          )}
        >
          {label}
        </div>
      )}

      {editing ? (
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          value={draft}
          aria-label={ariaLabel ?? label ?? t('parts.numericValue')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={handleKeyDown}
          className="w-full min-w-0 h-full bg-studio-canvas px-1.5 font-mono tabular-nums text-studio-fg outline-none"
        />
      ) : (
        <div
          role="spinbutton"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel ?? label ?? t('parts.numericValue')}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          onPointerDown={label ? undefined : handleLabelPointerDown}
          onPointerMove={label ? undefined : handleLabelPointerMove}
          onPointerUp={label ? undefined : finishDrag}
          onPointerCancel={label ? undefined : finishDrag}
          onClick={() => {
            if (label && !disabled) {
              setDraft(formatted);
              setEditing(true);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setDraft(formatted);
              setEditing(true);
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const dir = e.key === "ArrowUp" ? 1 : -1;
              const mult = e.shiftKey ? 0.1 : e.altKey ? 10 : 1;
              const next = roundToPrecision(
                clampValue(value + dir * step * mult, min, max),
                resolvedPrecision,
              );
              onChange(next);
              onCommit?.(next);
            }
          }}
          className={cn(
            "flex-1 min-w-0 h-full flex items-center px-1.5 font-mono tabular-nums text-studio-fg truncate outline-none focus-visible:bg-studio-subtle",
            label ? "cursor-text" : "cursor-ew-resize touch-none",
          )}
        >
          {formatted}
        </div>
      )}

      {unit && (
        <span className="shrink-0 pr-1.5 font-mono text-[11px] text-studio-muted">
          {unit}
        </span>
      )}
    </div>
  );
}
