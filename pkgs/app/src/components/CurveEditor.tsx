import { useRef, useState } from "react";
import { cn } from "../utils/cn.ts";
import { useEventCallback } from "../utils/hooks.ts";
import {
  ADSR_PRESETS,
  type AdsrEnvelope,
  type AdsrPresetName,
  CURVE_PRESETS,
  type CubicBezier,
  type CurvePresetName,
  evaluateCubicBezier,
} from "./curveMath.ts";

export {
  ADSR_PRESETS,
  type AdsrEnvelope,
  type AdsrPresetName,
  CURVE_PRESETS,
  type CubicBezier,
  type CurvePresetName,
  evaluateCubicBezier,
};

export type BezierCurveEditorProps = {
  mode?: "bezier";
  value: CubicBezier;
  onChange: (value: CubicBezier) => void;
  label?: string;
  showPresets?: boolean;
  presets?: readonly CurvePresetName[];
  showReadout?: boolean;
  width?: number;
  height?: number;
  className?: string;
};

export type AdsrCurveEditorProps = {
  mode: "adsr";
  value: AdsrEnvelope;
  onChange: (value: AdsrEnvelope) => void;
  /** Maximum time represented per stage (A/D/R) in seconds. Default: 1.0. */
  maxStageSec?: number;
  label?: string;
  showPresets?: boolean;
  showReadout?: boolean;
  width?: number;
  height?: number;
  className?: string;
};

export type CurveEditorProps = BezierCurveEditorProps | AdsrCurveEditorProps;

const DEFAULT_BEZIER_PRESETS: readonly CurvePresetName[] = [
  "linear",
  "outQuad",
  "inOutSine",
  "outCubic",
  "outBack",
];

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function bezierEquals(a: CubicBezier, b: CubicBezier): boolean {
  return (
    Math.abs(a[0] - b[0]) < 0.01 &&
    Math.abs(a[1] - b[1]) < 0.01 &&
    Math.abs(a[2] - b[2]) < 0.01 &&
    Math.abs(a[3] - b[3]) < 0.01
  );
}

/**
 * Interactive SVG cubic-bezier easing & ADSR envelope curve editor with
 * draggable control handles and built-in studio presets.
 */
export function CurveEditor(props: CurveEditorProps) {
  if (props.mode === "adsr") {
    return <AdsrCurvePlot {...props} />;
  }
  return <BezierCurvePlot {...props} />;
}

function BezierCurvePlot({
  value,
  onChange,
  label = "Easing Curve",
  showPresets = true,
  presets = DEFAULT_BEZIER_PRESETS,
  showReadout = true,
  width = 220,
  height = 148,
  className,
}: BezierCurveEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [activeHandle, setActiveHandle] = useState<1 | 2 | null>(null);
  const draggingRef = useRef<1 | 2 | null>(null);

  const padX = 14;
  const padY = 22;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const toSvgX = (x: number) => padX + x * plotW;
  const toSvgY = (y: number) => padY + (1 - y) * plotH;

  const fromClient = (clientX: number, clientY: number, rect: DOMRect) => {
    const svgX = ((clientX - rect.left) / rect.width) * width;
    const svgY = ((clientY - rect.top) / rect.height) * height;
    return {
      x: round2(clamp((svgX - padX) / plotW, 0, 1)),
      y: round2(clamp(1 - (svgY - padY) / plotH, -0.45, 1.6)),
    };
  };

  const [x1, y1, x2, y2] = value;

  const handlePointerDown = useEventCallback(
    (handle: 1 | 2, e: React.PointerEvent<SVGCircleElement>) => {
      e.preventDefault();
      e.stopPropagation();
      draggingRef.current = handle;
      setActiveHandle(handle);
      svgRef.current?.setPointerCapture(e.pointerId);
    },
  );

  const handleSvgPointerMove = useEventCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const handle = draggingRef.current;
      const svg = svgRef.current;
      if (!handle || !svg) return;
      const pos = fromClient(e.clientX, e.clientY, svg.getBoundingClientRect());
      if (handle === 1) {
        onChange([pos.x, pos.y, x2, y2]);
      } else {
        onChange([x1, y1, pos.x, pos.y]);
      }
    },
  );

  const handleSvgPointerUp = useEventCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!draggingRef.current) return;
      draggingRef.current = null;
      setActiveHandle(null);
      if (svgRef.current?.hasPointerCapture(e.pointerId)) {
        svgRef.current.releasePointerCapture(e.pointerId);
      }
    },
  );

  const pathD = `M ${toSvgX(0)},${toSvgY(0)} C ${toSvgX(x1)},${toSvgY(y1)} ${toSvgX(x2)},${toSvgY(y2)} ${toSvgX(1)},${toSvgY(1)}`;

  return (
    <div className={cn("flex flex-col gap-1.5 select-none", className)}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        onPointerMove={handleSvgPointerMove}
        onPointerUp={handleSvgPointerUp}
        onPointerCancel={handleSvgPointerUp}
        className="w-full h-auto touch-none rounded-md border border-studio-border bg-studio-subtle text-studio-fg"
      >
        <title>{label}</title>

        {/* Unit square grid */}
        {[0.25, 0.5, 0.75].map((step) => (
          <g
            key={step}
            stroke="var(--studio-border)"
            strokeOpacity={0.9}
            strokeWidth={1}
          >
            <line
              x1={toSvgX(step)}
              y1={toSvgY(0)}
              x2={toSvgX(step)}
              y2={toSvgY(1)}
            />
            <line
              x1={toSvgX(0)}
              y1={toSvgY(step)}
              x2={toSvgX(1)}
              y2={toSvgY(step)}
            />
          </g>
        ))}

        {/* Unit 0..1 bounding box */}
        <rect
          x={padX}
          y={padY}
          width={plotW}
          height={plotH}
          fill="none"
          stroke="var(--studio-border-strong)"
          strokeWidth={1}
        />

        {/* Linear reference diagonal */}
        <line
          x1={toSvgX(0)}
          y1={toSvgY(0)}
          x2={toSvgX(1)}
          y2={toSvgY(1)}
          stroke="var(--studio-fg-muted)"
          strokeOpacity={0.45}
          strokeDasharray="3 3"
          strokeWidth={1}
        />

        {/* Handle tangent arms */}
        <line
          x1={toSvgX(0)}
          y1={toSvgY(0)}
          x2={toSvgX(x1)}
          y2={toSvgY(y1)}
          stroke="var(--studio-accent)"
          strokeOpacity={0.65}
          strokeWidth={1.25}
        />
        <line
          x1={toSvgX(1)}
          y1={toSvgY(1)}
          x2={toSvgX(x2)}
          y2={toSvgY(y2)}
          stroke="var(--studio-warm)"
          strokeOpacity={0.65}
          strokeWidth={1.25}
        />

        {/* Cubic Bezier curve */}
        <path
          d={pathD}
          fill="none"
          stroke="var(--studio-fg)"
          strokeWidth={2}
          strokeLinecap="round"
        />

        {/* Fixed endpoints */}
        <circle
          cx={toSvgX(0)}
          cy={toSvgY(0)}
          r={3}
          fill="var(--studio-fg-secondary)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.25}
        />
        <circle
          cx={toSvgX(1)}
          cy={toSvgY(1)}
          r={3}
          fill="var(--studio-fg-secondary)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.25}
        />

        {/* Draggable control point P1 */}
        <circle
          cx={toSvgX(x1)}
          cy={toSvgY(y1)}
          r={activeHandle === 1 ? 6 : 5}
          fill="var(--studio-accent)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.5}
          className="cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => handlePointerDown(1, e)}
        />

        {/* Draggable control point P2 */}
        <circle
          cx={toSvgX(x2)}
          cy={toSvgY(y2)}
          r={activeHandle === 2 ? 6 : 5}
          fill="var(--studio-warm)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.5}
          className="cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => handlePointerDown(2, e)}
        />
      </svg>

      {showReadout && (
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-studio-muted">
          <span>
            P1({x1.toFixed(2)}, {y1.toFixed(2)})
          </span>
          <span>
            P2({x2.toFixed(2)}, {y2.toFixed(2)})
          </span>
        </div>
      )}

      {showPresets && presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {presets.map((presetName) => {
            const preset = CURVE_PRESETS[presetName];
            const isActive = bezierEquals(value, preset);
            return (
              <button
                key={presetName}
                type="button"
                onClick={() => onChange([...preset])}
                className={cn(
                  "h-6 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer",
                  isActive
                    ? "border-studio-accent/35 bg-studio-accent-soft text-studio-accent-ink"
                    : "border-studio-border bg-studio-elevated text-studio-secondary hover:border-studio-border-strong hover:text-studio-fg",
                )}
              >
                {presetName}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AdsrCurvePlot({
  value,
  onChange,
  maxStageSec = 1.0,
  label = "ADSR Envelope",
  showPresets = true,
  showReadout = true,
  width = 220,
  height = 128,
  className,
}: AdsrCurveEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef<"attack" | "decaySustain" | "release" | null>(null);
  const [activeNode, setActiveNode] = useState<
    "attack" | "decaySustain" | "release" | null
  >(null);

  const padX = 12;
  const padY = 14;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const sustainHoldW = plotW * 0.16;
  const stageMaxW = (plotW - sustainHoldW) / 3;

  const aX = padX + clamp(value.attack / maxStageSec, 0, 1) * stageMaxW;
  const aY = padY;
  const dX = aX + clamp(value.decay / maxStageSec, 0, 1) * stageMaxW;
  const sY = padY + (1 - clamp(value.sustain, 0, 1)) * plotH;
  const sEndX = dX + sustainHoldW;
  const rX = sEndX + clamp(value.release / maxStageSec, 0, 1) * stageMaxW;
  const baseY = padY + plotH;

  const handlePointerDown = useEventCallback(
    (
      node: "attack" | "decaySustain" | "release",
      e: React.PointerEvent<SVGCircleElement>,
    ) => {
      e.preventDefault();
      e.stopPropagation();
      draggingRef.current = node;
      setActiveNode(node);
      svgRef.current?.setPointerCapture(e.pointerId);
    },
  );

  const handlePointerMove = useEventCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const node = draggingRef.current;
      const svg = svgRef.current;
      if (!node || !svg) return;

      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * width;
      const svgY = ((e.clientY - rect.top) / rect.height) * height;

      if (node === "attack") {
        const nextAttack = round3(
          clamp((svgX - padX) / stageMaxW, 0, 1) * maxStageSec,
        );
        onChange({ ...value, attack: nextAttack });
      } else if (node === "decaySustain") {
        const nextDecay = round3(
          clamp((svgX - aX) / stageMaxW, 0, 1) * maxStageSec,
        );
        const nextSustain = round2(clamp(1 - (svgY - padY) / plotH, 0, 1));
        onChange({ ...value, decay: nextDecay, sustain: nextSustain });
      } else if (node === "release") {
        const nextRelease = round3(
          clamp((svgX - sEndX) / stageMaxW, 0, 1) * maxStageSec,
        );
        onChange({ ...value, release: nextRelease });
      }
    },
  );

  const handlePointerUp = useEventCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!draggingRef.current) return;
      draggingRef.current = null;
      setActiveNode(null);
      if (svgRef.current?.hasPointerCapture(e.pointerId)) {
        svgRef.current.releasePointerCapture(e.pointerId);
      }
    },
  );

  const linePoints = `${padX},${baseY} ${aX},${aY} ${dX},${sY} ${sEndX},${sY} ${rX},${baseY}`;
  const areaPoints = `${linePoints} ${padX},${baseY}`;

  return (
    <div className={cn("flex flex-col gap-1.5 select-none", className)}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full h-auto touch-none rounded-md border border-studio-border bg-studio-subtle text-studio-fg"
      >
        <title>{label}</title>
        <rect
          x={padX}
          y={padY}
          width={plotW}
          height={plotH}
          fill="none"
          stroke="var(--studio-border-strong)"
          strokeWidth={1}
        />
        <line
          x1={padX}
          y1={padY + plotH / 2}
          x2={padX + plotW}
          y2={padY + plotH / 2}
          stroke="var(--studio-border)"
          strokeDasharray="3 3"
        />

        <polygon points={areaPoints} fill="var(--studio-accent-soft)" />
        <polyline
          points={linePoints}
          fill="none"
          stroke="var(--studio-accent)"
          strokeWidth={2}
          strokeLinejoin="round"
        />

        {/* Attack handle */}
        <circle
          cx={aX}
          cy={aY}
          r={activeNode === "attack" ? 6 : 4.5}
          fill="var(--studio-accent)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.5}
          className="cursor-ew-resize"
          onPointerDown={(e) => handlePointerDown("attack", e)}
        />
        {/* Decay / Sustain handle */}
        <circle
          cx={dX}
          cy={sY}
          r={activeNode === "decaySustain" ? 6 : 4.5}
          fill="var(--studio-warm)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.5}
          className="cursor-move"
          onPointerDown={(e) => handlePointerDown("decaySustain", e)}
        />
        {/* Release handle */}
        <circle
          cx={rX}
          cy={baseY}
          r={activeNode === "release" ? 6 : 4.5}
          fill="var(--studio-success)"
          stroke="var(--studio-canvas)"
          strokeWidth={1.5}
          className="cursor-ew-resize"
          onPointerDown={(e) => handlePointerDown("release", e)}
        />
      </svg>

      {showReadout && (
        <div className="grid grid-cols-4 gap-1 text-[11px] font-mono tabular-nums text-studio-muted">
          <span>A {Math.round(value.attack * 1000)}ms</span>
          <span>D {Math.round(value.decay * 1000)}ms</span>
          <span>S {Math.round(value.sustain * 100)}%</span>
          <span>R {Math.round(value.release * 1000)}ms</span>
        </div>
      )}

      {showPresets && (
        <div className="flex flex-wrap items-center gap-1">
          {(Object.keys(ADSR_PRESETS) as AdsrPresetName[]).map((presetName) => (
            <button
              key={presetName}
              type="button"
              onClick={() => onChange({ ...ADSR_PRESETS[presetName] })}
              className="h-6 rounded-md border border-studio-border bg-studio-elevated px-2 text-[11px] font-medium text-studio-secondary hover:border-studio-border-strong hover:text-studio-fg transition-colors cursor-pointer"
            >
              {presetName}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
