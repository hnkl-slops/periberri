import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "../utils/cn.ts";
import { useEventCallback } from "../utils/hooks.ts";

export type SplitViewContainerProps = {
  direction?: "horizontal" | "vertical";
  first: ReactNode;
  second: ReactNode;
  /** Controlled split ratio (0..1) for the first pane. */
  ratio?: number;
  /** Uncontrolled initial split ratio (0..1). Default: 0.5. */
  defaultRatio?: number;
  minRatio?: number;
  maxRatio?: number;
  onRatioChange?: (ratio: number) => void;
  className?: string;
  firstClassName?: string;
  secondClassName?: string;
  splitterClassName?: string;
};

/**
 * Two-pane pointer-capture resizable split view container. Double-click the
 * splitter to reset back to `defaultRatio`.
 */
export function SplitViewContainer({
  direction = "horizontal",
  first,
  second,
  ratio: controlledRatio,
  defaultRatio = 0.5,
  minRatio = 0.12,
  maxRatio = 0.88,
  onRatioChange,
  className,
  firstClassName,
  secondClassName,
  splitterClassName,
}: SplitViewContainerProps) {
  const [uncontrolledRatio, setUncontrolledRatio] = useState(defaultRatio);
  const ratio =
    controlledRatio !== undefined ? controlledRatio : uncontrolledRatio;

  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);

  const isHorizontal = direction === "horizontal";

  const updateRatio = useEventCallback((next: number) => {
    const clamped = Math.max(minRatio, Math.min(maxRatio, next));
    if (controlledRatio === undefined) {
      setUncontrolledRatio(clamped);
    }
    onRatioChange?.(clamped);
  });

  const handlePointerDown = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      draggingRef.current = true;
      setDragging(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      document.body.style.cursor = isHorizontal ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    },
  );

  const handlePointerMove = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (isHorizontal && rect.width > 0) {
        updateRatio((e.clientX - rect.left) / rect.width);
      } else if (!isHorizontal && rect.height > 0) {
        updateRatio((e.clientY - rect.top) / rect.height);
      }
    },
  );

  const handlePointerUp = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      setDragging(false);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    },
  );

  const firstSize = `${ratio * 100}%`;
  const secondSize = `${(1 - ratio) * 100}%`;

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex h-full w-full min-h-0 min-w-0 overflow-hidden",
        isHorizontal ? "flex-row" : "flex-col",
        className,
      )}
    >
      <div
        style={{ [isHorizontal ? "width" : "height"]: firstSize }}
        className={cn("min-h-0 min-w-0 overflow-hidden", firstClassName)}
      >
        {first}
      </div>

      <div
        role="separator"
        aria-orientation={isHorizontal ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={Math.round(minRatio * 100)}
        aria-valuemax={Math.round(maxRatio * 100)}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => updateRatio(defaultRatio)}
        onKeyDown={(e) => {
          if (
            (isHorizontal && e.key === "ArrowLeft") ||
            (!isHorizontal && e.key === "ArrowUp")
          ) {
            e.preventDefault();
            updateRatio(ratio - 0.05);
          } else if (
            (isHorizontal && e.key === "ArrowRight") ||
            (!isHorizontal && e.key === "ArrowDown")
          ) {
            e.preventDefault();
            updateRatio(ratio + 0.05);
          }
        }}
        className={cn(
          "relative shrink-0 touch-none select-none transition-colors outline-none focus-visible:bg-studio-accent",
          isHorizontal
            ? "w-px cursor-col-resize after:absolute after:inset-y-0 after:-left-1 after:w-2.5"
            : "h-px cursor-row-resize after:absolute after:inset-x-0 after:-top-1 after:h-2.5",
          dragging
            ? "bg-studio-accent"
            : "bg-studio-border hover:bg-studio-accent",
          splitterClassName,
        )}
      />

      <div
        style={{ [isHorizontal ? "width" : "height"]: secondSize }}
        className={cn("min-h-0 min-w-0 overflow-hidden", secondClassName)}
      >
        {second}
      </div>
    </div>
  );
}

export type ResizableEdge = "top" | "right" | "bottom" | "left";

const isHorizontalEdge = (dir: ResizableEdge) =>
  dir === "left" || dir === "right";

/** The line between a pane and what it is docked to. */
const BORDER_CLASSES: Record<ResizableEdge, string> = {
  top: "border-t",
  right: "border-r",
  bottom: "border-b",
  left: "border-l",
};

const EDGE_CLASSES: Record<ResizableEdge, string> = {
  top: "left-0 right-0 top-0 h-1 cursor-row-resize",
  bottom: "left-0 right-0 bottom-0 h-1 cursor-row-resize",
  left: "top-0 bottom-0 left-0 w-1 cursor-col-resize",
  right: "top-0 bottom-0 right-0 w-1 cursor-col-resize",
};

const HANDLE_CLASSES: Record<ResizableEdge, string> = {
  top: "left-1/2 -translate-x-1/2 top-0.5 w-8 h-1 rounded-full cursor-row-resize",
  bottom:
    "left-1/2 -translate-x-1/2 bottom-0.5 w-8 h-1 rounded-full cursor-row-resize",
  left: "top-1/2 -translate-y-1/2 left-0.5 h-8 w-1 rounded-full cursor-col-resize",
  right:
    "top-1/2 -translate-y-1/2 right-0.5 h-8 w-1 rounded-full cursor-col-resize",
};

export type ResizablePaneProps = {
  /** Which edge of this pane carries the drag handle. */
  dir: ResizableEdge;
  /** Controlled pixel size. */
  size?: number | null;
  /** Initial pixel size (`null` lets content determine size until dragged). */
  defaultSize: number | null;
  minSize?: number;
  maxSize?: number;
  limit?: "size" | "max";
  showHandle?: boolean;
  collapsed?: boolean;
  onSizeChange?: (size: number) => void;
  className?: string;
  children: ReactNode;
};

/**
 * Pixel-sized pointer-capture resizable dock pane, ideal for the 4-pane
 * PeriBerri Studio layout (Left Outliner, Right Inspector, Bottom Assets/Console).
 */
export function ResizablePane({
  dir,
  size: controlledSize,
  defaultSize,
  minSize = 140,
  maxSize = 640,
  limit = "size",
  showHandle = false,
  collapsed = false,
  onSizeChange,
  className,
  children,
}: ResizablePaneProps) {
  const [uncontrolledSize, setUncontrolledSize] = useState<number | null>(
    defaultSize,
  );
  const size = controlledSize !== undefined ? controlledSize : uncontrolledSize;

  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startPos: number;
    startSize: number;
    sign: number;
  } | null>(null);

  useEffect(() => {
    if (dragRef.current || controlledSize !== undefined) return;
    setUncontrolledSize(defaultSize);
  }, [defaultSize, controlledSize]);

  const horizontal = isHorizontalEdge(dir);

  const handlePointerDown = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const rect = containerRef.current?.getBoundingClientRect();
      dragRef.current = {
        startPos: horizontal ? e.clientX : e.clientY,
        startSize: (horizontal ? rect?.width : rect?.height) ?? minSize,
        sign: dir === "top" || dir === "left" ? -1 : 1,
      };
      setDragging(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      document.body.style.cursor = horizontal ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    },
  );

  const handlePointerMove = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const currentPos = horizontal ? e.clientX : e.clientY;
      const delta = (currentPos - drag.startPos) * drag.sign;
      const next = Math.round(
        Math.max(minSize, Math.min(maxSize, drag.startSize + delta)),
      );
      if (controlledSize === undefined) {
        setUncontrolledSize(next);
      }
      onSizeChange?.(next);
    },
  );

  const handlePointerUp = useEventCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDragging(false);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    },
  );

  if (collapsed) return null;

  const sizeProperty = horizontal
    ? limit === "max"
      ? "maxWidth"
      : "width"
    : limit === "max"
      ? "maxHeight"
      : "height";

  const sizeStyle = size == null ? undefined : { [sizeProperty]: size };

  return (
    <div
      ref={containerRef}
      style={sizeStyle}
      className={cn("relative shrink-0 min-h-0 min-w-0 border-studio-border", BORDER_CLASSES[dir], className)}
    >
      {children}

      <div
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={cn(
          "absolute z-20 touch-none transition-colors",
          EDGE_CLASSES[dir],
          dragging ? "bg-studio-accent" : "hover:bg-studio-accent/60",
        )}
      />

      {showHandle && (
        <div
          aria-hidden="true"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={cn(
            "absolute z-20 touch-none transition-colors",
            HANDLE_CLASSES[dir],
            dragging
              ? "bg-studio-accent"
              : "bg-studio-border-strong hover:bg-studio-accent",
          )}
        />
      )}
    </div>
  );
}
