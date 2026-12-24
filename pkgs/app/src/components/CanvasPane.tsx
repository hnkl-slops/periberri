import {
  LoaderCircle,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { cn } from "../utils/cn.ts";

export type DeviceRecoveryOverlayProps = {
  title?: string;
  description?: string;
  onRetry?: () => void;
  className?: string;
};

export function DeviceRecoveryOverlay({
  title = "WebGPU Device Lost",
  description = "Rebuilding pipelines and restoring viewport surface…",
  onRetry,
  className,
}: DeviceRecoveryOverlayProps) {
  return (
    <div
      role="status"
      aria-live="assertive"
      className={cn(
        "absolute inset-0 z-30 flex items-center justify-center bg-black/35 backdrop-blur-xs",
        className,
      )}
    >
      <div className="studio-popover flex max-w-xs flex-col items-center gap-2.5 rounded-xl border border-studio-border bg-studio-elevated px-6 py-5 text-center">
        <LoaderCircle className="size-6 animate-spin text-studio-accent" />
        <div className="text-xs font-semibold text-studio-fg">{title}</div>
        <div className="text-xs leading-relaxed text-studio-secondary">
          {description}
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md border border-studio-border bg-studio-subtle px-3 text-xs font-medium text-studio-fg hover:border-studio-border-strong transition-colors cursor-pointer"
          >
            <RotateCcw className="size-3.5" />
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export type FatalErrorInfo = {
  title: string;
  message?: string;
  code?: string;
  recoverable?: boolean;
};

export type FatalErrorOverlayProps = {
  error: FatalErrorInfo;
  onReload?: () => void;
  reloadLabel?: string;
  /** When true, covers the entire viewport (`fixed`), otherwise covers parent (`absolute`). */
  fullscreen?: boolean;
  className?: string;
};

export function FatalErrorOverlay({
  error,
  onReload,
  reloadLabel = "Reload Viewport",
  fullscreen = false,
  className,
}: FatalErrorOverlayProps) {
  return (
    <div
      role="alertdialog"
      aria-modal={fullscreen || undefined}
      className={cn(
        fullscreen ? "fixed inset-0 z-[100]" : "absolute inset-0 z-40",
        "flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs",
        className,
      )}
    >
      <div className="studio-popover flex max-w-sm flex-col items-center gap-2.5 rounded-xl border border-studio-danger/40 bg-studio-elevated px-6 py-5 text-center">
        <TriangleAlert className="size-7 text-studio-danger" />
        <div className="text-sm font-semibold text-studio-fg">
          {error.title}
        </div>
        {error.message && (
          <div className="text-xs leading-relaxed text-studio-secondary">
            {error.message}
          </div>
        )}
        {error.code && (
          <code className="rounded-md border border-studio-border bg-studio-subtle px-2 py-0.5 font-mono text-[11px] text-studio-danger">
            {error.code}
          </code>
        )}
        {error.recoverable !== false && onReload && (
          <button
            type="button"
            onClick={onReload}
            className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md bg-studio-primary px-3 text-xs font-medium text-studio-primary-fg hover:bg-studio-primary-hover transition-colors cursor-pointer"
          >
            <RotateCcw className="size-3.5" />
            {reloadLabel}
          </button>
        )}
      </div>
    </div>
  );
}

export type CanvasPaneProps = {
  canvasRef?: Ref<HTMLCanvasElement>;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
  onResize?: (width: number, height: number) => void;
  /** Explicit logical resolution; falls back to live measured canvas dimensions. */
  resolution?: { width: number; height: number } | string;
  fps?: number;
  tick?: number;
  tickHz?: number;
  statusLabel?: string;
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  onZoomChange?: (zoom: number) => void;
  onFitToView?: () => void;
  onResetView?: () => void;
  deviceRecovering?: boolean;
  recoveryMessage?: string;
  onRetryRecovery?: () => void;
  fatalError?: FatalErrorInfo | null;
  onReload?: () => void;
  toolbarSlot?: ReactNode;
  overlaySlot?: ReactNode;
  showStatusBar?: boolean;
  showGridBackdrop?: boolean;
  className?: string;
  children?: ReactNode;
};

export function CanvasPane({
  canvasRef,
  onCanvasReady,
  onResize,
  resolution,
  fps,
  tick,
  tickHz,
  statusLabel = "Viewport",
  zoom = 1,
  minZoom = 0.25,
  maxZoom = 4,
  onZoomChange,
  onFitToView,
  onResetView,
  deviceRecovering = false,
  recoveryMessage,
  onRetryRecovery,
  fatalError = null,
  onReload,
  toolbarSlot,
  overlaySlot,
  showStatusBar = true,
  showGridBackdrop = true,
  className,
  children,
}: CanvasPaneProps) {
  const internalCanvasRef = useRef<HTMLCanvasElement>(null);
  const [measured, setMeasured] = useState({ width: 0, height: 0 });
  const readyFiredRef = useRef(false);

  useImperativeHandle(
    canvasRef,
    () => internalCanvasRef.current as HTMLCanvasElement,
    [],
  );

  useEffect(() => {
    const canvas = internalCanvasRef.current;
    if (!canvas) return;
    if (!readyFiredRef.current) {
      readyFiredRef.current = true;
      onCanvasReady?.(canvas);
    }

    const updateSize = (w: number, h: number) => {
      const rw = Math.round(w);
      const rh = Math.round(h);
      setMeasured((prev) =>
        prev.width === rw && prev.height === rh
          ? prev
          : { width: rw, height: rh },
      );
      onResize?.(rw, rh);
    };

    const rect = canvas.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr) updateSize(cr.width, cr.height);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [onCanvasReady, onResize]);

  const resolutionLabel =
    typeof resolution === "string"
      ? resolution
      : resolution
        ? `${resolution.width}×${resolution.height}`
        : `${measured.width}×${measured.height}`;

  const fpsColor =
    fps === undefined
      ? "text-studio-muted"
      : fps >= 55
        ? "text-studio-success"
        : fps >= 30
          ? "text-studio-warm"
          : "text-studio-danger";

  const stepZoom = (delta: number) => {
    if (!onZoomChange) return;
    const next =
      Math.round(Math.min(maxZoom, Math.max(minZoom, zoom + delta)) * 100) /
      100;
    onZoomChange(next);
  };

  return (
    <div
      className={cn(
        "relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-studio-subtle",
        className,
      )}
    >
      {/* Viewport surface */}
      <div
        className="relative flex-1 min-h-0 w-full overflow-hidden bg-studio-subtle"
        style={
          showGridBackdrop
            ? {
                backgroundImage:
                  "radial-gradient(rgba(128,128,140,0.22) 1px, transparent 1px)",
                backgroundSize: "16px 16px",
              }
            : undefined
        }
      >
        <canvas
          ref={internalCanvasRef}
          className="block h-full w-full"
          style={{ touchAction: "none", overscrollBehavior: "none" }}
        />

        {toolbarSlot && (
          <div className="pointer-events-none absolute inset-x-2.5 top-2.5 z-20 flex items-center justify-between gap-2">
            <div className="pointer-events-auto flex items-center gap-1">
              {toolbarSlot}
            </div>
          </div>
        )}

        {overlaySlot}
        {children}

        {deviceRecovering && !fatalError && (
          <DeviceRecoveryOverlay
            description={recoveryMessage}
            onRetry={onRetryRecovery}
          />
        )}

        {fatalError && (
          <FatalErrorOverlay error={fatalError} onReload={onReload} />
        )}
      </div>

      {showStatusBar && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-studio-border bg-studio-sidebar px-3 text-xs text-studio-secondary select-none">
          <div className="flex items-center gap-2.5 min-w-0 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1.5 font-sans font-medium text-studio-fg">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  fatalError
                    ? "bg-studio-danger"
                    : deviceRecovering
                      ? "bg-studio-warm animate-pulse"
                      : "bg-studio-success",
                )}
              />
              {statusLabel}
            </span>

            <span className="text-studio-border-strong">|</span>
            <span>{resolutionLabel}</span>

            {fps !== undefined && (
              <>
                <span className="text-studio-border-strong">|</span>
                <span className={fpsColor}>{Math.round(fps)} FPS</span>
              </>
            )}

            {tick !== undefined && (
              <>
                <span className="text-studio-border-strong">|</span>
                <span className="text-studio-muted">
                  Tick {tick}
                  {tickHz !== undefined ? ` · ${tickHz}Hz` : ""}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onZoomChange && (
              <>
                <button
                  type="button"
                  aria-label="Zoom out"
                  title="Zoom out"
                  onClick={() => stepZoom(-0.25)}
                  className="flex size-5 items-center justify-center rounded-md text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
                >
                  <Minus className="size-3" />
                </button>
                <button
                  type="button"
                  title="Reset zoom to 100%"
                  onClick={() => {
                    onZoomChange(1);
                    onResetView?.();
                  }}
                  className="h-5 min-w-10 rounded-md px-1 font-mono tabular-nums text-[11px] text-studio-fg hover:bg-studio-subtle transition-colors cursor-pointer"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  title="Zoom in"
                  onClick={() => stepZoom(0.25)}
                  className="flex size-5 items-center justify-center rounded-md text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
                >
                  <Plus className="size-3" />
                </button>
              </>
            )}
            {onFitToView && (
              <button
                type="button"
                aria-label="Fit viewport"
                title="Fit to view"
                onClick={onFitToView}
                className="flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
              >
                <Maximize2 className="size-3" />
                <span>Fit</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
