/**
 * The HAL a game gets when it runs in a dedicated worker that `hostWorkerGame` started.
 * It draws to the canvas the main thread handed over and asks the main thread for what a worker has no access to:
 * DOM input, the AudioContext, pointer lock, fullscreen, the page title and RTCPeerConnection.
 */

import type { RequestInfo } from '@periberri/fetch';
import {
  type BrowserDefaultRules,
  type FrameCallback,
  type GamepadSnapshot,
  type GpuDevice,
  type HalBundle,
  type HttpRequestInit,
  type HttpResponse,
  type InlineWorkerHandler,
  type InputDevice,
  type InputDeviceEvent,
  type TextInputField,
  type KeyCode,
  type NetTransport,
  type PeerChannel,
  type PeerConnection,
  type PeerConnectionOptions,
  type PeerSignal,
  type ReliabilityMode,
  type TouchArea,
  type TouchPoint,
  type WebSocketChannel,
  type WindowSize,
  type WindowSurface,
  type WorkerPool,
} from '../index.ts';
import { InlineWorkerPool } from '../worker.ts';
import { BACKGROUND_FRAME_MS, WebAssetStorage, WebNetTransport, createWebGpuDevice } from './index.ts';
import { WorkerAudioSink } from './workerAudio.ts';
import {
  postToHost,
  type HostToWorkerMessage,
  type WorkerGameInit,
  type WorkerGameReady,
  type WorkerInputSnapshot,
  type WorkerWindowState,
} from './workerProtocol.ts';

type HostMessageEvent = MessageEvent<HostToWorkerMessage>;

class WorkerWindowSurface implements WindowSurface {
  width: number;
  height: number;
  dpr: number;
  continuousPresent = false;
  /** Called after each frame of the loop. */
  afterFrame: (() => void) | null = null;
  private keepsRunning = false;
  private hidden: boolean;
  private fullscreen: boolean;
  private title: string;
  private readonly port: MessagePort;
  private readonly resizeListeners = new Set<(size: WindowSize) => void>();
  private readonly backgroundListeners = new Set<() => void>();

  constructor(port: MessagePort, state: WorkerWindowState, title: string) {
    this.port = port;
    this.width = state.size.width;
    this.height = state.size.height;
    this.dpr = state.size.dpr;
    this.hidden = state.hidden;
    this.fullscreen = state.fullscreen;
    this.title = title;
    port.addEventListener('message', this.receive);
  }

  private readonly receive = (e: HostMessageEvent): void => {
    if (e.data.type !== 'window') return;
    const { size, hidden, fullscreen } = e.data.window;
    this.fullscreen = fullscreen;
    if (this.hidden !== hidden) {
      this.hidden = hidden;
      for (const cb of this.backgroundListeners) cb();
    }
    if (size.width === this.width && size.height === this.height && size.dpr === this.dpr) return;
    this.width = size.width;
    this.height = size.height;
    this.dpr = size.dpr;
    for (const cb of this.resizeListeners) cb(size);
  };

  setTitle(title: string): void {
    this.title = title;
    postToHost(this.port, { type: 'setTitle', title });
  }

  getTitle(): string {
    return this.title;
  }

  /** The browser grants fullscreen only shortly after a user gesture, so call it while handling one. */
  setFullscreen(fullscreen: boolean): void {
    postToHost(this.port, { type: 'setFullscreen', fullscreen });
  }

  /** Reports what the main thread last told; it changes after `setFullscreen` once the browser has acted. */
  isFullscreen(): boolean {
    return this.fullscreen;
  }

  onResize(cb: (size: WindowSize) => void): () => void {
    this.resizeListeners.add(cb);
    return () => {
      this.resizeListeners.delete(cb);
    };
  }

  requestFrame(cb: FrameCallback): number {
    return requestAnimationFrame(cb);
  }

  cancelFrame(id: number): void {
    cancelAnimationFrame(id);
  }

  get runInBackground(): boolean {
    return this.keepsRunning;
  }

  set runInBackground(on: boolean) {
    this.keepsRunning = on;
    for (const cb of this.backgroundListeners) cb();
  }

  startLoop(cb: FrameCallback): () => void {
    let active = true;
    let rafId = 0;
    const runFrame = (ts: number): void => {
      cb(ts);
      this.afterFrame?.();
    };
    const tick = (ts: number): void => {
      if (!active) return;
      runFrame(ts);
      if (active) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    // A hidden page gets no animation frames, but the timers of a worker keep their pace.
    let timer: ReturnType<typeof setInterval> | null = null;
    const syncTimer = (): void => {
      const needed = this.keepsRunning && this.hidden;
      if (needed && timer === null) timer = setInterval(() => runFrame(performance.now()), BACKGROUND_FRAME_MS);
      if (needed || timer === null) return;
      clearInterval(timer);
      timer = null;
    };
    this.backgroundListeners.add(syncTimer);
    syncTimer();

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      this.backgroundListeners.delete(syncTimer);
      if (timer !== null) clearInterval(timer);
    };
  }

  destroy(): void {
    this.port.removeEventListener('message', this.receive);
    this.resizeListeners.clear();
    this.backgroundListeners.clear();
  }
}

/** Builds the frame from the input snapshots of the main thread, whose events also decide which keys are held. */
class WorkerInputDevice implements InputDevice {
  mouseX = 0;
  mouseY = 0;
  mouseDeltaX = 0;
  mouseDeltaY = 0;
  wheelDeltaX = 0;
  wheelDeltaY = 0;
  pointerLocked = false;

  private masked = false;
  private readonly port: MessagePort;
  private readonly keys = new Set<KeyCode>();
  private readonly mouseButtons = new Set<number>();
  private touches: readonly TouchPoint[] = [];
  private gamepads: readonly GamepadSnapshot[] = [];
  private frameEvents: InputDeviceEvent[] = [];
  /** Snapshots that arrived since the last `poll`. `endFrame` leaves them, so none is lost between the two. */
  private readonly pending: WorkerInputSnapshot[] = [];

  constructor(port: MessagePort) {
    this.port = port;
    port.addEventListener('message', this.receive);
  }

  private readonly receive = (e: HostMessageEvent): void => {
    if (e.data.type === 'input') this.pending.push(e.data.input);
  };

  isKeyDown(code: KeyCode): boolean {
    if (this.masked) return false;
    return this.keys.has(code);
  }

  getPressedKeys(): readonly KeyCode[] {
    if (this.masked) return [];
    return Array.from(this.keys);
  }

  isMouseButtonDown(button: number): boolean {
    if (this.masked) return false;
    return this.mouseButtons.has(button);
  }

  /** The browser grants the lock only shortly after a user gesture, so call it while handling one. */
  requestPointerLock(): void {
    postToHost(this.port, { type: 'requestPointerLock' });
  }

  exitPointerLock(): void {
    postToHost(this.port, { type: 'exitPointerLock' });
  }

  getGamepads(): readonly GamepadSnapshot[] {
    if (this.masked) return [];
    return this.gamepads;
  }

  getTouches(): readonly TouchPoint[] {
    if (this.masked) return [];
    return this.touches;
  }

  getFrameEvents(): readonly InputDeviceEvent[] {
    if (this.masked) return [];
    return this.frameEvents;
  }

  /** The main thread applies the rules once they reach it, so events in the next few frames may still act. */
  preventBrowserDefaults(rules: BrowserDefaultRules): void {
    postToHost(this.port, { type: 'preventBrowserDefaults', rules });
  }

  setTouchAreas(areas: readonly TouchArea[]): void {
    postToHost(this.port, { type: 'setTouchAreas', areas });
  }

  setTextInput(field: TextInputField | null): void {
    postToHost(this.port, { type: 'setTextInput', field });
  }

  setMasked(masked: boolean): void {
    this.masked = masked;
  }

  isMasked(): boolean {
    return this.masked;
  }

  poll(): void {
    for (const input of this.pending) {
      for (const event of input.events) {
        this.frameEvents.push(event);
        if (event.type === 'keyDown') this.keys.add(event.code);
        else if (event.type === 'keyUp') this.keys.delete(event.code);
        else if (event.type === 'mouseDown') this.mouseButtons.add(event.button);
        else if (event.type === 'mouseUp') this.mouseButtons.delete(event.button);
      }
      this.mouseX = input.mouseX;
      this.mouseY = input.mouseY;
      this.mouseDeltaX += input.mouseDeltaX;
      this.mouseDeltaY += input.mouseDeltaY;
      this.wheelDeltaX += input.wheelDeltaX;
      this.wheelDeltaY += input.wheelDeltaY;
      this.pointerLocked = input.pointerLocked;
      this.touches = input.touches;
      this.gamepads = input.gamepads;
    }
    this.pending.length = 0;
  }

  endFrame(): void {
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.wheelDeltaX = 0;
    this.wheelDeltaY = 0;
    this.frameEvents = [];
  }

  destroy(): void {
    this.port.removeEventListener('message', this.receive);
    this.pending.length = 0;
    this.frameEvents = [];
    this.keys.clear();
    this.mouseButtons.clear();
    this.touches = [];
    this.gamepads = [];
  }
}

/** Stands in for an RTCPeerConnection that lives on the main thread, which only passes the data across. */
class RelayedPeerConnection implements PeerConnection {
  private open = false;
  private closed = false;
  private readonly id: number;
  private readonly port: MessagePort;
  private readonly options: PeerConnectionOptions;
  private readonly forget: () => void;

  constructor(id: number, port: MessagePort, options: PeerConnectionOptions, forget: () => void) {
    this.id = id;
    this.port = port;
    this.options = options;
    this.forget = forget;
    postToHost(port, {
      type: 'connectPeer',
      id,
      iceServers: options.iceServers,
      initiator: options.initiator,
    });
  }

  handleSignal(signal: PeerSignal): void {
    if (this.closed) return;
    postToHost(this.port, { type: 'peerSignal', id: this.id, signal });
  }

  send(data: Uint8Array, channel: ReliabilityMode): void {
    if (!this.open || this.closed) return;
    const copy = data.slice();
    postToHost(this.port, { type: 'peerSend', id: this.id, data: copy, channel }, [copy.buffer]);
  }

  close(): void {
    if (this.closed) return;
    postToHost(this.port, { type: 'closePeer', id: this.id });
    this.end();
  }

  receive(message: HostToWorkerMessage): void {
    if (this.closed) return;
    if (message.type === 'peerSignal') this.options.sendSignal(message.signal);
    else if (message.type === 'peerOpen') {
      this.open = true;
      this.options.onOpen();
    } else if (message.type === 'peerMessage') this.options.onMessage(message.data, message.channel);
    else if (message.type === 'peerClosed') this.end();
  }

  private end(): void {
    this.closed = true;
    this.forget();
    this.options.onClose();
  }
}

class WorkerNetTransport implements NetTransport {
  private readonly web = new WebNetTransport();
  private readonly port: MessagePort;
  private readonly pageUrl: string;
  private readonly peers = new Map<number, RelayedPeerConnection>();
  private nextPeerId = 1;

  constructor(port: MessagePort, pageUrl: string) {
    this.port = port;
    this.pageUrl = pageUrl;
    port.addEventListener('message', this.receive);
  }

  private readonly receive = (e: HostMessageEvent): void => {
    const message = e.data;
    if ('id' in message) this.peers.get(message.id)?.receive(message);
  };

  fetch(input: RequestInfo, init?: HttpRequestInit): Promise<HttpResponse> {
    return this.web.fetch(typeof input === 'string' ? new URL(input, this.pageUrl).href : input, init);
  }

  connectWebSocket(url: string, protocols?: string[]): WebSocketChannel {
    return this.web.connectWebSocket(new URL(url, this.pageUrl).href, protocols);
  }

  createPeerChannel(localPeerId: string): PeerChannel {
    return this.web.createPeerChannel(localPeerId);
  }

  connectPeer(options: PeerConnectionOptions): PeerConnection {
    const id = this.nextPeerId++;
    const peer = new RelayedPeerConnection(id, this.port, options, () => this.peers.delete(id));
    this.peers.set(id, peer);
    return peer;
  }

  destroy(): void {
    for (const peer of this.peers.values()) peer.close();
    this.port.removeEventListener('message', this.receive);
  }
}

export interface WorkerHalOptions {
  readonly assetBaseUrl?: string;
  readonly saveDbName?: string;
}

/**
 * Builds the worker's HAL around the ports and the first window state of `WorkerGameInit`, drawing with `gpu`.
 * Separate from `createWorkerHal` so the message exchange runs without a GPU.
 */
export function connectWorkerHal(
  init: Pick<WorkerGameInit, 'port' | 'window' | 'title' | 'pageUrl'>,
  gpu: GpuDevice,
  options?: WorkerHalOptions,
): HalBundle {
  const { port } = init;
  const windowSurface = new WorkerWindowSurface(port, init.window, init.title);
  const input = new WorkerInputDevice(port);
  const audio = new WorkerAudioSink(port);
  windowSurface.afterFrame = () => audio.endFrame();
  const net = new WorkerNetTransport(port, init.pageUrl);
  const storage = new WebAssetStorage(options?.assetBaseUrl, options?.saveDbName, init.pageUrl);
  port.start();

  const unsubResize = windowSurface.onResize(({ width, height, dpr }) => {
    gpu.resize(Math.max(1, Math.round(width * dpr)), Math.max(1, Math.round(height * dpr)));
  });

  return {
    gpu,
    window: windowSurface,
    input,
    audio,
    net,
    page: null,
    processorCount: navigator.hardwareConcurrency,
    storage,
    createWorkerPool(handler: InlineWorkerHandler, bufferByteLength?: number): WorkerPool {
      return new InlineWorkerPool(handler, bufferByteLength);
    },
    destroy(): void {
      unsubResize();
      net.destroy();
      audio.destroy();
      input.destroy();
      windowSurface.destroy();
      gpu.destroy();
      port.close();
    },
  };
}

/**
 * Called in a worker that `hostWorkerGame` runs. Waits for the canvas and ports of the main thread
 * and returns a HAL that draws to that canvas with WebGPU.
 */
export async function createWorkerHal(options?: WorkerHalOptions): Promise<HalBundle> {
  const init = await new Promise<WorkerGameInit>((resolve) => {
    const onInit = (e: MessageEvent<WorkerGameInit | undefined>): void => {
      if (e.data?.type !== 'periberri:init') return;
      removeEventListener('message', onInit);
      resolve(e.data);
    };
    addEventListener('message', onInit);
    const ready: WorkerGameReady = { type: 'periberri:ready' };
    postMessage(ready);
  });
  const gpu = await createWebGpuDevice(init.canvas);
  return connectWorkerHal(init, gpu, options);
}
