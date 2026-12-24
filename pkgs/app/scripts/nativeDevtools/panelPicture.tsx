/** @jsxImportSource @periberri/gui */
import { WorldStore } from '@periberri/core';
import { Box, GpuGuiRenderer, GuiRoot } from '@periberri/gui';
import { GpuTextureUsage, type GpuDevice, type GpuTextureHandle } from '@periberri/hal';

/** Of the upper corners of the panel. */
const RADIUS = 18;
const COPY = /* wgsl */ `
fn shade(input: GuiShaderInput) -> vec4f {
  return guiBackdrop(input.position);
}
`;

/**
 * Keeps the last picture of a GUI, so that a frame in which nothing has changed only has to draw one box.
 * The GUI covers the lower part of the window without any gaps, and the box rounds its upper corners.
 */
export class PanelPicture {
  private readonly painter: GpuGuiRenderer;
  private readonly copier: GpuGuiRenderer;
  private readonly copy = new GuiRoot({ store: new WorldStore() });
  private texture: GpuTextureHandle | null = null;
  private textureWidth = 0;
  private textureHeight = 0;
  private shownArea = '';

  constructor(
    private readonly gpu: GpuDevice,
    private readonly gui: GuiRoot,
  ) {
    this.painter = new GpuGuiRenderer(gpu);
    this.copier = new GpuGuiRenderer(gpu);
    gui.setRenderTarget(this.painter);
    this.copy.setRenderTarget(this.copier);
  }

  /** Whether the window has another size than the picture. */
  get isOutdated(): boolean {
    return this.gpu.width !== this.textureWidth || this.gpu.height !== this.textureHeight;
  }

  /** Paints the GUI as it is now. */
  paint(): void {
    if (this.isOutdated) this.resize();
    this.gui.render();
    this.painter.render({ target: this.texture!, clear: { r: 0, g: 0, b: 0, a: 0 } });
  }

  private resize(): void {
    const { width, height, preferredFormat } = this.gpu;
    if (this.texture) this.gpu.destroyTexture(this.texture);
    this.texture = this.gpu.createTexture({
      label: 'devtools',
      width,
      height,
      format: preferredFormat,
      usage: GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.TEXTURE_BINDING,
    });
    this.textureWidth = width;
    this.textureHeight = height;
    this.copier.setBackdrop({ texture: this.texture, width, height });
    this.shownArea = '';
  }

  /** Draws the picture from `top` on over the frame, in a window of `width` x `height` layout units. */
  draw(width: number, height: number, top: number): void {
    const area = [width, height, top].join();
    if (area !== this.shownArea) {
      this.shownArea = area;
      this.copy.setViewport(width, height);
      // The lower corners are outside of the window.
      const boxHeight = height - top + RADIUS;
      this.copy.mount(
        <Box style={{ position: 'absolute', left: 0, top, width, height: boxHeight, borderRadius: RADIUS, shader: { code: COPY } }} />,
      );
      this.copy.render();
    }
    this.copier.render();
  }
}
