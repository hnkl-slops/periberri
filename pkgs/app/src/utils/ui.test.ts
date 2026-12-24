import { describe, expect, it } from "vitest";
import { cn } from "./cn.ts";
import { searchOptions } from "./searchOptions.ts";
import {
  ADSR_PRESETS,
  CURVE_PRESETS,
  evaluateCubicBezier,
} from "../components/curveMath.ts";

describe("ui utilities", () => {
  it("cn merges conditional classes and resolves Tailwind conflicts", () => {
    expect(
      cn(
        "px-2 py-1 text-zinc-400",
        false && "hidden",
        { "text-cyan-300": true },
        ["px-4"],
      ),
    ).toBe("py-1 text-cyan-300 px-4");
  });

  it("evaluateCubicBezier matches linear, outQuad, and inOutSine endpoints and midpoints", () => {
    expect(evaluateCubicBezier(CURVE_PRESETS.linear, 0)).toBe(0);
    expect(evaluateCubicBezier(CURVE_PRESETS.linear, 1)).toBe(1);
    expect(evaluateCubicBezier(CURVE_PRESETS.linear, 0.5)).toBeCloseTo(0.5, 3);

    // outQuad rises faster than linear at midpoint
    const outQuadMid = evaluateCubicBezier(CURVE_PRESETS.outQuad, 0.5);
    expect(outQuadMid).toBeGreaterThan(0.7);
    expect(outQuadMid).toBeLessThan(0.8);

    // inOutSine is symmetric around 0.5
    expect(evaluateCubicBezier(CURVE_PRESETS.inOutSine, 0.5)).toBeCloseTo(
      0.5,
      2,
    );

    // outBack overshoots 1.0 before settling
    expect(evaluateCubicBezier(CURVE_PRESETS.outBack, 0.7)).toBeGreaterThan(
      1.0,
    );
  });

  it("ADSR_PRESETS define valid normalized sustain and non-negative timings", () => {
    for (const preset of Object.values(ADSR_PRESETS)) {
      expect(preset.attack).toBeGreaterThanOrEqual(0);
      expect(preset.decay).toBeGreaterThanOrEqual(0);
      expect(preset.sustain).toBeGreaterThanOrEqual(0);
      expect(preset.sustain).toBeLessThanOrEqual(1);
      expect(preset.release).toBeGreaterThanOrEqual(0);
    }
  });

  it("searches options in any case and puts the closest labels first", () => {
    const options = ["A1/Roof", "Webcam", "Camera", "CAM", "A1"].map((label) => ({ label }));
    const labels = (query: string) => searchOptions(options, query).map((option) => option.label);
    expect(labels("cam")).toEqual(["CAM", "Camera", "Webcam"]);
    expect(labels(" a1 ")).toEqual(["A1", "A1/Roof"]);
    expect(labels("")).toHaveLength(5);
    expect(labels("none")).toEqual([]);
  });
});
