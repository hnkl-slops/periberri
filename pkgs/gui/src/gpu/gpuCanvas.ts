import type { HalBundle, WindowSurface } from '@periberri/hal';
import type { GuiPainter } from '../painter.ts';
import { GpuGuiRenderer } from './gpuGuiRenderer.ts';

const BLACK = { r: 0, g: 0, b: 0, a: 1 };

/**
 * A canvas that covers the window, for games that draw shapes, text and pictures by themselves.
 * It has the calls of Canvas 2D and draws through the `GpuDevice`, so it is the same in browsers and native windows.
 */
export class GpuCanvas {
  private readonly window: WindowSurface;
  private readonly renderer: GpuGuiRenderer;

  constructor({ gpu, window }: Pick<HalBundle, 'gpu' | 'window'>) {
    this.window = window;
    this.renderer = new GpuGuiRenderer(gpu);
  }

  /** Draws one frame on black. `width` and `height` are those of the window, in the units the painter uses. */
  draw(paint: (ctx: GuiPainter, width: number, height: number) => void): void {
    const { width, height } = this.window;
    this.renderer.submitGuiCommands(
      [{ kind: 'surface', x: 0, y: 0, width, height, borderRadius: 0, onPaint: paint, opacity: 1, zIndex: 0 }],
      width,
      height,
    );
    this.renderer.render({ clear: BLACK });
  }

  destroy(): void {
    this.renderer.destroy();
  }
}
