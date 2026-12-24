/**
 * Lowering: pure functions that turn `GuiDrawCommand`s into ordered instance runs for the shape,
 * fill-triangle and game shader pipelines. Textures are named by ids that the `LoweringResources`
 * hand out.
 */

import { InstanceScratch, isGpuImage, type GpuImage } from '@periberri/render';
import {
  parseColor,
  type ColorTuple,
  type FontStyle,
  type FontWeight,
  type GuiDrawCommand,
  type GuiFilter,
  type GuiResolvedGradient,
  type GuiShader,
  type GuiVectorShape,
  type TextAlign,
  type VectorLineCap,
} from '../types.ts';
import { IDENTITY, apply, multiply, scaleOf, type Affine } from './affine.ts';
import { GpuPainter } from './gpuPainter.ts';
import { SHAPE_KIND } from './shaders.ts';
import { triangulatePolygon, type FillPoint } from './tessellation.ts';
import { textRasterScale, type GuiTextBitmap } from './textRasterizer.ts';

/**
 * Shape instance: basis(4) translate(2) center(2) half(2) pad(1) radius(1) stroke(1) blur(1) kind(1)
 * unused(1) params(4) uvRect(4) color(4) clip(4) clipRadius(1).
 */
export const SHAPE_INSTANCE_FLOATS = 33;
/** Triangle instance: p0(2) p1(2) p2(2) color(4) boundaryMask(1) clip(4) clipRadius(1). */
export const TRIANGLE_INSTANCE_FLOATS = 16;
/**
 * Painter triangle instance: p0(2) p1(2) p2(2) boundaryMask(1) kind(1) color(4) map(6) gradient(6)
 * clip(4) clipRadius(1).
 */
export const PAINT_INSTANCE_FLOATS = 29;

/** Layers are a multiple of this many pixels wide and high, so that one that moves or grows can keep its texture. */
const LAYER_SIZE_STEP = 64;

/** Texture id of the 1x1 white texture bound for untextured shapes. */
export const WHITE_TEXTURE = 0;

export interface GuiFont {
  readonly family: string;
  readonly size: number;
  readonly weight: FontWeight;
  readonly style: FontStyle;
  readonly letterSpacing: number;
  readonly tabularNums: boolean;
}

/** One rasterized line of text. Lengths are in layout units, measured from the pen and the middle line. */
export interface LoweredTextLine {
  /** `rgba` lines hold their own colours and are drawn untinted. */
  readonly format: GuiTextBitmap['format'];
  readonly texture: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly advance: number;
}

export interface LoweredImage {
  readonly texture: number;
  readonly width: number;
  readonly height: number;
}

/** Where lowering gets everything that lives in a texture. A `null` leaves the item undrawn. */
export interface LoweringResources {
  /** Size of the viewport in layout units. The content of a filter is not drawn outside it. */
  readonly viewport: { readonly width: number; readonly height: number };
  measureText(text: string, font: GuiFont): number;
  /** The visual lines of `text`, wrapped at `maxWidth` unless it is `null`. */
  wrapText(text: string, font: GuiFont, maxWidth: number | null): readonly string[];
  /**
   * `strokeWidth` 0 asks for filled glyphs. `blur` softens the coverage like a canvas shadow.
   * `fill` is the colour of the text's own fill, and such a line may come back as `rgba`. `null`
   * asks for the shape of the glyphs only, for outlines and shadows.
   */
  textLine(
    text: string,
    font: GuiFont,
    scale: number,
    strokeWidth: number,
    blur: number,
    fill: ColorTuple | null,
  ): LoweredTextLine | null;
  image(name: string): LoweredImage | null;
  /** Keeps `texture` alive this frame, for instances that use it without asking for it again. */
  retainTexture(texture: number): void;
  gradientRamp(gradient: GuiResolvedGradient): number;
  /** The id under which a texture of the caller's is bound for `GuiPainter.drawImage`. */
  imageTexture(image: GpuImage): number;
  /**
   * The picture under the GUI, filling the viewport, for `backdropFilter` and `guiBackdrop`. `blur` is the standard
   * deviation of the Gaussian blur it has been through, in layout units.
   */
  backdrop(blur: number): number | null;
}

/** What a filter reads: runs to draw into a texture that shows a part of the viewport. */
export interface LoweredLayer {
  /** The part in target pixels, which is also the size of the texture. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly runs: readonly LoweredRun[];
}

export type LoweredRun =
  | {
      readonly kind: 'shape' | 'triangle' | 'paint';
      readonly texture: number;
      readonly firstInstance: number;
      instanceCount: number;
    }
  | {
      /** Shape instances drawn by the pipeline of `shader`. */
      readonly kind: 'shader';
      readonly shader: GuiShader;
      /** The texture `guiBackdrop` reads. */
      readonly backdrop: number | null;
      /** What `guiContent` reads. */
      readonly content: LoweredLayer | null;
      /** Index of the shader in `LoweringScratch.shaders`. */
      readonly shaderIndex: number;
      readonly firstInstance: number;
      instanceCount: number;
    };

/** What a surface with a `paintKey` painted, with what it was painted under. */
interface SurfacePainting {
  readonly key: unknown;
  readonly base: Affine;
  readonly clip: Clip;
  readonly opacity: number;
  readonly pixelRatio: number;
  /** Painter instances per texture, in paint order. */
  readonly runs: readonly { readonly texture: number; readonly instances: Float32Array }[];
  lastFrame: number;
}

/** A shader with the textures it reads. */
interface ShaderSource {
  readonly shader: GuiShader;
  readonly backdrop: number | null;
  readonly content: LoweredLayer | null;
}

/** Instance data of one frame. Reused across frames, so steady-state frames allocate nothing. */
export class LoweringScratch {
  readonly shapes = new InstanceScratch(SHAPE_INSTANCE_FLOATS);
  readonly triangles = new InstanceScratch(TRIANGLE_INSTANCE_FLOATS);
  readonly paints = new InstanceScratch(PAINT_INSTANCE_FLOATS);
  /** The runs being written: those of the frame, or of the layer that is open. */
  runs: LoweredRun[] = [];
  /** The shader of every shader run of the frame, those in layers included. */
  readonly shaders: GuiShader[] = [];
  /** Paintings of keyed surfaces by node id, kept for the frames that follow. */
  readonly surfacePaintings = new Map<string, SurfacePainting>();
  /** Counts the frames lowered into this scratch. */
  frame = 0;

  reset(): void {
    this.shapes.reset();
    this.triangles.reset();
    this.paints.reset();
    this.runs.length = 0;
    this.shaders.length = 0;
    this.frame += 1;
  }

  /** Forgets every kept painting that draws with `texture`, for when the texture id is freed. */
  forgetTexture(texture: number): void {
    for (const [id, painting] of this.surfacePaintings) {
      if (painting.runs.some((run) => run.texture === texture)) this.surfacePaintings.delete(id);
    }
  }

  allocShape(texture: number): number {
    return this.alloc('shape', this.shapes, texture);
  }

  allocTriangle(): number {
    return this.alloc('triangle', this.triangles, WHITE_TEXTURE);
  }

  /** A run of its own, since each box binds its own params. */
  allocShader({ shader, backdrop, content }: ShaderSource): number {
    this.runs.push({
      kind: 'shader',
      shader,
      backdrop,
      content,
      shaderIndex: this.shaders.length,
      firstInstance: this.shapes.instanceCount,
      instanceCount: 1,
    });
    this.shaders.push(shader);
    return this.shapes.alloc();
  }

  /** The runs that `draw` writes, kept apart from those written before and after it. */
  collectLayerRuns(draw: () => void): readonly LoweredRun[] {
    const outer = this.runs;
    const runs: LoweredRun[] = [];
    this.runs = runs;
    draw();
    this.runs = outer;
    return runs;
  }

  allocPaint(texture: number): number {
    return this.alloc('paint', this.paints, texture);
  }

  private alloc(kind: 'shape' | 'triangle' | 'paint', scratch: InstanceScratch, texture: number): number {
    const firstInstance = scratch.instanceCount;
    const offset = scratch.alloc();
    const last = this.runs.at(-1);
    if (last?.kind === kind && last.texture === texture) {
      last.instanceCount += 1;
    } else {
      this.runs.push({ kind, texture, firstInstance, instanceCount: 1 });
    }
    return offset;
  }
}

/** Clip region in viewport space: centre, half size and corner radius. */
export interface Clip {
  readonly cx: number;
  readonly cy: number;
  readonly hx: number;
  readonly hy: number;
  readonly radius: number;
}

export const NO_CLIP: Clip = { cx: 0, cy: 0, hx: 1e9, hy: 1e9, radius: 0 };

interface ShapeInit {
  readonly kind: number;
  readonly cx: number;
  readonly cy: number;
  readonly hx: number;
  readonly hy: number;
  readonly color: ColorTuple;
  readonly opacity: number;
  readonly texture?: number;
  readonly radius?: number;
  readonly stroke?: number;
  readonly blur?: number;
  readonly pad?: number;
  readonly params?: readonly [number, number, number, number];
  readonly uv?: readonly [number, number, number, number];
  /** Draws the instance with this shader in place of the shape pipeline. */
  readonly shader?: ShaderSource;
  /** Applied after the current transform, for shapes with their own orientation. */
  readonly local?: Affine;
}

/** A text of one line. `y` is its middle line, and `align` places it in the box of its command. */
interface PlacedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly align: TextAlign;
  /** For a text that is turned. `x` and `y` are inside it. */
  readonly local?: Affine;
}

class Lowering {
  private transform: Affine = IDENTITY;
  private clip: Clip = NO_CLIP;
  private readonly stack: { readonly transform: Affine; readonly clip: Clip }[] = [];

  constructor(
    private readonly scratch: LoweringScratch,
    private readonly resources: LoweringResources,
    private readonly pixelRatio: number,
  ) {}

  run(commands: readonly GuiDrawCommand[]): void {
    for (const cmd of commands) {
      switch (cmd.kind) {
        case 'transformPush': {
          this.stack.push({ transform: this.transform, clip: this.clip });
          const ox = cmd.x + cmd.width * cmd.transformOrigin[0];
          const oy = cmd.y + cmd.height * cmd.transformOrigin[1];
          const cos = Math.cos(cmd.rotation);
          const sin = Math.sin(cmd.rotation);
          const a = cos * cmd.scaleX;
          const b = sin * cmd.scaleX;
          const c = -sin * cmd.scaleY;
          const d = cos * cmd.scaleY;
          this.transform = multiply(this.transform, [
            a,
            b,
            c,
            d,
            ox + cmd.translateX - a * ox - c * oy,
            oy + cmd.translateY - b * ox - d * oy,
          ]);
          break;
        }
        case 'clipPush': {
          this.stack.push({ transform: this.transform, clip: this.clip });
          this.clip = this.intersectClip(cmd.x, cmd.y, cmd.width, cmd.height, cmd.borderRadius ?? 0);
          break;
        }
        case 'transformPop':
        case 'clipPop': {
          const saved = this.stack.pop();
          if (saved) {
            this.transform = saved.transform;
            this.clip = saved.clip;
          }
          break;
        }
        case 'rect':
          this.rect(cmd);
          break;
        case 'text':
          this.text(cmd);
          break;
        case 'vector':
          this.vector(cmd);
          break;
        case 'sprite':
          this.sprite(cmd);
          break;
        case 'nineSlice':
          this.nineSlice(cmd);
          break;
        case 'shader':
          this.shaderBox(cmd, cmd.shader, cmd.borderRadius, 0, null);
          break;
        case 'filter':
          this.filter(cmd, cmd.filter);
          break;
        case 'surface':
          this.surface(cmd);
          break;
      }
    }
  }

  /** The viewport-space bounding box of the new region, cut by the region already in force. */
  private intersectClip(x: number, y: number, width: number, height: number, radius: number): Clip {
    const corners = [
      apply(this.transform, x, y),
      apply(this.transform, x + width, y),
      apply(this.transform, x, y + height),
      apply(this.transform, x + width, y + height),
    ];
    const outer = this.clip;
    const minX = Math.max(Math.min(...corners.map((p) => p[0])), outer.cx - outer.hx);
    const maxX = Math.min(Math.max(...corners.map((p) => p[0])), outer.cx + outer.hx);
    const minY = Math.max(Math.min(...corners.map((p) => p[1])), outer.cy - outer.hy);
    const maxY = Math.min(Math.max(...corners.map((p) => p[1])), outer.cy + outer.hy);
    return {
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      hx: Math.max(0, (maxX - minX) * 0.5),
      hy: Math.max(0, (maxY - minY) * 0.5),
      radius: radius * scaleOf(this.transform),
    };
  }

  private shape(init: ShapeInit): void {
    const alpha = init.color[3] * Math.min(1, Math.max(0, init.opacity));
    if (alpha <= 0 || init.hx <= 0 || init.hy <= 0) return;
    const o = init.shader
      ? this.scratch.allocShader(init.shader)
      : this.scratch.allocShape(init.texture ?? WHITE_TEXTURE);
    const f = this.scratch.shapes.data;
    const m = init.local ? multiply(this.transform, init.local) : this.transform;
    f.set(m, o);
    f[o + 6] = init.cx;
    f[o + 7] = init.cy;
    f[o + 8] = init.hx;
    f[o + 9] = init.hy;
    f[o + 10] = init.pad ?? 0;
    f[o + 11] = init.radius ?? 0;
    f[o + 12] = init.stroke ?? 0;
    f[o + 13] = init.blur ?? 0;
    f[o + 14] = init.kind;
    if (init.params) f.set(init.params, o + 16);
    f.set(init.uv ?? [0, 0, 1, 1], o + 20);
    f[o + 24] = init.color[0];
    f[o + 25] = init.color[1];
    f[o + 26] = init.color[2];
    f[o + 27] = alpha;
    this.writeClip(f, o + 28);
  }

  private writeClip(f: Float32Array, offset: number): void {
    f[offset] = this.clip.cx;
    f[offset + 1] = this.clip.cy;
    f[offset + 2] = this.clip.hx;
    f[offset + 3] = this.clip.hy;
    f[offset + 4] = this.clip.radius;
  }

  private rect(cmd: Extract<GuiDrawCommand, { readonly kind: 'rect' }>): void {
    if (cmd.width <= 0 || cmd.height <= 0 || cmd.opacity <= 0) return;
    const box = {
      cx: cmd.x + cmd.width * 0.5,
      cy: cmd.y + cmd.height * 0.5,
      hx: cmd.width * 0.5,
      hy: cmd.height * 0.5,
      radius: cmd.borderRadius,
      opacity: cmd.opacity,
      pad: 1,
    };
    const gradient = cmd.backgroundGradient?.stops.length ? cmd.backgroundGradient : null;

    const backdrop = cmd.backdropFilter ? this.resources.backdrop(cmd.backdropFilter.blur ?? 0) : null;
    if (cmd.backdropFilter && backdrop !== null) {
      this.shape({
        ...box,
        kind: SHAPE_KIND.backdrop,
        texture: backdrop,
        color: [1, 1, 1, 1],
        params: [cmd.backdropFilter.saturate ?? 1, cmd.backdropFilter.contrast ?? 1, 0, 0],
      });
    }

    if (cmd.boxShadow && (cmd.color[3] > 0 || gradient)) {
      this.shape({
        ...box,
        kind: SHAPE_KIND.solid,
        cx: box.cx + cmd.boxShadow.offsetX,
        cy: box.cy + cmd.boxShadow.offsetY,
        color: cmd.boxShadow.color,
        blur: cmd.boxShadow.blur,
        pad: cmd.boxShadow.blur + 1,
      });
    }

    this.shape({ ...box, kind: SHAPE_KIND.solid, color: cmd.color });

    if (gradient) {
      const radial = gradient.kind === 'radial';
      let params: readonly [number, number, number, number];
      if (!radial) {
        const rad = (gradient.angleDeg * Math.PI) / 180;
        const dx = Math.sin(rad);
        const dy = -Math.cos(rad);
        const length = Math.abs(cmd.width * dx) + Math.abs(cmd.height * dy);
        params = [dx, dy, length > 0 ? 1 / length : 0, 0];
      } else if (gradient.shape === 'ellipse') {
        params = [1 / (cmd.width * Math.SQRT1_2), 1 / (cmd.height * Math.SQRT1_2), 0, 1];
      } else {
        const reach = 1 / Math.max(1, Math.max(cmd.width, cmd.height) * 0.5);
        params = [reach, reach, 0, 1];
      }
      this.shape({
        ...box,
        kind: SHAPE_KIND.gradient,
        texture: this.resources.gradientRamp(gradient),
        color: [1, 1, 1, 1],
        params,
      });
    }

    if (cmd.borderColor && (cmd.borderWidth ?? 0) > 0) {
      this.shape({ ...box, kind: SHAPE_KIND.solid, color: cmd.borderColor, stroke: cmd.borderWidth });
    }
  }

  /** `reach` is how far past the box the shader paints. */
  private shaderBox(
    box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly opacity: number },
    shader: GuiShader,
    radius: number,
    reach: number,
    content: LoweredLayer | null,
  ): void {
    const backdrop = this.resources.backdrop(shader.backdropBlur ?? 0);
    const { pixelRatio } = this;
    this.shape({
      kind: SHAPE_KIND.shader,
      shader: { shader, backdrop, content },
      cx: box.x + box.width * 0.5,
      cy: box.y + box.height * 0.5,
      hx: box.width * 0.5,
      hy: box.height * 0.5,
      radius,
      pad: reach + 1,
      color: content ? [content.x / pixelRatio, content.y / pixelRatio, pixelRatio, 1] : [0, 0, 0, 1],
      opacity: box.opacity,
      params: [pixelRatio * scaleOf(this.transform), backdrop === null ? 0 : 1, content ? 1 : 0, reach],
    });
  }

  private filter(cmd: Extract<GuiDrawCommand, { readonly kind: 'filter' }>, filter: GuiFilter): void {
    if (cmd.width <= 0 || cmd.height <= 0 || cmd.opacity <= 0) return;
    // One unit more than the bleed keeps the pixels that smooth the edge of the box.
    const reach = Math.max(0, filter.bleed ?? 0) + 1;
    const clip = this.clip;
    const reached = this.intersectClip(cmd.x - reach, cmd.y - reach, cmd.width + reach * 2, cmd.height + reach * 2, 0);
    if (reached.hx <= 0 || reached.hy <= 0) return;

    // The clip cuts the result. The shader may read what lies outside of it.
    this.clip = NO_CLIP;
    const drawn = this.intersectClip(cmd.x - reach, cmd.y - reach, cmd.width + reach * 2, cmd.height + reach * 2, 0);
    const { viewport } = this.resources;
    const x = Math.max(0, Math.floor((drawn.cx - drawn.hx) * this.pixelRatio));
    const y = Math.max(0, Math.floor((drawn.cy - drawn.hy) * this.pixelRatio));
    const right = Math.ceil(Math.min(viewport.width, drawn.cx + drawn.hx) * this.pixelRatio);
    const bottom = Math.ceil(Math.min(viewport.height, drawn.cy + drawn.hy) * this.pixelRatio);
    const visible = right > x && bottom > y;
    const runs = visible ? this.scratch.collectLayerRuns(() => this.run(cmd.content)) : [];
    this.clip = clip;
    if (!visible) return;
    this.shaderBox(cmd, filter, 0, reach, {
      x,
      y,
      width: Math.ceil((right - x) / LAYER_SIZE_STEP) * LAYER_SIZE_STEP,
      height: Math.ceil((bottom - y) / LAYER_SIZE_STEP) * LAYER_SIZE_STEP,
      runs,
    });
  }

  private text(cmd: Extract<GuiDrawCommand, { readonly kind: 'text' }>): void {
    if (cmd.text.length === 0 || cmd.opacity <= 0) return;
    const font: GuiFont = {
      family: cmd.fontFamily ?? 'sans-serif',
      size: cmd.fontSize,
      weight: cmd.fontWeight ?? 'normal',
      style: cmd.fontStyle ?? 'normal',
      letterSpacing: cmd.letterSpacing ?? 0,
      tabularNums: cmd.tabularNums ?? false,
    };
    const scale = textRasterScale(this.pixelRatio * scaleOf(this.transform));
    const strokeWidth = cmd.textStroke && cmd.textStroke.width > 0 ? cmd.textStroke.width : 0;

    /** Shadows go under all the outlines of `texts`, and outlines under all the fills. */
    const drawTexts = (texts: readonly PlacedText[]): void => {
      /** `fills` is false for outlines and shadows, which take the glyph shapes in one colour. */
      const draw = (width: number, blur: number, color: ColorTuple, dx: number, dy: number, fills: boolean): void => {
        for (const { text, x, y, align, local } of texts) {
          const glyphs = this.resources.textLine(text, font, scale, width, blur, fills ? color : null);
          if (!glyphs) continue;
          const pen =
            align === 'center'
              ? x + (cmd.width - glyphs.advance) * 0.5
              : align === 'right'
                ? x + cmd.width - glyphs.advance
                : x;
          this.shape({
            kind: glyphs.format === 'rgba' ? SHAPE_KIND.image : SHAPE_KIND.glyph,
            texture: glyphs.texture,
            cx: pen + glyphs.left + glyphs.width * 0.5 + dx,
            cy: y + glyphs.top + glyphs.height * 0.5 + dy,
            hx: glyphs.width * 0.5,
            hy: glyphs.height * 0.5,
            // The colour is in the texels already, and only its alpha is left to apply.
            color: glyphs.format === 'rgba' ? [1, 1, 1, color[3]] : color,
            opacity: cmd.opacity,
            ...(local ? { local } : {}),
          });
        }
      };
      if (cmd.textShadow) {
        // A canvas shadow follows the stroke when there is one, and the fill otherwise.
        draw(strokeWidth, cmd.textShadow.blur, cmd.textShadow.color, cmd.textShadow.offsetX, cmd.textShadow.offsetY, false);
      }
      if (cmd.textStroke && strokeWidth > 0) draw(strokeWidth, 0, cmd.textStroke.color, 0, 0, false);
      draw(0, 0, cmd.color, 0, 0, true);
    };

    if (cmd.pieces) {
      drawTexts(
        cmd.pieces.map(({ text, x, y, centerX, offsetX, offsetY, angle }) => {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          return {
            text,
            x: x - centerX,
            y: 0,
            align: 'left',
            local: [cos, sin, -sin, cos, cmd.x + centerX + offsetX, cmd.y + y + offsetY],
          };
        }),
      );
      return;
    }
    const lines = this.resources.wrapText(cmd.text, font, !cmd.nowrap && cmd.width > 0 ? cmd.width : null);
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i]!;
      if (text.length === 0) continue;
      drawTexts([{ text, x: cmd.x, y: cmd.y + i * cmd.lineHeight + cmd.lineHeight * 0.5, align: cmd.align }]);
    }
  }

  private surface(cmd: Extract<GuiDrawCommand, { readonly kind: 'surface' }>): void {
    if (cmd.width <= 0 || cmd.height <= 0 || cmd.opacity <= 0) return;
    const base = multiply(this.transform, [1, 0, 0, 1, cmd.x, cmd.y]);
    const clip = this.intersectClip(cmd.x, cmd.y, cmd.width, cmd.height, cmd.borderRadius);
    const keyed = cmd.paintKey !== undefined && cmd.nodeId !== undefined;
    const scratch = this.scratch;
    if (keyed) {
      const kept = scratch.surfacePaintings.get(cmd.nodeId!);
      if (
        kept &&
        Object.is(kept.key, cmd.paintKey) &&
        kept.opacity === cmd.opacity &&
        kept.pixelRatio === this.pixelRatio &&
        kept.base.every((value, i) => value === base[i]) &&
        (Object.keys(clip) as (keyof Clip)[]).every((name) => kept.clip[name] === clip[name])
      ) {
        kept.lastFrame = scratch.frame;
        for (const run of kept.runs) this.replayPaints(run.texture, run.instances);
        return;
      }
    }

    const firstInstance = scratch.paints.instanceCount;
    const firstRun = scratch.runs.length;
    const painter = new GpuPainter(scratch, this.resources, this.pixelRatio, base, clip, cmd.opacity);
    if (isGpuImage(cmd.imageSource)) painter.drawImage(cmd.imageSource, 0, 0, cmd.width, cmd.height);
    cmd.onPaint?.(painter, cmd.width, cmd.height, this.pixelRatio);
    if (!keyed) return;

    // The first run may have joined one from before the surface, so it is cut at the surface's first instance.
    const runs = scratch.runs.slice(Math.max(0, firstRun - 1)).flatMap((run) => {
      if (run.kind !== 'paint') return [];
      const start = Math.max(run.firstInstance, firstInstance);
      const end = run.firstInstance + run.instanceCount;
      if (end <= start) return [];
      const instances = scratch.paints.data.slice(start * PAINT_INSTANCE_FLOATS, end * PAINT_INSTANCE_FLOATS);
      return [{ texture: run.texture, instances }];
    });
    scratch.surfacePaintings.set(cmd.nodeId!, {
      key: cmd.paintKey,
      base,
      clip,
      opacity: cmd.opacity,
      pixelRatio: this.pixelRatio,
      runs,
      lastFrame: scratch.frame,
    });
  }

  /** Writes kept painter instances again, and keeps their texture from being freed as unused. */
  private replayPaints(texture: number, instances: Float32Array): void {
    this.resources.retainTexture(texture);
    for (let from = 0; from < instances.length; from += PAINT_INSTANCE_FLOATS) {
      const offset = this.scratch.allocPaint(texture);
      this.scratch.paints.data.set(instances.subarray(from, from + PAINT_INSTANCE_FLOATS), offset);
    }
  }

  private sprite(cmd: Extract<GuiDrawCommand, { readonly kind: 'sprite' }>): void {
    const image = this.resources.image(cmd.texture);
    if (!image) return;
    this.shape({
      kind: SHAPE_KIND.image,
      texture: image.texture,
      cx: cmd.x + cmd.width * 0.5,
      cy: cmd.y + cmd.height * 0.5,
      hx: cmd.width * 0.5,
      hy: cmd.height * 0.5,
      color: cmd.tint,
      opacity: cmd.opacity,
    });
  }

  private nineSlice(cmd: Extract<GuiDrawCommand, { readonly kind: 'nineSlice' }>): void {
    const image = this.resources.image(cmd.texture);
    if (!image || cmd.width <= 0 || cmd.height <= 0 || image.width <= 0 || image.height <= 0) return;
    const { width: sw, height: sh } = image;
    const [topRaw, rightRaw, bottomRaw, leftRaw] = cmd.slices;
    const sTop = Math.max(0, Math.min(sh * 0.5, topRaw));
    const sBottom = Math.max(0, Math.min(sh - sTop, bottomRaw));
    const sLeft = Math.max(0, Math.min(sw * 0.5, leftRaw));
    const sRight = Math.max(0, Math.min(sw - sLeft, rightRaw));
    const dTop = Math.min(cmd.height * 0.5, sTop);
    const dBottom = Math.min(cmd.height - dTop, sBottom);
    const dLeft = Math.min(cmd.width * 0.5, sLeft);
    const dRight = Math.min(cmd.width - dLeft, sRight);

    const srcX = [0, sLeft, sw - sRight, sw];
    const srcY = [0, sTop, sh - sBottom, sh];
    const dstX = [cmd.x, cmd.x + dLeft, cmd.x + cmd.width - dRight, cmd.x + cmd.width];
    const dstY = [cmd.y, cmd.y + dTop, cmd.y + cmd.height - dBottom, cmd.y + cmd.height];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        if (srcX[col + 1]! <= srcX[col]! || srcY[row + 1]! <= srcY[row]!) continue;
        this.shape({
          kind: SHAPE_KIND.image,
          texture: image.texture,
          cx: (dstX[col]! + dstX[col + 1]!) * 0.5,
          cy: (dstY[row]! + dstY[row + 1]!) * 0.5,
          hx: (dstX[col + 1]! - dstX[col]!) * 0.5,
          hy: (dstY[row + 1]! - dstY[row]!) * 0.5,
          color: cmd.tint,
          opacity: cmd.opacity,
          uv: [srcX[col]! / sw, srcY[row]! / sh, srcX[col + 1]! / sw, srcY[row + 1]! / sh],
        });
      }
    }
  }

  private vector(cmd: Extract<GuiDrawCommand, { readonly kind: 'vector' }>): void {
    if (cmd.opacity <= 0) return;
    for (const shape of cmd.shapes) this.vectorShape(shape, cmd.x, cmd.y, cmd.opacity);
  }

  private vectorShape(shape: GuiVectorShape, ox: number, oy: number, opacity: number): void {
    switch (shape.kind) {
      case 'circle': {
        const r = Math.max(0, shape.r);
        const at = { cx: ox + shape.cx, cy: oy + shape.cy, opacity, pad: 1 };
        if (shape.fillColor !== undefined) {
          this.shape({ ...at, kind: SHAPE_KIND.solid, hx: r, hy: r, radius: r, color: parseColor(shape.fillColor) });
        }
        const width = shape.strokeWidth ?? 1;
        if (shape.strokeColor !== undefined && width > 0) {
          const outer = r + width * 0.5;
          this.shape({
            ...at,
            kind: SHAPE_KIND.solid,
            hx: outer,
            hy: outer,
            radius: outer,
            stroke: width,
            color: parseColor(shape.strokeColor),
          });
        }
        break;
      }
      case 'line': {
        const width = shape.strokeWidth ?? 1;
        if (width <= 0) break;
        const color = parseColor(shape.strokeColor);
        const x1 = ox + shape.x1;
        const y1 = oy + shape.y1;
        const dx = shape.x2 - shape.x1;
        const dy = shape.y2 - shape.y1;
        const length = Math.hypot(dx, dy);
        const dash = shape.dash?.some((part) => part > 0) ? shape.dash : null;
        if (!dash || length === 0) {
          this.segment(x1, y1, x1 + dx, y1 + dy, width, shape.lineCap ?? 'butt', color, opacity);
          break;
        }
        let travelled = 0;
        for (let i = 0; travelled < length; i++) {
          const part = Math.max(0, dash[i % dash.length]!);
          const end = Math.min(length, travelled + part);
          if (i % 2 === 0 && end > travelled) {
            this.segment(
              x1 + (dx * travelled) / length,
              y1 + (dy * travelled) / length,
              x1 + (dx * end) / length,
              y1 + (dy * end) / length,
              width,
              shape.lineCap ?? 'butt',
              color,
              opacity,
            );
          }
          // A pattern of zeros would never advance.
          travelled += Math.max(part, 1e-3);
        }
        break;
      }
      case 'polygon': {
        if (shape.points.length < 2) break;
        if (shape.fillColor !== undefined) {
          this.fillPolygon(
            shape.points.map((p): FillPoint => [ox + p[0], oy + p[1]]),
            parseColor(shape.fillColor),
            opacity,
          );
        }
        const width = shape.strokeWidth ?? 1;
        if (shape.strokeColor !== undefined && width > 0) {
          const color = parseColor(shape.strokeColor);
          const last = shape.closed === false ? shape.points.length - 1 : shape.points.length;
          for (let i = 0; i < last; i++) {
            const a = shape.points[i]!;
            const b = shape.points[(i + 1) % shape.points.length]!;
            this.segment(ox + a[0], oy + a[1], ox + b[0], oy + b[1], width, 'round', color, opacity);
          }
        }
        break;
      }
      case 'arc': {
        const radius = Math.max(0, shape.radius);
        const full = Math.PI * 2;
        let sweep = shape.endAngle - shape.startAngle;
        if (shape.counterClockwise) sweep = -sweep;
        // Canvas draws a whole circle for a sweep of a turn or more, and wraps a negative one.
        sweep = sweep >= full ? full : ((sweep % full) + full) % full;
        const signedSweep = shape.counterClockwise ? -sweep : sweep;
        if (shape.fillColor !== undefined) {
          const steps = Math.max(2, Math.ceil((sweep / full) * 64));
          const points: FillPoint[] = [];
          for (let i = 0; i <= steps; i++) {
            const angle = shape.startAngle + (signedSweep * i) / steps;
            points.push([ox + shape.cx + Math.cos(angle) * radius, oy + shape.cy + Math.sin(angle) * radius]);
          }
          this.fillPolygon(points, parseColor(shape.fillColor), opacity);
        }
        const width = shape.strokeWidth ?? 1;
        if (shape.strokeColor !== undefined && width > 0) {
          const cap = shape.lineCap ?? 'butt';
          // A square cap reaches half a stroke width past each end along the arc.
          const reach = cap === 'square' && radius > 0 ? width * 0.5 / radius : 0;
          const outer = radius + width * 0.5;
          this.shape({
            kind: SHAPE_KIND.arc,
            cx: ox + shape.cx,
            cy: oy + shape.cy,
            hx: outer,
            hy: outer,
            pad: cap === 'round' ? width * 0.5 + 1 : 1,
            radius,
            stroke: width,
            color: parseColor(shape.strokeColor),
            opacity,
            params: [
              shape.startAngle + signedSweep * 0.5,
              Math.min(Math.PI, sweep * 0.5 + reach),
              cap === 'round' && sweep < full ? 1 : 0,
              0,
            ],
          });
        }
        break;
      }
    }
  }

  /** A stroked line segment, drawn as a box turned to lie along it. */
  private segment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width: number,
    cap: VectorLineCap,
    color: ColorTuple,
    opacity: number,
  ): void {
    const length = Math.hypot(x2 - x1, y2 - y1);
    const cos = length > 0 ? (x2 - x1) / length : 1;
    const sin = length > 0 ? (y2 - y1) / length : 0;
    const extend = cap === 'butt' ? 0 : width * 0.5;
    this.shape({
      kind: SHAPE_KIND.solid,
      cx: 0,
      cy: 0,
      hx: length * 0.5 + extend,
      hy: width * 0.5,
      radius: cap === 'round' ? width * 0.5 : 0,
      pad: 1,
      color,
      opacity,
      local: [cos, sin, -sin, cos, (x1 + x2) * 0.5, (y1 + y2) * 0.5],
    });
  }

  private fillPolygon(points: readonly FillPoint[], color: ColorTuple, opacity: number): void {
    const alpha = color[3] * Math.min(1, Math.max(0, opacity));
    if (alpha <= 0) return;
    const m = this.transform;
    for (const triangle of triangulatePolygon(points)) {
      const o = this.scratch.allocTriangle();
      const f = this.scratch.triangles.data;
      f.set(apply(m, triangle.p0[0], triangle.p0[1]), o);
      f.set(apply(m, triangle.p1[0], triangle.p1[1]), o + 2);
      f.set(apply(m, triangle.p2[0], triangle.p2[1]), o + 4);
      f[o + 6] = color[0];
      f[o + 7] = color[1];
      f[o + 8] = color[2];
      f[o + 9] = alpha;
      f[o + 10] = triangle.boundaryMask;
      this.writeClip(f, o + 11);
    }
  }
}

/**
 * Lowers one frame of draw commands into `scratch`, in paint order.
 * `pixelRatio` is target pixels per layout unit, which picks the resolution of rasterized text.
 */
export function lowerCommands(
  commands: readonly GuiDrawCommand[],
  resources: LoweringResources,
  pixelRatio: number,
  scratch: LoweringScratch,
): readonly LoweredRun[] {
  scratch.reset();
  new Lowering(scratch, resources, pixelRatio).run(commands);
  for (const [id, painting] of scratch.surfacePaintings) {
    if (painting.lastFrame !== scratch.frame) scratch.surfacePaintings.delete(id);
  }
  return scratch.runs;
}
