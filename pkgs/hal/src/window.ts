/**
 * Window / Surface HAL abstraction + HeadlessWindowSurface.
 */

export interface WindowSize {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export type FrameCallback = (timestampMs: number) => void;

export interface WindowSurface {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  /** When true (e.g. Steam Overlay active), present every frame even if scene is static. */
  continuousPresent: boolean;
  /** When true, `startLoop` keeps its loop going while nobody can see the surface, as a game that serves other players needs. */
  runInBackground: boolean;

  setTitle(title: string): void;
  getTitle(): string;
  setFullscreen(fullscreen: boolean): void;
  isFullscreen(): boolean;
  onResize(cb: (size: WindowSize) => void): () => void;
  requestFrame(cb: FrameCallback): number;
  cancelFrame(id: number): void;
  startLoop(cb: FrameCallback): () => void;
  destroy(): void;
}

export class HeadlessWindowSurface implements WindowSurface {
  width: number;
  height: number;
  dpr: number;
  continuousPresent = false;
  runInBackground = false;
  private title: string;
  private fullscreen = false;
  private readonly resizeListeners = new Set<(size: WindowSize) => void>();
  private readonly pendingFrames = new Map<number, FrameCallback>();
  private nextFrameId = 1;
  private loopCb: FrameCallback | null = null;

  constructor(width = 1280, height = 720, dpr = 1, title = 'PeriBerri') {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.title = title;
  }

  setTitle(title: string): void {
    this.title = title;
  }

  getTitle(): string {
    return this.title;
  }

  setFullscreen(fullscreen: boolean): void {
    this.fullscreen = fullscreen;
  }

  isFullscreen(): boolean {
    return this.fullscreen;
  }

  onResize(cb: (size: WindowSize) => void): () => void {
    this.resizeListeners.add(cb);
    return () => {
      this.resizeListeners.delete(cb);
    };
  }

  simulateResize(width: number, height: number, dpr = this.dpr): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    const size: WindowSize = { width, height, dpr };
    for (const cb of this.resizeListeners) {
      cb(size);
    }
  }

  requestFrame(cb: FrameCallback): number {
    const id = this.nextFrameId++;
    this.pendingFrames.set(id, cb);
    return id;
  }

  cancelFrame(id: number): void {
    this.pendingFrames.delete(id);
  }

  startLoop(cb: FrameCallback): () => void {
    this.loopCb = cb;
    return () => {
      if (this.loopCb === cb) {
        this.loopCb = null;
      }
    };
  }

  /** Manually drives one frame tick in tests. */
  stepFrame(timestampMs: number): void {
    if (this.pendingFrames.size > 0) {
      const batch = Array.from(this.pendingFrames.values());
      this.pendingFrames.clear();
      for (let i = 0; i < batch.length; i++) {
        batch[i]!(timestampMs);
      }
    }
    if (this.loopCb !== null) {
      this.loopCb(timestampMs);
    }
  }

  destroy(): void {
    this.resizeListeners.clear();
    this.pendingFrames.clear();
    this.loopCb = null;
  }
}
