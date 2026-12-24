/**
 * `GuiPanel3D` puts a GUI on a flat panel in a `Scene3D`: the GUI is rendered into a texture that
 * a plane mesh shows, and screen points are mapped back onto the panel for pointer input.
 */

import { GpuTextureUsage, type GpuDevice, type GpuTextureHandle } from '@periberri/hal';
import {
  Material3D,
  MeshNode3D,
  Texture3D,
  planeGeometry3D,
  screenPointOnNodePlane3D,
  type PerspectiveCamera3D,
} from '@periberri/render';
import { GuiRoot, type GuiRootOptions } from '../reconciler.ts';
import { GpuGuiRenderer } from './gpuGuiRenderer.ts';

const PANEL_FORMAT = 'rgba8unorm';

export interface GuiPanel3DOptions {
  /** Size of the GUI viewport in layout units. */
  readonly width: number;
  readonly height: number;
  /** Height of the panel in world units. Its width follows the aspect ratio of the viewport. */
  readonly worldHeight: number;
  /** Texels per layout unit. Defaults to 2. */
  readonly pixelRatio?: number;
  readonly root: Omit<GuiRootOptions, 'viewportWidth' | 'viewportHeight' | 'renderTarget'>;
}

export class GuiPanel3D {
  /** Mount the GUI here, and send it the pointer positions `pointAt` returns. */
  readonly root: GuiRoot;
  /** The panel. Add it to the scene and move it like any other node. It faces +Z. */
  readonly node: MeshNode3D;

  private readonly gpu: GpuDevice;
  private readonly renderer: GpuGuiRenderer;
  private readonly texture: GpuTextureHandle;
  private readonly width: number;
  private readonly height: number;
  private readonly worldWidth: number;
  private readonly worldHeight: number;

  constructor(gpu: GpuDevice, options: GuiPanel3DOptions) {
    const pixelRatio = options.pixelRatio ?? 2;
    this.gpu = gpu;
    this.width = options.width;
    this.height = options.height;
    this.worldHeight = options.worldHeight;
    this.worldWidth = (options.worldHeight * options.width) / options.height;

    const textureWidth = Math.max(1, Math.round(options.width * pixelRatio));
    const textureHeight = Math.max(1, Math.round(options.height * pixelRatio));
    this.texture = gpu.createTexture({
      label: 'gui-panel-3d',
      width: textureWidth,
      height: textureHeight,
      format: PANEL_FORMAT,
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.RENDER_ATTACHMENT,
    });
    this.renderer = new GpuGuiRenderer(gpu, { format: PANEL_FORMAT, pixelRatio });
    this.root = new GuiRoot({
      ...options.root,
      viewportWidth: options.width,
      viewportHeight: options.height,
      renderTarget: this.renderer,
      onScreen: false,
    });

    const map = new Texture3D(
      { kind: 'gpu', texture: this.texture, width: textureWidth, height: textureHeight },
      // The first row of the texture is the top of the GUI, and v = 1 is the top of the plane.
      { wrapRepeat: false, repeat: [1, -1], offset: [0, 1] },
    );
    this.node = new MeshNode3D(
      planeGeometry3D(this.worldWidth, this.worldHeight),
      new Material3D({ kind: 'basic', map, transparent: true, premultipliedAlpha: true }),
    );
  }

  /** Lays out the GUI and redraws the texture. Call it before the scene is drawn. */
  render(dt = 0): void {
    this.root.render(dt);
    this.renderer.render({ target: this.texture, clear: { r: 0, g: 0, b: 0, a: 0 } });
  }

  /**
   * Maps a point of the screen to GUI coordinates, or null when it is off the panel. `ndcX` and
   * `ndcY` run from -1 to 1 with +y up. The matrices of the camera and the panel must be up to date.
   */
  pointAt(camera: PerspectiveCamera3D, ndcX: number, ndcY: number): { x: number; y: number } | null {
    const local = screenPointOnNodePlane3D(camera, this.node, ndcX, ndcY);
    if (!local) return null;
    const x = (local[0] / this.worldWidth + 0.5) * this.width;
    const y = (0.5 - local[1] / this.worldHeight) * this.height;
    return x >= 0 && x <= this.width && y >= 0 && y <= this.height ? { x, y } : null;
  }

  destroy(): void {
    this.root.unmount();
    this.renderer.destroy();
    this.gpu.destroyTexture(this.texture);
  }
}
