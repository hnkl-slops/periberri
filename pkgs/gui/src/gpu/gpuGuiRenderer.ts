/**
 * `GpuGuiRenderer` draws `@periberri/gui` commands through a `GpuDevice`, so the GUI shares a target
 * with the 3D scene or lands in a texture of its own.
 *
 * A frame runs in three stages:
 * 1. collect — `submitGuiCommands` receives the commands of the frame.
 * 2. lower — `lowering.ts` turns them into ordered shape and fill-triangle instance runs.
 * 3. draw — `render` uploads the instance streams, draws what each `GuiFilter` reads into a texture,
 *    and replays the remaining runs in one render pass.
 *
 * Shapes are signed-distance fields evaluated on instanced quads. Polygon fills are triangulated on
 * the CPU, and only their outline edges are anti-aliased. Text comes from a `GuiTextRasterizer` as
 * one coverage texture per line. A box with a `GuiShader` is a shape quad drawn by a pipeline built
 * from the shader's code.
 *
 * `surface` commands are painted by `GpuPainter` into triangles of the paint pipeline.
 */

import {
  GpuBufferUsage,
  GpuShaderStage,
  GpuTextureUsage,
  beginSpan,
  endSpan,
  registerSpan,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutHandle,
  type GpuBlendState,
  type GpuBufferHandle,
  type GpuColor,
  type GpuCommandEncoder,
  type GpuDevice,
  type GpuPipelineHandle,
  type GpuRenderPassEncoder,
  type GpuSamplerHandle,
  type GpuTextureFormat,
  type GpuTextureHandle,
  type GpuVertexAttribute,
} from '@periberri/hal';
import { GrowingBuffer, createGpuImage, type GpuImage } from '@periberri/render';
import { loadedFontsVersion, onFontsLoaded } from '../fontLoading.ts';
import { isImageFile, loadImageFile } from '../imageFiles.ts';
import { wrapTextLines } from '../layout.ts';
import { paintedPixels, type GuiPaintOptions, type GuiPaintedImage } from '../paintedImage.ts';
import type { GuiPainter } from '../painter.ts';
import {
  GUI_SHADER_MAX_PARAMS,
  type ColorTuple,
  type GuiDrawCommand,
  type GuiRenderTarget,
  type GuiResolvedGradient,
} from '../types.ts';
import { IDENTITY } from './affine.ts';
import { GpuPainter } from './gpuPainter.ts';
import {
  LoweringScratch,
  NO_CLIP,
  PAINT_INSTANCE_FLOATS,
  SHAPE_INSTANCE_FLOATS,
  TRIANGLE_INSTANCE_FLOATS,
  WHITE_TEXTURE,
  lowerCommands,
  type GuiFont,
  type LoweredImage,
  type LoweredRun,
  type LoweredTextLine,
  type LoweringResources,
} from './lowering.ts';
import {
  BLUR_SHADER,
  CLEAR_SHADER,
  PAINT_SHADER,
  SHAPE_SHADER,
  TRIANGLE_SHADER,
  UNPREMULTIPLY_SHADER,
  guiShaderModule,
} from './shaders.ts';
import { defaultTextRasterizer, type GuiTextRasterizer } from './textRasterizer.ts';

export interface GpuGuiRendererOptions {
  /** Format of the textures `render` draws into. Defaults to the device's preferred format. */
  readonly format?: GpuTextureFormat;
  /** Defaults to the platform's rasterizer. Without one, text is not drawn. */
  readonly textRasterizer?: GuiTextRasterizer;
  /** Target pixels per layout unit. Defaults to the device width over the viewport width. */
  readonly pixelRatio?: number;
}

export interface GpuGuiRenderOptions {
  /** Defaults to the device's current texture. */
  readonly target?: GpuTextureHandle;
  /** Clears the target first. Without it the GUI is drawn over what the target holds. */
  readonly clear?: GpuColor;
}

const PREMULTIPLIED_BLEND: GpuBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};

const GRADIENT_RAMP_WIDTH = 256;
/** Painted images use a format without sRGB encoding, so `encode` in the shaders converts once. */
const PAINTED_FORMAT = 'rgba8unorm';
const BLUR_FORMAT = 'rgba8unorm';
/** Layers hold premultiplied colour without sRGB encoding, as the shaders of a filter read it. */
const LAYER_FORMAT = 'rgba8unorm';
/** Bytes of the uniform `Frame` in the shaders. */
const FRAME_BYTES = 32;
/** The blur shader spaces its taps a quarter of a standard deviation apart. */
const BLUR_TAPS_PER_SIGMA = 4;
/** Blurred backdrops are at most this many times smaller than the backdrop along each axis. */
const BLUR_MAX_DOWNSCALE = 4;
/** Frames wrapped or rasterized text, a blurred backdrop, a layer or a bound image may go unused before it is dropped. */
const TEXT_CACHE_FRAMES = 120;

/** Floats of params each `GuiShader` box gets. Its bytes are a multiple of the 256 a dynamic offset needs. */
const SHADER_PARAM_FLOATS = GUI_SHADER_MAX_PARAMS * 4;
const SHAPE_INSTANCE_ATTRIBUTES = instanceAttributes([4, 4, 4, 4, 4, 4, 4, 4, 1]);

/** Consecutive float attributes of the given component counts, at shader locations 0, 1, 2... */
function instanceAttributes(sizes: readonly (1 | 2 | 4)[]): GpuVertexAttribute[] {
  let offset = 0;
  return sizes.map((size, shaderLocation) => {
    const attribute: GpuVertexAttribute = {
      shaderLocation,
      offset,
      format: size === 1 ? 'float32' : size === 2 ? 'float32x2' : 'float32x4',
    };
    offset += size * 4;
    return attribute;
  });
}

interface TextEntry extends LoweredTextLine {
  lastFrame: number;
}

/**
 * The rasterized line for one text key. A line with colour glyphs has its plain glyphs painted in,
 * so it is kept per fill colour.
 */
type TextCacheItem = TextEntry | Map<string, TextEntry>;

/** The visual lines of a text at one width. */
interface WrappedText {
  readonly lines: readonly string[];
  lastFrame: number;
}

function fontKey(font: GuiFont): string {
  return [font.family, font.size, font.weight, font.style, font.letterSpacing, font.tabularNums].join('\0');
}

/** A texture of the caller's bound for `GuiPainter.drawImage`. */
interface BoundImage {
  readonly slot: number;
  lastFrame: number;
}

/** A picture of the caller's registered for `sprite` and `nineSlice` commands. */
interface RegisteredImage {
  readonly slot: number;
  readonly source: GpuImage;
}

/** A blurred copy of the backdrop for one blur strength. */
interface BackdropBlur {
  /** Standard deviation in backdrop pixels. */
  readonly sigma: number;
  readonly width: number;
  readonly height: number;
  /** Slot of the copy blurred along x only. */
  readonly horizontal: number;
  /** Slot of the finished copy. */
  readonly result: number;
  readonly horizontalStep: GpuBufferHandle;
  readonly horizontalGroup: GpuBindGroupHandle;
  readonly verticalStep: GpuBufferHandle;
  readonly verticalGroup: GpuBindGroupHandle;
  lastFrame: number;
}

/** A painted image of this renderer, as `GuiPaintedImage` sees it. */
export type GpuPaintedImage = GuiPaintedImage<GpuImage>;

/** Pipelines that draw into painted images, made when the first one is created. */
interface PaintedPipelines {
  readonly paint: GpuPipelineHandle;
  readonly clear: GpuPipelineHandle;
  readonly unpremultiply: GpuPipelineHandle;
  readonly frameBuffer: GpuBufferHandle;
  readonly frameBindGroup: GpuBindGroupHandle;
  readonly instances: GrowingBuffer;
}

/** The pipelines that replay runs into targets of one format. */
interface RunPipelines {
  readonly format: GpuTextureFormat;
  readonly shape: GpuPipelineHandle;
  readonly triangle: GpuPipelineHandle;
  readonly paint: GpuPipelineHandle;
  /** Pipelines of `GuiShader`s by their code. */
  readonly shaders: Map<string, GpuPipelineHandle>;
}

/** The uploaded instances of a frame. `null` where it has none. */
interface RunBuffers {
  readonly shapes: GpuBufferHandle | null;
  readonly triangles: GpuBufferHandle | null;
  readonly paints: GpuBufferHandle | null;
  readonly shaderParams: GpuBindGroupHandle | null;
}

/** A texture that what a `GuiFilter` reads is drawn into. Any filter whose layer has its size can use it. */
interface Layer {
  readonly slot: number;
  readonly width: number;
  readonly height: number;
  readonly frameBuffer: GpuBufferHandle;
  readonly frameBindGroup: GpuBindGroupHandle;
  /** The `renderCount` it was last drawn in. */
  lastRender: number;
}

interface TextureSlot {
  handle: GpuTextureHandle;
  bindGroup: GpuBindGroupHandle;
  /** False for textures the caller registered and still owns. */
  readonly owned: boolean;
  /** The caller's picture whose current texture the slot binds, so that a replaced texture is followed. */
  readonly source: GpuImage | null;
}

const LOWER_SPAN = registerSpan('gui lower');
const DRAW_SPAN = registerSpan('gui draw');

export class GpuGuiRenderer implements GuiRenderTarget, LoweringResources {
  private readonly gpu: GpuDevice;
  private readonly textRasterizer: GuiTextRasterizer | null;
  private readonly fixedPixelRatio: number | undefined;

  private readonly frameLayout: GpuBindGroupLayoutHandle;
  private readonly frameBuffer: GpuBufferHandle;
  private readonly frameBindGroup: GpuBindGroupHandle;
  private readonly textureLayout: GpuBindGroupLayoutHandle;
  private readonly sampler: GpuSamplerHandle;
  private readonly targetPipelines: RunPipelines;
  /** Made when the first filter is drawn, and the same as `targetPipelines` where the formats agree. */
  private layerPipelines: RunPipelines | null = null;
  private readonly blurPipeline: GpuPipelineHandle;
  private readonly format: GpuTextureFormat;
  private readonly srgbTarget: boolean;

  private readonly scratch = new LoweringScratch();
  private readonly shapeBuffer: GrowingBuffer;
  private readonly triangleBuffer: GrowingBuffer;
  private readonly paintBuffer: GrowingBuffer;
  private readonly shaderParamsLayout: GpuBindGroupLayoutHandle;
  private readonly shaderParamsBuffer: GrowingBuffer;
  /** Binds one block of `shaderParamsBuffer`, moved to each box by a dynamic offset. */
  private shaderParamsGroup: { readonly buffer: GpuBufferHandle; readonly group: GpuBindGroupHandle } | null = null;
  private shaderParams = new Float32Array(0);
  private runs: readonly LoweredRun[] = [];
  viewport = { width: 1, height: 1 };
  private readonly layers: Layer[] = [];
  /** The layer that holds the content of each filter run of the current `render`. */
  private readonly layerOfRun = new Map<LoweredRun, Layer>();
  private renderCount = 0;

  /** Texture ids handed to lowering index this table. Freed ids are reused. */
  private readonly slots: (TextureSlot | null)[] = [];
  private readonly freeSlots: number[] = [];
  private readonly images = new Map<string, RegisteredImage>();
  /** The picture files drawn so far, with their pictures once they are loaded. */
  private readonly imageFiles = new Map<string, GpuImage | null>();
  private destroyed = false;
  private readonly gradients = new Map<string, number>();
  private readonly textLines = new Map<string, TextCacheItem>();
  /** Kept between frames, because wrapping measures every line again for each word or CJK character it adds. */
  private readonly wrappedTexts = new Map<string, WrappedText>();
  /** The `loadedFontsVersion` the cached text lines were rasterized under. */
  private textFontsVersion = 0;
  private readonly boundImages: BoundImage[] = [];
  /** Texture ids that kept surface paintings drew with this frame. */
  private readonly retainedTextures = new Set<number>();
  private backdropSlot: number | null = null;
  /** Blurred backdrops by blur strength in layout units. */
  private readonly backdropBlurs = new Map<number, BackdropBlur>();
  private pixelRatio = 1;
  private frame = 0;
  private painted: PaintedPipelines | null = null;
  private readonly paintedImages = new Set<GpuPaintedImage>();

  constructor(gpu: GpuDevice, options: GpuGuiRendererOptions = {}) {
    this.gpu = gpu;
    this.textRasterizer = options.textRasterizer ?? defaultTextRasterizer();
    this.fixedPixelRatio = options.pixelRatio;
    this.format = options.format ?? gpu.preferredFormat;
    this.srgbTarget = this.format.endsWith('-srgb');

    this.frameLayout = gpu.createBindGroupLayout({
      label: 'gui-frame',
      entries: [{ binding: 0, visibility: GpuShaderStage.VERTEX | GpuShaderStage.FRAGMENT, type: 'uniform' }],
    });
    this.textureLayout = gpu.createBindGroupLayout({
      label: 'gui-texture',
      entries: [
        { binding: 0, visibility: GpuShaderStage.FRAGMENT, type: 'texture' },
        { binding: 1, visibility: GpuShaderStage.FRAGMENT, type: 'sampler' },
      ],
    });
    const frame = this.createFrameUniform('gui-frame');
    this.frameBuffer = frame.buffer;
    this.frameBindGroup = frame.bindGroup;
    this.sampler = gpu.createSampler({
      label: 'gui',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.blurPipeline = gpu.createRenderPipeline({
      label: 'gui-blur',
      shader: gpu.createShaderModule({ label: 'gui-blur', code: BLUR_SHADER }),
      vertexEntryPoint: 'vertexMain',
      fragmentEntryPoint: 'fragmentMain',
      vertexBuffers: [],
      topology: 'triangle-list',
      cullMode: 'none',
      colorFormat: BLUR_FORMAT,
      bindGroupLayouts: [this.frameLayout, this.textureLayout],
    });

    this.shapeBuffer = new GrowingBuffer(gpu, 'gui-shape-instances', GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST);
    this.triangleBuffer = new GrowingBuffer(
      gpu,
      'gui-triangle-instances',
      GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
    );
    this.paintBuffer = new GrowingBuffer(gpu, 'gui-paint-instances', GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST);
    this.shaderParamsLayout = gpu.createBindGroupLayout({
      label: 'gui-shader-params',
      entries: [{ binding: 0, visibility: GpuShaderStage.FRAGMENT, type: 'uniform', hasDynamicOffset: true }],
    });
    this.shaderParamsBuffer = new GrowingBuffer(
      gpu,
      'gui-shader-params',
      GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    );

    this.targetPipelines = this.createRunPipelines(this.format);

    const white = this.createTexture('gui-white', 'rgba8unorm', 1, 1, new Uint8Array([255, 255, 255, 255]));
    if (white !== WHITE_TEXTURE) throw new Error('The white texture must take the first slot');
  }

  /** A buffer for the `Frame` of the shaders, and the group that binds it. */
  private createFrameUniform(label: string): { buffer: GpuBufferHandle; bindGroup: GpuBindGroupHandle } {
    const buffer = this.gpu.createBuffer({
      label,
      size: FRAME_BYTES,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    const bindGroup = this.gpu.createBindGroup({
      label,
      layout: this.frameLayout,
      entries: [{ binding: 0, resource: { type: 'buffer', buffer } }],
    });
    return { buffer, bindGroup };
  }

  private createRunPipelines(format: GpuTextureFormat): RunPipelines {
    const { gpu } = this;
    return {
      format,
      shape: gpu.createRenderPipeline({
        label: 'gui-shape',
        shader: gpu.createShaderModule({ label: 'gui-shape', code: SHAPE_SHADER }),
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        vertexBuffers: [
          { arrayStride: SHAPE_INSTANCE_FLOATS * 4, stepMode: 'instance', attributes: SHAPE_INSTANCE_ATTRIBUTES },
        ],
        topology: 'triangle-list',
        cullMode: 'none',
        colorFormat: format,
        blend: PREMULTIPLIED_BLEND,
        bindGroupLayouts: [this.frameLayout, this.textureLayout],
      }),
      triangle: gpu.createRenderPipeline({
        label: 'gui-triangle',
        shader: gpu.createShaderModule({ label: 'gui-triangle', code: TRIANGLE_SHADER }),
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        vertexBuffers: [
          {
            arrayStride: TRIANGLE_INSTANCE_FLOATS * 4,
            stepMode: 'instance',
            attributes: instanceAttributes([2, 2, 2, 4, 1, 4, 1]),
          },
        ],
        topology: 'triangle-list',
        cullMode: 'none',
        colorFormat: format,
        blend: PREMULTIPLIED_BLEND,
        bindGroupLayouts: [this.frameLayout],
      }),
      paint: this.createPaintPipeline(format, PREMULTIPLIED_BLEND),
      shaders: new Map(),
    };
  }

  /** A paint pipeline for `format`. Without `blend` it overwrites what the target holds. */
  private createPaintPipeline(format: GpuTextureFormat, blend: GpuBlendState | undefined): GpuPipelineHandle {
    return this.gpu.createRenderPipeline({
      label: 'gui-paint',
      shader: this.gpu.createShaderModule({ label: 'gui-paint', code: PAINT_SHADER }),
      vertexEntryPoint: 'vertexMain',
      fragmentEntryPoint: 'fragmentMain',
      vertexBuffers: [
        {
          arrayStride: PAINT_INSTANCE_FLOATS * 4,
          stepMode: 'instance',
          attributes: instanceAttributes([4, 4, 4, 4, 4, 4, 4, 1]),
        },
      ],
      topology: 'triangle-list',
      cullMode: 'none',
      colorFormat: format,
      blend,
      bindGroupLayouts: [this.frameLayout, this.textureLayout],
    });
  }

  private addSlot(handle: GpuTextureHandle, owned: boolean, source: GpuImage | null = null): number {
    const slot: TextureSlot = { handle, owned, source, bindGroup: this.textureBindGroup(handle) };
    const reused = this.freeSlots.pop();
    if (reused !== undefined) {
      this.slots[reused] = slot;
      return reused;
    }
    this.slots.push(slot);
    return this.slots.length - 1;
  }

  private textureBindGroup(handle: GpuTextureHandle): GpuBindGroupHandle {
    return this.gpu.createBindGroup({
      layout: this.textureLayout,
      entries: [
        { binding: 0, resource: { type: 'texture', texture: handle } },
        { binding: 1, resource: { type: 'sampler', sampler: this.sampler } },
      ],
    });
  }

  /**
   * Rebinds the slots whose caller's picture has a new texture, such as a resized `Scene3DRenderer` target.
   * The ids stay, so runs and kept surface paintings that use them draw the new texture.
   */
  private rebindReplacedTextures(): void {
    for (const slot of this.slots) {
      if (!slot?.source || slot.handle === slot.source.texture) continue;
      this.gpu.destroyBindGroup(slot.bindGroup);
      slot.handle = slot.source.texture;
      slot.bindGroup = this.textureBindGroup(slot.handle);
    }
  }

  private removeSlot(id: number): void {
    const slot = this.slots[id];
    if (!slot) return;
    this.scratch.forgetTexture(id);
    this.gpu.destroyBindGroup(slot.bindGroup);
    if (slot.owned) this.gpu.destroyTexture(slot.handle);
    this.slots[id] = null;
    this.freeSlots.push(id);
  }

  private createTexture(
    label: string,
    format: 'rgba8unorm' | 'r8unorm',
    width: number,
    height: number,
    data: Uint8Array,
  ): number {
    const handle = this.gpu.createTexture({
      label,
      width,
      height,
      format,
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
    });
    this.gpu.writeTexture(handle, data, width, height);
    return this.addSlot(handle, true);
  }

  /**
   * Makes a picture available to `sprite` and `nineSlice` commands. The caller keeps owning it.
   * A PNG among the assets needs no call: its path, such as `content/main/assets/images/frame.png`, is its name.
   * Its texture and size are read every frame, so a picture whose texture is replaced needs no new call.
   */
  registerTexture(name: string, image: GpuImage): void {
    this.unregisterTexture(name);
    this.images.set(name, { slot: this.addSlot(image.texture, false, image), source: image });
  }

  unregisterTexture(name: string): void {
    const image = this.images.get(name);
    if (!image) return;
    this.removeSlot(image.slot);
    this.images.delete(name);
  }

  /**
   * Sets the picture the GUI is drawn over, filling the viewport, for `backdropFilter`
   * and for `guiBackdrop` in shaders. It must be a different texture from the one `render` draws into.
   * Its texture is read every frame, so a picture whose texture is replaced needs no new call.
   */
  setBackdrop(image: GpuImage | null): void {
    if (this.backdropSlot !== null) {
      if (this.slots[this.backdropSlot]?.source === image) return;
      this.removeSlot(this.backdropSlot);
    }
    this.backdropSlot = image === null ? null : this.addSlot(image.texture, false, image);
  }

  measureText(text: string, font: GuiFont): number {
    return this.textRasterizer?.measure(text, font) ?? 0;
  }

  wrapText(text: string, font: GuiFont, maxWidth: number | null): readonly string[] {
    const key = [fontKey(font), maxWidth, text].join('\0');
    let wrapped = this.wrappedTexts.get(key);
    if (!wrapped) {
      const lines = wrapTextLines(text, maxWidth, (segment) => this.measureText(segment, font));
      wrapped = { lines, lastFrame: this.frame };
      this.wrappedTexts.set(key, wrapped);
    }
    wrapped.lastFrame = this.frame;
    return wrapped.lines;
  }

  textLine(
    text: string,
    font: GuiFont,
    scale: number,
    strokeWidth: number,
    blur: number,
    fill: ColorTuple | null,
  ): LoweredTextLine | null {
    if (!this.textRasterizer) return null;
    const key = [fontKey(font), scale, strokeWidth, blur, fill !== null, text].join('\0');
    const item = this.textLines.get(key);
    const fillKey = fill?.slice(0, 3).join(',') ?? '';
    const cached = item instanceof Map ? item.get(fillKey) : item;
    if (cached) {
      cached.lastFrame = this.frame;
      return cached;
    }
    const bitmap = this.textRasterizer.rasterize(text, font, scale, strokeWidth, blur, fill);
    if (!bitmap) return null;
    const entry: TextEntry = {
      format: bitmap.format,
      texture: this.createTexture(
        'gui-text',
        bitmap.format === 'rgba' ? 'rgba8unorm' : 'r8unorm',
        bitmap.width,
        bitmap.height,
        bitmap.data,
      ),
      left: bitmap.left,
      top: bitmap.top,
      width: bitmap.width / scale,
      height: bitmap.height / scale,
      advance: bitmap.advance,
      lastFrame: this.frame,
    };
    // Once a key has had colour glyphs, its lines stay per fill colour, so no texture is dropped unfreed.
    if (bitmap.format === 'coverage' && !(item instanceof Map)) {
      this.textLines.set(key, entry);
    } else {
      const byFill = item instanceof Map ? item : new Map<string, TextEntry>();
      byFill.set(fillKey, entry);
      this.textLines.set(key, byFill);
    }
    return entry;
  }

  imageTexture(image: GpuImage): number {
    let bound = this.boundImage(image.texture);
    if (!bound) {
      bound = { slot: this.addSlot(image.texture, false, image), lastFrame: this.frame };
      this.boundImages.push(bound);
    }
    bound.lastFrame = this.frame;
    return bound.slot;
  }

  /** Found by texture rather than by picture, so that a picture rebuilt every frame shares one binding. */
  private boundImage(texture: GpuTextureHandle): BoundImage | undefined {
    return this.boundImages.find((bound) => this.slots[bound.slot]?.handle === texture);
  }

  retainTexture(texture: number): void {
    this.retainedTextures.add(texture);
  }

  image(name: string): LoweredImage | null {
    const image = this.images.get(name);
    if (!image) {
      if (isImageFile(name) && !this.imageFiles.has(name)) void this.openImageFile(name);
      return null;
    }
    return { texture: image.slot, width: image.source.width, height: image.source.height };
  }

  /** Loads a picture that is named by its path. It is drawn from the first frame after that. */
  private async openImageFile(path: string): Promise<void> {
    this.imageFiles.set(path, null);
    try {
      const decoded = await loadImageFile(path);
      if (this.destroyed) return;
      const image = createGpuImage(this.gpu, decoded, path);
      this.imageFiles.set(path, image);
      this.registerTexture(path, image);
    } catch (error) {
      console.error(`The picture ${path} could not be loaded.`, error);
    }
  }

  gradientRamp(gradient: GuiResolvedGradient): number {
    const key = gradient.stops.map((stop) => `${stop.offset}:${stop.color.join(',')}`).join('|');
    const cached = this.gradients.get(key);
    if (cached !== undefined) return cached;

    const stops = [...gradient.stops].sort((a, b) => a.offset - b.offset);
    const data = new Uint8Array(GRADIENT_RAMP_WIDTH * 4);
    for (let x = 0; x < GRADIENT_RAMP_WIDTH; x++) {
      const t = x / (GRADIENT_RAMP_WIDTH - 1);
      const next = stops.findIndex((stop) => stop.offset >= t);
      const upper = stops[next === -1 ? stops.length - 1 : next]!;
      const lower = next > 0 ? stops[next - 1]! : upper;
      const span = upper.offset - lower.offset;
      const mix = span > 0 ? (t - lower.offset) / span : 0;
      for (let channel = 0; channel < 4; channel++) {
        const value = lower.color[channel]! + (upper.color[channel]! - lower.color[channel]!) * mix;
        data[x * 4 + channel] = Math.round(Math.min(1, Math.max(0, value)) * 255);
      }
    }
    const texture = this.createTexture('gui-gradient', 'rgba8unorm', GRADIENT_RAMP_WIDTH, 1, data);
    this.gradients.set(key, texture);
    return texture;
  }

  backdrop(blur: number): number | null {
    if (blur <= 0 || this.backdropSlot === null) return this.backdropSlot;
    const sigma = blur * this.pixelRatio;
    // Taps one texel apart are enough, so a stronger blur can work on a smaller copy.
    const downscale = Math.min(BLUR_MAX_DOWNSCALE, Math.max(1, 2 ** Math.floor(Math.log2(sigma / BLUR_TAPS_PER_SIGMA))));
    const width = Math.max(1, Math.round(this.gpu.width / downscale));
    const height = Math.max(1, Math.round(this.gpu.height / downscale));
    let entry = this.backdropBlurs.get(blur);
    if (entry && (entry.sigma !== sigma || entry.width !== width || entry.height !== height)) {
      this.destroyBackdropBlur(blur, entry);
      entry = undefined;
    }
    if (!entry) {
      const step = sigma / BLUR_TAPS_PER_SIGMA;
      const horizontal = this.createBlurStep(step / this.gpu.width, 0);
      const vertical = this.createBlurStep(0, step / this.gpu.height);
      entry = {
        sigma,
        width,
        height,
        horizontal: this.createBlurTarget(width, height),
        result: this.createBlurTarget(width, height),
        horizontalStep: horizontal.buffer,
        horizontalGroup: horizontal.bindGroup,
        verticalStep: vertical.buffer,
        verticalGroup: vertical.bindGroup,
        lastFrame: this.frame,
      };
      this.backdropBlurs.set(blur, entry);
    }
    entry.lastFrame = this.frame;
    return entry.result;
  }

  private createBlurTarget(width: number, height: number): number {
    return this.addSlot(
      this.gpu.createTexture({
        label: 'gui-backdrop-blur',
        width,
        height,
        format: BLUR_FORMAT,
        usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.RENDER_ATTACHMENT,
      }),
      true,
    );
  }

  private createBlurStep(x: number, y: number): { buffer: GpuBufferHandle; bindGroup: GpuBindGroupHandle } {
    const buffer = this.gpu.createBuffer({
      label: 'gui-backdrop-blur',
      size: 16,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.gpu.writeBuffer(buffer, new Float32Array([x, y, 0, 0]));
    const bindGroup = this.gpu.createBindGroup({
      label: 'gui-backdrop-blur',
      layout: this.frameLayout,
      entries: [{ binding: 0, resource: { type: 'buffer', buffer } }],
    });
    return { buffer, bindGroup };
  }

  private destroyBackdropBlur(blur: number, entry: BackdropBlur): void {
    this.removeSlot(entry.horizontal);
    this.removeSlot(entry.result);
    for (const group of [entry.horizontalGroup, entry.verticalGroup]) this.gpu.destroyBindGroup(group);
    for (const buffer of [entry.horizontalStep, entry.verticalStep]) this.gpu.destroyBuffer(buffer);
    this.backdropBlurs.delete(blur);
  }

  /** Blurs the backdrop into every copy the last `submitGuiCommands` asked for. */
  private blurBackdrops(encoder: GpuCommandEncoder): void {
    const source = this.backdropSlot === null ? null : this.slots[this.backdropSlot];
    if (!source) return;
    for (const entry of this.backdropBlurs.values()) {
      if (entry.lastFrame !== this.frame) continue;
      const horizontal = this.slots[entry.horizontal]!;
      const passes = [
        { from: source.bindGroup, step: entry.horizontalGroup, to: horizontal.handle },
        { from: horizontal.bindGroup, step: entry.verticalGroup, to: this.slots[entry.result]!.handle },
      ];
      for (const { from, step, to } of passes) {
        const pass = encoder.beginRenderPass({
          label: 'gui-backdrop-blur',
          colorAttachments: [{ texture: to, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(this.blurPipeline);
        pass.setBindGroup(0, step);
        pass.setBindGroup(1, from);
        pass.draw(3, 1, 0, 0);
        pass.end();
      }
    }
  }

  private shaderPipeline(pipelines: RunPipelines, code: string): GpuPipelineHandle {
    const cached = pipelines.shaders.get(code);
    if (cached !== undefined) return cached;
    const pipeline = this.gpu.createRenderPipeline({
      label: 'gui-shader',
      shader: this.gpu.createShaderModule({ label: 'gui-shader', code: guiShaderModule(code) }),
      vertexEntryPoint: 'vertexMain',
      fragmentEntryPoint: 'fragmentMain',
      vertexBuffers: [
        { arrayStride: SHAPE_INSTANCE_FLOATS * 4, stepMode: 'instance', attributes: SHAPE_INSTANCE_ATTRIBUTES },
      ],
      topology: 'triangle-list',
      cullMode: 'none',
      colorFormat: pipelines.format,
      blend: PREMULTIPLIED_BLEND,
      bindGroupLayouts: [this.frameLayout, this.shaderParamsLayout, this.textureLayout, this.textureLayout],
    });
    pipelines.shaders.set(code, pipeline);
    return pipeline;
  }

  /**
   * Uploads the params of every `GuiShader` run, one block of `SHADER_PARAM_FLOATS` each by
   * `shaderIndex`, and returns the bind group that reaches them. `null` when no run has a shader.
   */
  private uploadShaderParams(): GpuBindGroupHandle | null {
    const { shaders } = this.scratch;
    if (shaders.length === 0) return null;

    if (this.shaderParams.length < shaders.length * SHADER_PARAM_FLOATS) {
      this.shaderParams = new Float32Array(shaders.length * SHADER_PARAM_FLOATS);
    }
    const data = this.shaderParams.subarray(0, shaders.length * SHADER_PARAM_FLOATS);
    data.fill(0);
    for (const [index, { params }] of shaders.entries()) {
      if (!params) continue;
      if (params.length > SHADER_PARAM_FLOATS) {
        throw new RangeError(`GuiShader params hold ${params.length} numbers, more than ${SHADER_PARAM_FLOATS}`);
      }
      data.set(params, index * SHADER_PARAM_FLOATS);
    }

    const buffer = this.shaderParamsBuffer.upload(data);
    if (this.shaderParamsGroup?.buffer !== buffer) {
      if (this.shaderParamsGroup) this.gpu.destroyBindGroup(this.shaderParamsGroup.group);
      const group = this.gpu.createBindGroup({
        label: 'gui-shader-params',
        layout: this.shaderParamsLayout,
        entries: [{ binding: 0, resource: { type: 'buffer', buffer, offset: 0, size: SHADER_PARAM_FLOATS * 4 } }],
      });
      this.shaderParamsGroup = { buffer, group };
    }
    return this.shaderParamsGroup.group;
  }

  private paintedPipelines(): PaintedPipelines {
    if (this.painted) return this.painted;
    const gpu = this.gpu;
    const fullscreen = (label: string, code: string, layouts: readonly GpuBindGroupLayoutHandle[]) =>
      gpu.createRenderPipeline({
        label,
        shader: gpu.createShaderModule({ label, code }),
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        vertexBuffers: [],
        topology: 'triangle-list',
        cullMode: 'none',
        colorFormat: PAINTED_FORMAT,
        bindGroupLayouts: layouts,
      });
    const frame = this.createFrameUniform('gui-painted-frame');
    this.painted = {
      paint: this.createPaintPipeline(PAINTED_FORMAT, PREMULTIPLIED_BLEND),
      clear: fullscreen('gui-painted-clear', CLEAR_SHADER, []),
      unpremultiply: fullscreen('gui-painted-unpremultiply', UNPREMULTIPLY_SHADER, [this.textureLayout]),
      frameBuffer: frame.buffer,
      frameBindGroup: frame.bindGroup,
      instances: new GrowingBuffer(gpu, 'gui-painted-instances', GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST),
    };
    return this.painted;
  }

  /**
   * A picture of `width` x `height` layout units at `pixelRatio` pixels per unit, painted through a
   * `GuiPainter` into a texture. Its `image` is a `GpuImage` with straight alpha, so it can be
   * drawn with `drawImage`, registered for sprites and shown by a `Texture3D`. Each `paint` is
   * submitted at once, before the frame that draws it.
   */
  createPaintedImage(width: number, height: number, pixelRatio: number): GpuPaintedImage {
    const gpu = this.gpu;
    const pixelWidth = paintedPixels(width, pixelRatio);
    const pixelHeight = paintedPixels(height, pixelRatio);
    const target = (label: string) =>
      gpu.createTexture({
        label,
        width: pixelWidth,
        height: pixelHeight,
        format: PAINTED_FORMAT,
        usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.RENDER_ATTACHMENT,
      });
    // Blending needs premultiplied colour, and every reader of the image wants straight alpha,
    // so painting goes into one texture and a copy without the alpha multiplied in is the image.
    const premultiplied = this.addSlot(target('gui-painted-premultiplied'), true);
    const image: GpuImage = { texture: target('gui-painted'), width: pixelWidth, height: pixelHeight };
    // One per image, so a paint that paints another image on the way keeps its own triangles.
    const scratch = new LoweringScratch();
    let destroyed = false;
    const painted: GpuPaintedImage = {
      image,
      width,
      height,
      pixelRatio,
      paint: (draw, options) => {
        if (destroyed) throw new Error('GpuPaintedImage: painted after destroy');
        this.paintInto(painted, premultiplied, scratch, draw, options);
      },
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        this.paintedImages.delete(painted);
        this.removeSlot(premultiplied);
        const bound = this.boundImage(image.texture);
        if (bound) {
          this.removeSlot(bound.slot);
          this.boundImages.splice(this.boundImages.indexOf(bound), 1);
        }
        gpu.destroyTexture(image.texture);
      },
    };
    this.paintedImages.add(painted);
    return painted;
  }

  private paintInto(
    painted: GpuPaintedImage,
    premultiplied: number,
    scratch: LoweringScratch,
    draw: (painter: GuiPainter) => void,
    options: GuiPaintOptions = {},
  ): void {
    const gpu = this.gpu;
    const pipelines = this.paintedPipelines();
    const { image, pixelRatio } = painted;
    const viewportWidth = image.width / pixelRatio;
    const viewportHeight = image.height / pixelRatio;
    const region = options.region;
    const clip = region
      ? {
          cx: region.x + region.width * 0.5,
          cy: region.y + region.height * 0.5,
          hx: Math.max(0, region.width * 0.5),
          hy: Math.max(0, region.height * 0.5),
          radius: 0,
        }
      : NO_CLIP;

    scratch.reset();
    draw(new GpuPainter(scratch, this, pixelRatio, IDENTITY, clip, 1));
    const paints = scratch.paints.view;
    const instances = paints.length > 0 ? pipelines.instances.upload(paints) : null;
    gpu.writeBuffer(pipelines.frameBuffer, new Float32Array([viewportWidth, viewportHeight, 0, 0, 0, 0, viewportWidth, viewportHeight]));

    const encoder = gpu.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      label: 'gui-painted',
      colorAttachments: [{ texture: this.slots[premultiplied]!.handle, loadOp: 'load', storeOp: 'store' }],
    });
    if (options.clear) {
      const left = region ? Math.max(0, Math.round(region.x * pixelRatio)) : 0;
      const top = region ? Math.max(0, Math.round(region.y * pixelRatio)) : 0;
      const right = region ? Math.min(image.width, Math.round((region.x + region.width) * pixelRatio)) : image.width;
      const bottom = region ? Math.min(image.height, Math.round((region.y + region.height) * pixelRatio)) : image.height;
      if (right > left && bottom > top) {
        pass.setScissorRect(left, top, right - left, bottom - top);
        pass.setPipeline(pipelines.clear);
        pass.draw(3, 1, 0, 0);
        pass.setScissorRect(0, 0, image.width, image.height);
      }
    }
    pass.setBindGroup(0, pipelines.frameBindGroup);
    for (const run of scratch.runs) {
      // A painter only writes paint runs.
      const slot = run.kind === 'paint' ? this.slots[run.texture] : null;
      if (!instances || !slot) continue;
      pass.setPipeline(pipelines.paint);
      pass.setBindGroup(1, slot.bindGroup);
      pass.setVertexBuffer(0, instances);
      pass.draw(3, run.instanceCount, 0, run.firstInstance);
    }
    pass.end();

    const copy = encoder.beginRenderPass({
      label: 'gui-painted-unpremultiply',
      colorAttachments: [{ texture: image.texture, loadOp: 'clear', storeOp: 'store' }],
    });
    copy.setPipeline(pipelines.unpremultiply);
    copy.setBindGroup(0, this.slots[premultiplied]!.bindGroup);
    copy.draw(3, 1, 0, 0);
    copy.end();
    gpu.submit([encoder.finish()]);
  }

  /** Forgets every wrapped and rasterized text, so text is measured and drawn again in the fonts that have arrived. */
  private forgetText(): void {
    for (const item of this.textLines.values()) {
      for (const entry of item instanceof Map ? item.values() : [item]) this.removeSlot(entry.texture);
    }
    this.textLines.clear();
    this.wrappedTexts.clear();
  }

  /**
   * Calls `listener` each time web fonts finish loading, and returns the function that stops it.
   * Text this renderer draws is measured and rasterized again from the next frame by itself.
   * Pictures the game paints itself, as with `createPaintedImage`, are the game's to paint again.
   */
  onFontsLoaded(listener: () => void): () => void {
    return onFontsLoaded(listener);
  }

  submitGuiCommands(commands: readonly GuiDrawCommand[], viewportWidth: number, viewportHeight: number): void {
    this.rebindReplacedTextures();
    this.frame += 1;
    this.viewport = { width: Math.max(1, viewportWidth), height: Math.max(1, viewportHeight) };
    this.pixelRatio = this.fixedPixelRatio ?? this.gpu.width / this.viewport.width;
    this.retainedTextures.clear();
    const fontsVersion = loadedFontsVersion();
    if (fontsVersion !== this.textFontsVersion) {
      this.textFontsVersion = fontsVersion;
      this.forgetText();
    }
    beginSpan(LOWER_SPAN);
    this.runs = lowerCommands(commands, this, this.pixelRatio, this.scratch);
    endSpan(LOWER_SPAN);

    for (const [key, item] of this.textLines) {
      const byFill = item instanceof Map ? item : new Map([['', item]]);
      for (const [fill, entry] of byFill) {
        if (this.retainedTextures.has(entry.texture)) entry.lastFrame = this.frame;
        if (this.frame - entry.lastFrame <= TEXT_CACHE_FRAMES) continue;
        this.removeSlot(entry.texture);
        byFill.delete(fill);
      }
      if (byFill.size === 0) this.textLines.delete(key);
    }
    for (const [key, wrapped] of this.wrappedTexts) {
      if (this.frame - wrapped.lastFrame > TEXT_CACHE_FRAMES) this.wrappedTexts.delete(key);
    }
    for (const [blur, entry] of this.backdropBlurs) {
      if (this.frame - entry.lastFrame > TEXT_CACHE_FRAMES) this.destroyBackdropBlur(blur, entry);
    }
    for (let i = this.boundImages.length - 1; i >= 0; i--) {
      const bound = this.boundImages[i]!;
      if (this.retainedTextures.has(bound.slot)) bound.lastFrame = this.frame;
      if (this.frame - bound.lastFrame <= TEXT_CACHE_FRAMES) continue;
      this.removeSlot(bound.slot);
      this.boundImages.splice(i, 1);
    }
  }

  /** A layer of the given size that this `render` has not drawn into yet. */
  private takeLayer(width: number, height: number): Layer {
    const free = this.layers.find(
      (layer) => layer.width === width && layer.height === height && layer.lastRender !== this.renderCount,
    );
    if (free) {
      free.lastRender = this.renderCount;
      return free;
    }
    const texture = this.gpu.createTexture({
      label: 'gui-layer',
      width,
      height,
      format: LAYER_FORMAT,
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.RENDER_ATTACHMENT,
    });
    const frame = this.createFrameUniform('gui-layer-frame');
    const layer: Layer = {
      slot: this.addSlot(texture, true),
      width,
      height,
      frameBuffer: frame.buffer,
      frameBindGroup: frame.bindGroup,
      lastRender: this.renderCount,
    };
    this.layers.push(layer);
    return layer;
  }

  private destroyLayer(layer: Layer): void {
    this.removeSlot(layer.slot);
    this.gpu.destroyBindGroup(layer.frameBindGroup);
    this.gpu.destroyBuffer(layer.frameBuffer);
  }

  private dropUnusedLayers(): void {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const layer = this.layers[i]!;
      if (this.renderCount - layer.lastRender <= TEXT_CACHE_FRAMES) continue;
      this.destroyLayer(layer);
      this.layers.splice(i, 1);
    }
  }

  /** Draws what each filter in `runs` reads into a layer, and first what the filters inside it read. */
  private drawLayers(encoder: GpuCommandEncoder, runs: readonly LoweredRun[], buffers: RunBuffers): void {
    for (const run of runs) {
      if (run.kind !== 'shader' || !run.content) continue;
      const { x, y, width, height, runs: content } = run.content;
      this.drawLayers(encoder, content, buffers);
      const layer = this.takeLayer(width, height);
      this.layerOfRun.set(run, layer);
      const { viewport, pixelRatio } = this;
      const region = [x / pixelRatio, y / pixelRatio, width / pixelRatio, height / pixelRatio];
      this.gpu.writeBuffer(layer.frameBuffer, new Float32Array([viewport.width, viewport.height, 0, 0, ...region]));
      this.layerPipelines ??= this.format === LAYER_FORMAT ? this.targetPipelines : this.createRunPipelines(LAYER_FORMAT);
      const pass = encoder.beginRenderPass({
        label: 'gui-layer',
        colorAttachments: [
          {
            texture: this.slots[layer.slot]!.handle,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      });
      pass.setBindGroup(0, layer.frameBindGroup);
      this.drawRuns(pass, content, this.layerPipelines, buffers);
      pass.end();
    }
  }

  private drawRuns(
    pass: GpuRenderPassEncoder,
    runs: readonly LoweredRun[],
    pipelines: RunPipelines,
    buffers: RunBuffers,
  ): void {
    for (const run of runs) {
      if (run.kind === 'triangle') {
        if (!buffers.triangles) continue;
        pass.setPipeline(pipelines.triangle);
        pass.setVertexBuffer(0, buffers.triangles);
        pass.draw(3, run.instanceCount, 0, run.firstInstance);
        continue;
      }
      if (run.kind === 'shader') {
        const backdrop = this.slots[run.backdrop ?? WHITE_TEXTURE];
        const content = this.slots[this.layerOfRun.get(run)?.slot ?? WHITE_TEXTURE];
        if (!buffers.shapes || !buffers.shaderParams || !backdrop || !content) continue;
        pass.setPipeline(this.shaderPipeline(pipelines, run.shader.code));
        pass.setBindGroup(1, buffers.shaderParams, [run.shaderIndex * SHADER_PARAM_FLOATS * 4]);
        pass.setBindGroup(2, backdrop.bindGroup);
        pass.setBindGroup(3, content.bindGroup);
        pass.setVertexBuffer(0, buffers.shapes);
        pass.draw(6, run.instanceCount, 0, run.firstInstance);
        continue;
      }
      const slot = this.slots[run.texture];
      if (run.kind === 'paint') {
        if (!buffers.paints || !slot) continue;
        pass.setPipeline(pipelines.paint);
        pass.setBindGroup(1, slot.bindGroup);
        pass.setVertexBuffer(0, buffers.paints);
        pass.draw(3, run.instanceCount, 0, run.firstInstance);
        continue;
      }
      if (!buffers.shapes || !slot) continue;
      pass.setPipeline(pipelines.shape);
      pass.setBindGroup(1, slot.bindGroup);
      pass.setVertexBuffer(0, buffers.shapes);
      pass.draw(6, run.instanceCount, 0, run.firstInstance);
    }
  }

  /** Draws the commands of the last `submitGuiCommands` in a render pass of its own. */
  render(options: GpuGuiRenderOptions = {}): void {
    beginSpan(DRAW_SPAN);
    // A texture may have been replaced since the commands were submitted
    this.rebindReplacedTextures();
    this.renderCount += 1;
    this.layerOfRun.clear();
    const { gpu, viewport } = this;
    gpu.writeBuffer(
      this.frameBuffer,
      new Float32Array([viewport.width, viewport.height, this.srgbTarget ? 1 : 0, 0, 0, 0, viewport.width, viewport.height]),
    );
    const shapes = this.scratch.shapes.view;
    const triangles = this.scratch.triangles.view;
    const paints = this.scratch.paints.view;
    const buffers: RunBuffers = {
      shapes: shapes.length > 0 ? this.shapeBuffer.upload(shapes) : null,
      triangles: triangles.length > 0 ? this.triangleBuffer.upload(triangles) : null,
      paints: paints.length > 0 ? this.paintBuffer.upload(paints) : null,
      shaderParams: this.uploadShaderParams(),
    };

    const encoder = gpu.createCommandEncoder();
    this.blurBackdrops(encoder);
    this.drawLayers(encoder, this.runs, buffers);
    const pass = encoder.beginRenderPass({
      label: 'gui',
      colorAttachments: [
        {
          texture: options.target ?? gpu.getCurrentTexture(),
          loadOp: options.clear ? 'clear' : 'load',
          storeOp: 'store',
          clearValue: options.clear,
        },
      ],
    });
    pass.setBindGroup(0, this.frameBindGroup);
    this.drawRuns(pass, this.runs, this.targetPipelines, buffers);
    pass.end();
    gpu.submit([encoder.finish()]);
    this.dropUnusedLayers();
    endSpan(DRAW_SPAN);
  }

  destroy(): void {
    this.destroyed = true;
    for (const image of this.imageFiles.values()) if (image) this.gpu.destroyTexture(image.texture);
    for (const painted of this.paintedImages) painted.destroy();
    if (this.painted) {
      this.painted.instances.destroy();
      this.gpu.destroyBuffer(this.painted.frameBuffer);
      this.gpu.destroyBindGroup(this.painted.frameBindGroup);
    }
    for (const [blur, entry] of this.backdropBlurs) this.destroyBackdropBlur(blur, entry);
    for (const layer of this.layers) this.destroyLayer(layer);
    for (let id = 0; id < this.slots.length; id++) this.removeSlot(id);
    this.shapeBuffer.destroy();
    this.triangleBuffer.destroy();
    this.paintBuffer.destroy();
    this.shaderParamsBuffer.destroy();
    if (this.shaderParamsGroup) this.gpu.destroyBindGroup(this.shaderParamsGroup.group);
    this.gpu.destroyBuffer(this.frameBuffer);
    this.gpu.destroyBindGroup(this.frameBindGroup);
    this.gpu.destroySampler(this.sampler);
  }
}
