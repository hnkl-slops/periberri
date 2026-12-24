import { useEffect, useRef, useState } from "react";
import { cn } from "../utils/cn.ts";
import { useTranslation } from "../locales/index.ts";

export type ColorSwatchProps = {
  color: string;
  size?: "xs" | "sm" | "md" | "lg";
  active?: boolean;
  label?: string;
  onClick?: () => void;
  className?: string;
};

const SWATCH_SIZES = {
  xs: "size-4 rounded-[4px]",
  sm: "size-5 rounded-md",
  md: "size-6 rounded-md",
  lg: "size-8 rounded-md",
} as const;

const CHECKER_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(128,128,128,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.22) 75%)",
  backgroundSize: "8px 8px",
  backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0",
} as const;

export function ColorSwatch({
  color,
  size = "sm",
  active = false,
  label,
  onClick,
  className,
}: ColorSwatchProps) {
  const t = useTranslation();
  const inner = (
    <>
      <span
        aria-hidden="true"
        className="absolute inset-0 bg-studio-subtle"
        style={CHECKER_STYLE}
      />
      <span
        aria-hidden="true"
        className="absolute inset-0"
        style={{ backgroundColor: color }}
      />
    </>
  );

  const sharedClasses = cn(
    "relative inline-block overflow-hidden border shrink-0 transition-all",
    active
      ? "border-studio-fg ring-2 ring-studio-accent/40"
      : "border-studio-border-strong hover:border-studio-fg/60",
    SWATCH_SIZES[size],
    className,
  );

  if (onClick) {
    return (
      <button
        type="button"
        aria-label={label ?? t('parts.selectColor', { color })}
        title={label ?? color}
        onClick={onClick}
        className={cn(
          sharedClasses,
          "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50",
        )}
      >
        {inner}
      </button>
    );
  }

  return (
    <span
      role="img"
      aria-label={label ?? color}
      title={label ?? color}
      className={sharedClasses}
    >
      {inner}
    </span>
  );
}

const DEFAULT_PALETTE = [
  "#0ea5e9",
  "#38bdf8",
  "#6366f1",
  "#10b981",
  "#f97316",
  "#ef4444",
  "#f4f4f6",
  "#71717a",
  "#111111",
] as const;

const CSS_COLOR = /^(#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([\d\s.,/%]+\))$/i;

export function isCssColor(text: string): boolean {
  return CSS_COLOR.test(text);
}

function normalizeColor(raw: string): string | null {
  const text = raw.trim();
  return normalizeHex(text) ?? (isCssColor(text) ? text : null);
}

const SHORT_HEX = /^#?[0-9a-f]{3}$/i;

function normalizeHex(raw: string): string | null {
  const text = raw.trim();
  const cleaned = text.replace(/^#/, "");
  if (SHORT_HEX.test(text)) {
    const [r, g, b] = cleaned;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  return null;
}

export type ColorInputProps = {
  /** `#rrggbb`, or a color with an alpha such as `rgba(0, 0, 0, 0.5)`. */
  value: string;
  onChange: (color: string) => void;
  label?: string;
  presets?: readonly string[];
  /** Takes only `#rrggbb`. */
  isOpaque?: boolean;
  disabled?: boolean;
  size?: "xs" | "sm";
  className?: string;
};

export function ColorInput({
  value,
  onChange,
  label,
  presets = DEFAULT_PALETTE,
  isOpaque = false,
  disabled = false,
  size = "sm",
  className,
}: ColorInputProps) {
  const t = useTranslation();
  const [draft, setDraft] = useState(value);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!popoverOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [popoverOpen]);

  const normalizeDraft = isOpaque ? normalizeHex : normalizeColor;

  const commitDraft = () => {
    const normalized = normalizeDraft(draft);
    if (normalized) {
      onChange(normalized);
      setDraft(normalized);
    } else {
      setDraft(value);
    }
  };

  const safeNativeHex = normalizeHex(value) ?? "#0ea5e9";

  return (
    <div
      ref={rootRef}
      className={cn(
        "relative flex flex-col gap-1",
        disabled && "opacity-45 pointer-events-none",
        className,
      )}
    >
      {label && (
        <span className="text-xs text-studio-secondary">{label}</span>
      )}

      <div
        className={cn(
          "flex items-center gap-1.5 rounded-md border border-studio-border bg-studio-input px-1.5 transition-colors",
          "hover:border-studio-border-strong focus-within:border-studio-fg focus-within:ring-1 focus-within:ring-studio-fg/20",
          size === "xs" ? "h-6 text-xs" : "h-7 text-xs",
        )}
      >
        <ColorSwatch
          color={normalizeColor(value) ?? safeNativeHex}
          size="xs"
          label={t('parts.openColorPicker')}
          onClick={() => setPopoverOpen((prev) => !prev)}
        />
        <input
          type="text"
          value={draft}
          disabled={disabled}
          aria-label={label ? t('parts.hexColorOf', { label }) : t('parts.hexColor')}
          onChange={(e) => {
            setDraft(e.target.value);
            const maybe = normalizeDraft(e.target.value);
            // Three digits may be the start of six, so they wait for Enter or blur.
            if (maybe && !SHORT_HEX.test(e.target.value.trim())) onChange(maybe);
          }}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitDraft();
            if (e.key === "Escape") setDraft(value);
          }}
          className="w-full min-w-0 bg-transparent font-mono text-studio-fg outline-none"
        />
      </div>

      {popoverOpen && (
        <div className="studio-popover absolute left-0 top-full z-50 mt-1 w-48 rounded-lg border border-studio-border bg-studio-elevated p-2">
          <label className="flex items-center justify-between gap-2 text-xs text-studio-secondary mb-2 cursor-pointer">
            <span>{t('parts.systemPicker')}</span>
            <input
              type="color"
              value={safeNativeHex}
              onChange={(e) => {
                onChange(e.target.value);
                setDraft(e.target.value);
              }}
              className="h-6 w-12 cursor-pointer rounded border border-studio-border bg-transparent p-0"
            />
          </label>

          {presets.length > 0 && (
            <div className="grid grid-cols-9 gap-1 pt-2 border-t border-studio-border">
              {presets.map((preset) => (
                <ColorSwatch
                  key={preset}
                  color={preset}
                  size="xs"
                  active={normalizeHex(preset) === safeNativeHex}
                  onClick={() => {
                    onChange(preset);
                    setDraft(preset);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
