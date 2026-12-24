/** @jsxImportSource @periberri/gui */
/**
 * The devtools of Run Native, which F12 opens over the lower part of the running game. They show how long its frames
 * take, its log and its `app.store`, pause it, and record a trace. `stageNativeProject.mjs` puts them into previews only,
 * not into built games.
 */

import { WorldStore, type GameApp, type GamePlatformHooks } from '@periberri/core';
import { GuiRoot } from '@periberri/gui';
import { isTracing, startTrace, stopTrace, watchSpans, type HalBundle, type KeyCode } from '@periberri/hal';
import { DevtoolsPanel } from './DevtoolsPanel.tsx';
import { LogHistory, type LogPaths } from './logHistory.ts';
import { choosePalette } from './look.ts';
import { BAR_HEIGHT, PanelState } from './panelState.ts';
import { PanelPicture } from './panelPicture.tsx';
import { saveTrace } from './traceFile.ts';
import { RecordedTrace } from './traceModel.ts';

const TOGGLE_KEY = 'F12';
const COPY_KEY = 'KeyC';
const COPY_MODIFIERS: readonly KeyCode[] = process.platform === 'darwin' ? ['MetaLeft', 'MetaRight'] : ['ControlLeft', 'ControlRight'];
/** Text that changes in every frame could not be read, and each change is laid out and rasterized again. */
const REFRESH_INTERVAL_MS = 100;
/**
 * A refresh rests this many times as long as it took. In a slow game each frame would be due for a refresh otherwise,
 * which would make it slower still.
 */
const REST_PER_REFRESH = 50;

class Devtools implements GamePlatformHooks {
  private isVisible = false;
  /** Has a store of its own, so that the state of the game holds nothing of the devtools. */
  private readonly gui = new GuiRoot({ store: new WorldStore() });
  private picture: PanelPicture | null = null;
  /** Whether the user has done something since the picture was painted. */
  private hasChanged = false;
  private hoveredId: string | null = null;
  private readonly state: PanelState;
  private refreshAt = Number.NEGATIVE_INFINITY;
  private recordingSince = 0;

  constructor(
    private readonly game: GameApp,
    private readonly hal: HalBundle,
    logPaths: LogPaths,
    private readonly traceDir: string,
  ) {
    this.state = new PanelState(game, new LogHistory(logPaths), choosePalette(), () => {
      this.hasChanged = true;
    });
    this.gui.mount(
      <DevtoolsPanel
        state={this.state}
        getWindow={() => hal.window}
        onStep={() => this.stepOneTick()}
        getRecordedSeconds={() => (isTracing() ? (performance.now() - this.recordingSince) / 1000 : null)}
        onToggleRecording={() => this.toggleRecording()}
      />,
    );
  }

  pumpCallbacks(): void {
    // There is no SDK to pump.
  }

  requiresContinuousPresent(): boolean {
    return false;
  }

  /** The game keeps its input until the mouse is over the panel, so it can be played with the devtools open. */
  shouldMaskInput(): boolean {
    const { input } = this.hal;
    if (!this.isVisible || input.pointerLocked) return false;
    const isDragging = this.gui.getPressedId() !== null;
    return isDragging || input.mouseY >= this.panelTop();
  }

  drawOverlay(): void {
    this.handleInput();
    if (!this.isVisible) return;
    this.state.frames.update();
    const { window, gpu } = this.hal;
    const now = performance.now();
    const isRefresh = now >= this.refreshAt;
    if (isRefresh) this.state.log.update();
    this.picture ??= new PanelPicture(gpu, this.gui);
    if (isRefresh || this.hasChanged || this.picture.isOutdated) {
      this.hasChanged = false;
      this.gui.markDirty();
      this.gui.setViewport(window.width, window.height);
      this.picture.paint();
    }
    if (isRefresh) this.refreshAt = now + Math.max(REFRESH_INTERVAL_MS, (performance.now() - now) * REST_PER_REFRESH);
    this.picture.draw(window.width, window.height, this.panelTop());
  }

  private panelTop(): number {
    const { height } = this.hal.window;
    return height - BAR_HEIGHT - this.state.bodyHeightIn(height);
  }

  private handleInput(): void {
    const { input } = this.hal;
    const isOverPanel = input.isMasked();
    // The mask is for the game, which is done with this frame.
    input.setMasked(false);
    const events = input.getFrameEvents();
    const isCopying = COPY_MODIFIERS.some((code) => input.isKeyDown(code));
    input.setMasked(isOverPanel);

    for (const event of events) {
      if (event.type === 'keyDown' && event.code === TOGGLE_KEY && !event.repeat) this.toggle();
      if (event.type === 'keyDown' && event.code === COPY_KEY && isCopying && isOverPanel) this.state.copySelectedEntry();
      if (event.type === 'mouseDown' && isOverPanel) {
        this.gui.pointerDown(event.x, event.y, event.button);
        this.hasChanged = true;
      }
      if (event.type === 'mouseUp') {
        this.gui.pointerUp(event.x, event.y, event.button);
        this.hasChanged = true;
      }
    }
    if (!this.isVisible) return;
    const hoveredId = this.gui.pointerMove(input.mouseX, input.mouseY);
    if (hoveredId !== this.hoveredId) {
      this.hoveredId = hoveredId;
      this.hasChanged = true;
    }
    if (isOverPanel && input.wheelDeltaY !== 0) {
      this.gui.pointerWheel(input.mouseX, input.mouseY, input.wheelDeltaY);
      this.hasChanged = true;
    }
  }

  private toggle(): void {
    this.isVisible = !this.isVisible;
    watchSpans(this.isVisible);
    if (!this.isVisible) return;
    this.hal.input.exitPointerLock();
    this.refreshAt = Number.NEGATIVE_INFINITY;
    // A trace has kept the spans coming since the devtools were hidden.
    if (!isTracing()) this.state.frames.restart();
  }

  /** Runs one tick before the next frame, because the current one is still being drawn. */
  private stepOneTick(): void {
    this.hal.window.requestFrame(() => {
      this.game.stepFrame(this.game.loop.fixedDt, this.hal, this);
    });
  }

  private toggleRecording(): void {
    if (!isTracing()) {
      this.recordingSince = performance.now();
      startTrace('Game');
      return;
    }
    stopTrace()
      .then((tracks) => {
        const file = saveTrace(this.traceDir, tracks);
        console.log(`Saved a trace to ${file}. https://ui.perfetto.dev opens it too.`);
        this.state.showTrace(new RecordedTrace(tracks, this.state.budget, file));
      })
      .catch((error: unknown) => console.error('Could not save the trace:', error));
  }
}

/** Makes the devtools of `game`, which save traces in `traceDir`. Pass them to `game.run` as its platform. */
export function createDevtools(game: GameApp, hal: HalBundle, logPaths: LogPaths, traceDir: string): GamePlatformHooks {
  return new Devtools(game, hal, logPaths, traceDir);
}
