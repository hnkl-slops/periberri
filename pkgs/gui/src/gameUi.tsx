import type { GameApp, MountedScene } from '@periberri/core';
import type { HalBundle } from '@periberri/hal';
import { GpuGuiRenderer, type GpuGuiRenderOptions } from './gpu/gpuGuiRenderer.ts';
import type { UiTexts } from './hooks.ts';
import { GuiRoot } from './reconciler.ts';
import { SceneUi, type UiLayer } from './sceneUi.tsx';
import type { GuiChild } from './types.ts';

export interface GameUiOptions {
  /** The UI layers that need something of the game, by the name that scenes give them. */
  readonly components?: Readonly<Record<string, UiLayer>>;
  /** What `useUiTexts` gives to the layers. Call `root.markDirty()` once they are loaded or changed. */
  readonly texts?: UiTexts;
  /** What is drawn in every scene, behind the layers. */
  readonly children?: GuiChild;
  /**
   * The least size the UI is laid out in. It is scaled to fill the window, and a window of another shape shows more on
   * two sides. Without it, the UI is laid out in the pixels of the window.
   */
  readonly viewSize?: { readonly width: number; readonly height: number };
}

/** The UI of a game: draws the layers of the open scene over the picture, and hands them the pointer and what is typed. */
export class GameUi {
  readonly root: GuiRoot;
  private readonly app: GameApp;
  private readonly hal: HalBundle;
  private readonly renderer: GpuGuiRenderer;
  private readonly viewSize: GameUiOptions['viewSize'];
  private scene: MountedScene | null = null;

  /** Make it in `onInit`. */
  constructor(app: GameApp, { components, texts, children, viewSize }: GameUiOptions = {}) {
    const { hal, store, procedures, actions, textTags } = app;
    if (!hal) throw new Error('GameUi needs a running game. Make it in onInit.');
    this.app = app;
    this.hal = hal;
    this.viewSize = viewSize;
    this.renderer = new GpuGuiRenderer(hal.gpu);
    this.root = new GuiRoot({ store, procedures, textTags, actionMap: actions, renderTarget: this.renderer });
    const Screen = () => (
      <>
        {children}
        <SceneUi layers={app.scene?.ui ?? []} components={components} texts={texts} />
      </>
    );
    this.root.mount(<Screen />);
  }

  /** Reads the pointer and draws. Call it once in `onRender`, after the picture of the game. */
  render(frameDt: number, options?: GpuGuiRenderOptions): void {
    const { root, hal, viewSize } = this;
    const { input, window } = hal;
    const scale = viewSize ? Math.min(window.width / viewSize.width, window.height / viewSize.height) : 1;
    for (const event of input.getFrameEvents()) {
      if (event.type === 'mouseDown') root.pointerDown(event.x / scale, event.y / scale, event.button);
      if (event.type === 'mouseUp') root.pointerUp(event.x / scale, event.y / scale, event.button);
    }
    const [x, y] = [input.mouseX / scale, input.mouseY / scale];
    root.pointerMove(x, y);
    if (input.wheelDeltaY !== 0) root.pointerWheel(x, y, input.wheelDeltaY);
    root.readTextInput(input, scale);

    if (this.scene !== this.app.scene) {
      this.scene = this.app.scene;
      root.markDirty();
    }
    root.setViewport(window.width / scale, window.height / scale);
    root.render(frameDt);
    this.renderer.render(options);
  }
}
