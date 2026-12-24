import { AlertTriangle, Check } from "lucide-react";
import { cn } from "../utils/cn.ts";

export type AutoSaveStatus = "saved" | "saving" | "dirty" | "recovery";

export type AutoSaveRingProps = {
  status: AutoSaveStatus;
  /** Optional 0..1 ring fill progress (e.g. countdown to next autosave). */
  progress?: number;
  /** Short label rendered next to the ring. */
  label: string;
  /** Tooltip title shown on hover. */
  tooltip: string;
  /** Clicking the ring triggers an immediate save or recovery inspection. */
  onClick?: () => void;
  className?: string;
};

const RING_SIZE = 18;
const RING_RADIUS = 7;
const RING_STROKE = 2;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const STATUS_COLORS: Record<AutoSaveStatus, string> = {
  saved: "text-studio-success",
  saving: "text-studio-accent",
  dirty: "text-studio-warm",
  recovery: "text-studio-danger",
};

export function AutoSaveRing({
  status,
  progress,
  label,
  tooltip,
  onClick,
  className,
}: AutoSaveRingProps) {
  const resolvedProgress =
    progress !== undefined
      ? Math.min(1, Math.max(0, progress))
      : status === "saved"
        ? 1
        : status === "saving"
          ? 0.35
          : status === "dirty"
            ? 0.65
            : 1;

  const dashOffset = CIRCUMFERENCE * (1 - resolvedProgress);

  return (
    <button
      type="button"
      onClick={onClick}
      title={tooltip}
      aria-label={tooltip}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors select-none",
        onClick ? "cursor-pointer hover:bg-studio-subtle" : "cursor-default",
        STATUS_COLORS[status],
        className,
      )}
    >
      <span className="relative flex items-center justify-center size-[18px] shrink-0">
        <svg
          width={RING_SIZE}
          height={RING_SIZE}
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          aria-hidden="true"
          className={cn(
            "transition-colors duration-200",
            status === "saving" && "animate-spin",
          )}
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            opacity={0.2}
          />
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          />
        </svg>

        {status === "saved" && (
          <Check className="absolute size-2.5 stroke-[3]" aria-hidden="true" />
        )}
        {status === "dirty" && (
          <span
            aria-hidden="true"
            className="absolute size-1.5 rounded-full bg-studio-warm animate-pulse"
          />
        )}
        {status === "recovery" && (
          <AlertTriangle className="absolute size-2.5" aria-hidden="true" />
        )}
      </span>

      <span className="text-studio-secondary font-medium leading-none">{label}</span>
    </button>
  );
}
