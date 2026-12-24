/** @jsxImportSource @periberri/gui */
/**
 * The title bar of a native game on a desktop, which the game draws itself. `stageNativeProject.mjs` puts it into every
 * such build. The window moves and its buttons work in `native/periberri-wgpu`, which is told here where they are.
 */

import { WorldStore, type GamePlatformHooks } from '@periberri/core';
import { Box, GpuGuiRenderer, GuiRoot, type GuiFont } from '@periberri/gui';
import { GpuTextureUsage, type GpuDevice, type GpuTextureHandle, type HalBundle } from '@periberri/hal';
import type { NativeFfiBindings } from '@periberri/hal/native';
import { TITLE_FONT_SIZE, TITLE_FONT_WEIGHT, TitleBar } from './TitleBar.tsx';
import { followShader } from './titleBarShaders.ts';
import { LOOKS, placeButtons, placeTitle, type PlacedTitle, type TitleBarLook, type WindowButton } from './titleBarLayout.ts';

export interface GameTitleBarOptions {
  readonly system: 'macos' | 'windows' | 'linux';
  /** Whether the title bar is over the picture of the game, or has the top of the window to itself. */
  readonly isImmersive: boolean;
  /** Pixels of the icon as RGBA, or null for a game without one. */
  readonly icon: { readonly width: number; readonly height: number; readonly data: Uint8Array } | null;
}

type TitleBarBindings = Pick<
  NativeFfiBindings,
  'periberri_window_set_title_bar' | 'periberri_window_title_bar' | 'periberri_gpu_draw_over_window'
>;

const FADE_MS = 160;
const ICON_TEXTURE = 'title-bar-icon';
const COLOR_TEXTURE = 'title-bar-color';
/** Height at the top of the game that a title bar beside it takes its color from, in layout units. */
const COLOR_DEPTH = 24;
/** The color is within a third of the new one after this time. */
const COLOR_FOLLOW_MS = 250;
const TITLE_FONT: GuiFont = {
  family: 'system-ui',
  size: TITLE_FONT_SIZE,
  weight: TITLE_FONT_WEIGHT,
  style: 'normal',
  letterSpacing: 0,
  tabularNums: false,
};
/** In the order that `native/periberri-wgpu` counts them. */
const BUTTONS: readonly WindowButton[] = ['minimize', 'maximize', 'close'];

function chooseLook(system: GameTitleBarOptions['system']): TitleBarLook {
  if (system !== 'linux') return system;
  return /gnome/i.test(process.env['XDG_CURRENT_DESKTOP'] ?? '') ? 'gnome' : 'other';
}

/** Height that `createNativeHal` has to keep free for the title bar, in layout units. macOS puts its own in place of it. */
export function titleBarInset({ system, isImmersive }: Pick<GameTitleBarOptions, 'system' | 'isImmersive'>): number {
  return isImmersive ? 0 : LOOKS[chooseLook(system)].height;
}

const asBytes = ({ buffer, byteOffset, byteLength }: Float64Array): Uint8Array => new Uint8Array(buffer, byteOffset, byteLength);

class GameTitleBar implements GamePlatformHooks {
  private readonly look: TitleBarLook;
  /** Has a store of its own, so that the state of the game holds nothing of the title bar. */
  private readonly gui = new GuiRoot({ store: new WorldStore() });
  private renderer: GpuGuiRenderer | null = null;
  private pixelRatio = 0;
  /** The window as the game left it. Its size is in pixels. */
  private backdrop: { texture: GpuTextureHandle; width: number; height: number } | null = null;
  private iconTexture: GpuTextureHandle | null = null;
  /**
   * Width and height of the window, the button under the pointer, whether it is maximized, whether it is fullscreen, and
   * the height that the system gives a title bar, or 0.
   */
  private readonly state = new Float64Array(6);
  /** See `TitleBarProps`. */
  private readonly params = new Float32Array(8);
  /** The color at the top of the game, for a title bar that has a space of its own. */
  private color: FollowedColor | null = null;
  private place: PlacedTitle | null = null;
  private width = 0;
  private height: number;
  private hovered: WindowButton | null = null;
  private isMaximized = false;
  /** What the window and the GUI were told last. */
  private toldArea = '';
  private drawnState = '';
  private drawnAt = performance.now();

  constructor(
    private readonly hal: HalBundle,
    private readonly ffi: TitleBarBindings,
    private readonly options: GameTitleBarOptions,
    /** What else draws over the game. The title bar goes on top of it. */
    private readonly inner: GamePlatformHooks | null,
  ) {
    this.look = chooseLook(options.system);
    this.height = LOOKS[this.look].height;
    this.params[0] = options.isImmersive ? 0 : 1;
    this.gui.mount(<Bar bar={() => this.describe()} />);
  }

  pumpCallbacks(): void {
    this.inner?.pumpCallbacks();
  }

  requiresContinuousPresent(): boolean {
    return this.inner ? this.inner.requiresContinuousPresent() : this.hal.window.continuousPresent;
  }

  shouldMaskInput(): boolean {
    return this.inner ? this.inner.shouldMaskInput() : this.hal.input.isMasked();
  }

  drawOverlay(): void {
    this.inner?.drawOverlay?.();
    this.ffi.periberri_window_title_bar(asBytes(this.state));
    const width = this.state[0]!;
    const height = this.state[1]!;
    const hovered = this.state[2]!;
    const maximized = this.state[3]!;
    const isFullscreen = this.state[4] !== 0;
    // The buttons that the system draws are in the middle of that height.
    this.height = this.state[5] || LOOKS[this.look].height;
    // A player who aims with the mouse has no pointer to press the buttons with.
    const isShown = !isFullscreen && !(this.options.isImmersive && this.hal.input.pointerLocked);
    this.tellWindow(isShown, width);
    const now = performance.now();
    const elapsed = now - this.drawnAt;
    this.drawnAt = now;
    this.fade(isShown, isFullscreen ? Number.POSITIVE_INFINITY : elapsed);
    if (this.params[0] === 0) return;

    this.width = width;
    this.hovered = BUTTONS[hovered - 1] ?? null;
    this.isMaximized = maximized !== 0;
    this.prepare(width, height);
    const area = this.findArea(width, height);
    this.params.set(area, 4);
    const title = this.hal.window.getTitle();
    const drawn = [width, title, hovered, maximized, this.params[0], this.pixelRatio].join('\0');
    if (drawn !== this.drawnState) {
      this.drawnState = drawn;
      this.place = placeTitle(this.look, width, title, this.options.icon !== null, (text) => this.renderer!.measureText(text, TITLE_FONT));
      this.gui.markDirty();
    }
    if (this.ffi.periberri_gpu_draw_over_window(this.backdrop!.texture) !== 1) return;
    this.color?.follow(area.map((length, i) => length / (i % 2 === 0 ? width : height)), elapsed);
    this.gui.setViewport(width, height);
    this.gui.render();
    this.renderer!.render();
  }

  describe() {
    return {
      look: this.look,
      width: this.width,
      height: this.height,
      params: this.params,
      title: this.place,
      icon: this.options.icon ? ICON_TEXTURE : null,
      hovered: this.hovered,
      isMaximized: this.isMaximized,
      fill: this.options.isImmersive ? null : COLOR_TEXTURE,
    };
  }

  private tellWindow(isShown: boolean, width: number): void {
    const { height, look } = this;
    const { buttonWidth } = LOOKS[look];
    const placed = placeButtons(look, width);
    const edges = BUTTONS.flatMap((button) => {
      const x = placed.find((other) => other.button === button)?.x;
      return x === undefined ? [0, 0] : [x, x + buttonWidth];
    });
    const area = [isShown, height, ...edges].join();
    if (area === this.toldArea) return;
    this.toldArea = area;
    this.ffi.periberri_window_set_title_bar(isShown ? 1 : 0, asBytes(new Float64Array([height, ...edges])));
  }

  /** The part of the window that the title bar takes its color from: what is under it, or the top of the game below it. */
  private findArea(width: number, height: number): number[] {
    if (this.options.isImmersive) return [0, 0, width, this.height];
    const { window } = this.hal;
    const top = this.height + (height - this.height - window.height) / 2;
    return [(width - window.width) / 2, top, window.width, Math.min(COLOR_DEPTH, window.height)];
  }

  private fade(isShown: boolean, elapsed: number): void {
    const step = Math.min(1, elapsed / FADE_MS);
    this.params[0] = Math.max(0, Math.min(1, this.params[0]! + (isShown ? step : -step)));
  }

  /** Makes what depends on the size of the window and on its pixel ratio. */
  private prepare(width: number, height: number): void {
    const { gpu, window } = this.hal;
    const [pixelWidth, pixelHeight] = [Math.max(1, Math.round(width * window.dpr)), Math.max(1, Math.round(height * window.dpr))];
    if (this.pixelRatio !== window.dpr) {
      this.renderer?.destroy();
      this.renderer = new GpuGuiRenderer(gpu, { pixelRatio: window.dpr });
      this.gui.setRenderTarget(this.renderer);
      this.pixelRatio = window.dpr;
      const { icon } = this.options;
      if (icon) {
        this.iconTexture ??= this.createIconTexture(icon);
        this.renderer.registerTexture(ICON_TEXTURE, { texture: this.iconTexture, width: icon.width, height: icon.height });
      }
      if (!this.options.isImmersive) {
        this.color ??= new FollowedColor(gpu);
        this.renderer.registerTexture(COLOR_TEXTURE, this.color.image);
      }
      if (this.backdrop) this.renderer.setBackdrop(this.backdrop);
    }
    if (this.backdrop?.width === pixelWidth && this.backdrop.height === pixelHeight) return;
    const old = this.backdrop;
    const texture = gpu.createTexture({
      label: 'title-bar-backdrop',
      width: pixelWidth,
      height: pixelHeight,
      format: gpu.preferredFormat,
      usage: GpuTextureUsage.COPY_DST | GpuTextureUsage.TEXTURE_BINDING,
    });
    this.backdrop = { texture, width: pixelWidth, height: pixelHeight };
    this.renderer!.setBackdrop(this.backdrop);
    this.color?.setPicture(this.backdrop);
    this.gui.markDirty();
    if (old) gpu.destroyTexture(old.texture);
  }

  private createIconTexture({ width, height, data }: NonNullable<GameTitleBarOptions['icon']>): GpuTextureHandle {
    const texture = this.hal.gpu.createTexture({
      label: ICON_TEXTURE,
      width,
      height,
      format: 'rgba8unorm',
      usage: GpuTextureUsage.COPY_DST | GpuTextureUsage.TEXTURE_BINDING,
    });
    this.hal.gpu.writeTexture(texture, data, width, height);
    return texture;
  }
}

/** Keeps the average color of a part of the picture in a texture of one pixel, which follows changes of it slowly. */
class FollowedColor {
  readonly image: { readonly texture: GpuTextureHandle; readonly width: number; readonly height: number };
  private readonly renderer: GpuGuiRenderer;
  private readonly gui = new GuiRoot({ store: new WorldStore() });
  private readonly params = new Float32Array(8);
  private hasColor = false;

  constructor(gpu: GpuDevice) {
    // Steps of 8 bits are too large for the small part of the new color that each frame adds.
    const format = 'rgba16float';
    const usage = GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.TEXTURE_BINDING;
    this.image = { texture: gpu.createTexture({ label: COLOR_TEXTURE, width: 1, height: 1, format, usage }), width: 1, height: 1 };
    this.renderer = new GpuGuiRenderer(gpu, { format, pixelRatio: 1 });
    this.gui.setRenderTarget(this.renderer);
    this.gui.setViewport(1, 1);
    this.gui.mount(<Box style={{ width: 1, height: 1, shader: followShader(this.params) }} />);
  }

  setPicture(picture: { readonly texture: GpuTextureHandle; readonly width: number; readonly height: number }): void {
    this.renderer.setBackdrop(picture);
    this.gui.markDirty();
  }

  /** `area` is a corner and a size, from 0 to 1 of the picture. */
  follow(area: readonly number[], elapsed: number): void {
    this.params[0] = this.hasColor ? 1 - Math.exp(-elapsed / COLOR_FOLLOW_MS) : 1;
    this.params.set(area, 4);
    this.hasColor = true;
    this.gui.render();
    this.renderer.render({ target: this.image.texture });
  }
}

function Bar({ bar }: { readonly bar: () => ReturnType<GameTitleBar['describe']> }) {
  return <TitleBar {...bar()} />;
}

/** Makes the title bar of the game on `hal`. Pass it to `game.run` as its platform, in place of `inner`. */
export function createGameTitleBar(
  hal: HalBundle,
  ffi: TitleBarBindings,
  options: GameTitleBarOptions,
  inner: GamePlatformHooks | null = null,
): GamePlatformHooks {
  return new GameTitleBar(hal, ffi, options, inner);
}
