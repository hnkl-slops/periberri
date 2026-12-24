import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HeadlessAudioSink,
  HeadlessGpuDevice,
  type HalBundle,
  type PeerConnection,
  type PeerConnectionOptions,
  type ReliabilityMode,
  type WindowSize,
} from '../index.ts';
import { WebWindowSurface } from './index.ts';
import { connectWorkerHal } from './workerHal.ts';
import { connectWorkerGame, hostWorkerGame, type WorkerGameConnection, type WorkerGamePlatform } from './workerHost.ts';
import type { WorkerGameInit, WorkerInputSnapshot, WorkerWindowState } from './workerProtocol.ts';

const PAGE_URL = 'https://studio.example.test/play/index.html';

const WINDOW: WorkerWindowState = { size: { width: 320, height: 180, dpr: 1 }, hidden: false, fullscreen: false };

const NO_INPUT: WorkerInputSnapshot = {
  events: [],
  mouseX: 0,
  mouseY: 0,
  mouseDeltaX: 0,
  mouseDeltaY: 0,
  wheelDeltaX: 0,
  wheelDeltaY: 0,
  pointerLocked: false,
  touches: [],
  gamepads: [],
};

/** Stands in for the browser's animation frames, which run only when the test calls `run`. */
function stubAnimationFrames() {
  const pending = new Map<number, FrameRequestCallback>();
  let lastId = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    lastId += 1;
    pending.set(lastId, cb);
    return lastId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  return {
    pending,
    run(): void {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const cb of callbacks) cb(0);
    },
  };
}

/** A peer connection the test plays the far side of, as the main thread's RTCPeerConnection would. */
interface FakePeer {
  readonly options: PeerConnectionOptions;
  readonly signals: unknown[];
  readonly sent: Array<{ data: Uint8Array; channel: ReliabilityMode }>;
  closed: boolean;
}

function createPlatform() {
  const peers: FakePeer[] = [];
  const audio = new HeadlessAudioSink();
  const platform = {
    audio,
    requestPointerLock: vi.fn(),
    exitPointerLock: vi.fn(),
    preventBrowserDefaults: vi.fn(),
    setTouchAreas: vi.fn(),
    setTextInput: vi.fn(),
    setTitle: vi.fn(),
    setFullscreen: vi.fn(),
    connectPeer: (options: PeerConnectionOptions): PeerConnection => {
      const peer: FakePeer = { options, signals: [], sent: [], closed: false };
      peers.push(peer);
      return {
        handleSignal: (signal) => peer.signals.push(signal),
        send: (data, channel) => peer.sent.push({ data, channel }),
        close: () => {
          if (peer.closed) return;
          peer.closed = true;
          options.onClose();
        },
      };
    },
  } satisfies WorkerGamePlatform;
  return { platform, peers, audio };
}

describe('game in a worker', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Joins the main thread's side and the worker's HAL with real MessageChannels, as `hostWorkerGame` does. */
  function connect(): { host: WorkerGameConnection; hal: HalBundle } & ReturnType<typeof createPlatform> {
    const channel = new MessageChannel();
    const { platform, peers, audio } = createPlatform();
    const host = connectWorkerGame(channel.port1, platform);
    const hal = connectWorkerHal(
      { port: channel.port2, window: WINDOW, title: 'Game', pageUrl: PAGE_URL },
      new HeadlessGpuDevice(WINDOW.size.width, WINDOW.size.height),
    );
    cleanups.push(() => {
      hal.destroy();
      host.close();
    });
    return { host, hal, platform, peers, audio };
  }

  it('builds the frame from the input the main thread sends and keeps what arrives between poll and endFrame', async () => {
    const { host, hal } = connect();

    host.sendInput({
      ...NO_INPUT,
      events: [
        { type: 'keyDown', code: 'KeyW', repeat: false },
        { type: 'mouseDown', button: 0, x: 5, y: 6 },
      ],
      mouseX: 5,
      mouseY: 6,
      mouseDeltaX: 2,
    });
    host.sendInput({ ...NO_INPUT, mouseX: 7, mouseY: 8, mouseDeltaX: 3, wheelDeltaY: 1 });
    await vi.waitFor(() => {
      hal.input.poll();
      expect(hal.input.mouseX).toBe(7);
    });
    expect(hal.input.getFrameEvents()).toEqual([
      { type: 'keyDown', code: 'KeyW', repeat: false },
      { type: 'mouseDown', button: 0, x: 5, y: 6 },
    ]);
    expect(hal.input.isKeyDown('KeyW')).toBe(true);
    expect(hal.input.isMouseButtonDown(0)).toBe(true);
    expect(hal.input.mouseDeltaX).toBe(5);
    expect(hal.input.wheelDeltaY).toBe(1);

    // A snapshot that arrives after poll belongs to the next frame, so endFrame must not drop it.
    host.sendInput({ ...NO_INPUT, events: [{ type: 'keyUp', code: 'KeyW' }], mouseX: 7, mouseY: 8 });
    host.sendWindow({ ...WINDOW, size: { width: 321, height: 180, dpr: 1 } });
    await vi.waitFor(() => expect(hal.window.width).toBe(321));
    hal.input.endFrame();
    expect(hal.input.getFrameEvents()).toEqual([]);
    expect(hal.input.isKeyDown('KeyW')).toBe(true);
    hal.input.poll();
    expect(hal.input.getFrameEvents()).toEqual([{ type: 'keyUp', code: 'KeyW' }]);
    expect(hal.input.isKeyDown('KeyW')).toBe(false);
    expect(hal.input.mouseDeltaX).toBe(0);
  });

  it('follows the size, the pixel density and fullscreen the main thread reports, and resizes the GPU surface', async () => {
    const { host, hal } = connect();
    const sizes: unknown[] = [];
    hal.window.onResize((size) => sizes.push(size));

    host.sendWindow({ size: { width: 400, height: 200, dpr: 2 }, hidden: false, fullscreen: true });
    await vi.waitFor(() => expect(sizes).toEqual([{ width: 400, height: 200, dpr: 2 }]));
    expect([hal.window.width, hal.window.height, hal.window.dpr]).toEqual([400, 200, 2]);
    expect([hal.gpu.width, hal.gpu.height]).toEqual([800, 400]);
    expect(hal.window.isFullscreen()).toBe(true);
  });

  it('asks the main thread for pointer lock and the other things only it can do', async () => {
    const { host, hal, platform } = connect();

    hal.input.requestPointerLock();
    hal.input.preventBrowserDefaults({ keys: [{ code: 'Tab' }], contextMenu: true });
    hal.window.setTitle('Arena');
    hal.window.setFullscreen(true);
    hal.input.exitPointerLock();
    expect(hal.window.getTitle()).toBe('Arena');
    await vi.waitFor(() => expect(platform.exitPointerLock).toHaveBeenCalledOnce());
    expect(platform.requestPointerLock).toHaveBeenCalledOnce();
    expect(platform.preventBrowserDefaults).toHaveBeenCalledWith({ keys: [{ code: 'Tab' }], contextMenu: true });
    expect(platform.setTitle).toHaveBeenCalledWith('Arena');
    expect(platform.setFullscreen).toHaveBeenCalledWith(true);

    // The lock's outcome comes back with the next input.
    host.sendInput({ ...NO_INPUT, pointerLocked: true });
    await vi.waitFor(() => {
      hal.input.poll();
      expect(hal.input.pointerLocked).toBe(true);
    });
  });

  it('has the main thread mix, and learns what ended and how loud the speakers are', async () => {
    const { hal, audio } = connect();
    const mixer = hal.audio.startMixer(() => {})!;
    expect(hal.audio.running).toBe(false);
    const samples = new Float32Array(4800).fill(0.5);
    const clip = mixer.addClip({ left: samples, right: samples }, 48000);
    const stream = { bus: 4, gain: 1, pan: 0, loop: null, offsetSec: 0, hall: null };
    expect(mixer.playStream(9, stream)).toBe(0);
    const voice = mixer.playStream(clip, stream);
    await vi.waitFor(() => expect(audio.voiceCount).toBe(1));

    audio.advance(0.05);
    await vi.waitFor(() => expect(mixer.speakerLevel(4)).toBeCloseTo(0.5));
    expect(hal.audio.running).toBe(true);
    expect(mixer.takeEnded()).toBe(0);
    audio.advance(0.1);
    await vi.waitFor(() => expect(mixer.takeEnded()).toBe(voice));
    expect(mixer.speakerLevel(4)).toBe(0);

    hal.audio.stop();
    expect(hal.audio.running).toBe(false);
    await vi.waitFor(() => expect(audio.running).toBe(false));
  });

  it('relays a peer connection that lives on the main thread', async () => {
    const { hal, peers } = connect();
    const signals: unknown[] = [];
    const received: Array<[number[], ReliabilityMode]> = [];
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const peer = hal.net.connectPeer({
      iceServers: [{ urls: ['stun:stun.example.test'] }],
      initiator: true,
      sendSignal: (signal) => signals.push(signal),
      onOpen,
      onMessage: (data, channel) => received.push([Array.from(data), channel]),
      onClose,
    });
    await vi.waitFor(() => expect(peers).toHaveLength(1));
    const far = peers[0]!;
    expect(far.options.iceServers).toEqual([{ urls: ['stun:stun.example.test'] }]);
    expect(far.options.initiator).toBe(true);

    far.options.sendSignal({ sdp: { type: 'offer', sdp: 'v=0' } });
    peer.handleSignal({ ice: { candidate: 'candidate:1' } });
    await vi.waitFor(() => expect(far.signals).toEqual([{ ice: { candidate: 'candidate:1' } }]));
    await vi.waitFor(() => expect(signals).toEqual([{ sdp: { type: 'offer', sdp: 'v=0' } }]));

    // Data sent before the channels open is dropped, as on the main thread.
    peer.send(new Uint8Array([9]), 'reliable');
    far.options.onOpen();
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
    const payload = new Uint8Array([1, 2, 3]);
    peer.send(payload, 'unreliable');
    expect(Array.from(payload)).toEqual([1, 2, 3]);
    far.options.onMessage(new Uint8Array([4, 5]), 'reliable');
    await vi.waitFor(() => expect(far.sent).toHaveLength(1));
    expect(far.sent.map(({ data, channel }) => [Array.from(data), channel])).toEqual([[[1, 2, 3], 'unreliable']]);
    await vi.waitFor(() => expect(received).toEqual([[[4, 5], 'reliable']]));

    // Closing in the worker closes the main thread's connection, whose close notice then comes back unheeded.
    peer.close();
    expect(onClose).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(far.closed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('tells the worker once when the main thread loses the peer connection', async () => {
    const { hal, peers } = connect();
    const onClose = vi.fn();
    hal.net.connectPeer({
      iceServers: [],
      initiator: false,
      sendSignal: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onClose,
    });
    await vi.waitFor(() => expect(peers).toHaveLength(1));
    peers[0]!.options.onClose();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('tells the worker when the main thread cannot open the peer connection at all', async () => {
    const { hal, platform } = connect();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    platform.connectPeer = () => {
      throw new Error('invalid ICE server');
    };
    const onClose = vi.fn();
    hal.net.connectPeer({
      iceServers: [{ urls: 'nope:' }],
      initiator: true,
      sendSignal: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onClose,
    });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(warn).toHaveBeenCalledOnce();
  });

  it('resolves relative URLs against the page, not against the worker script', async () => {
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        return new Response(new Uint8Array([1]));
      }),
    );
    const { hal } = connect();
    await hal.net.fetch('levels.json');
    await hal.storage.readPak('game.pak');
    await hal.storage.readPak('/root.pak');
    expect(fetched).toEqual([
      'https://studio.example.test/play/levels.json',
      'https://studio.example.test/play/game.pak',
      'https://studio.example.test/root.pak',
    ]);
  });

  it('hands the canvas to the worker once it is ready and forwards DOM input, layout size and requests', async () => {
    const win = Object.assign(new EventTarget(), { devicePixelRatio: 2 });
    const frames = stubAnimationFrames();
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      fullscreenElement: null,
      title: 'Page',
      baseURI: PAGE_URL,
    });
    let observeResize = (): void => {};
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observeResize = cb;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const offscreen = {};
    const canvas = Object.assign(new EventTarget(), {
      clientWidth: 300,
      clientHeight: 150,
      width: 0,
      height: 0,
      getBoundingClientRect: () => ({ left: 10, top: 20 }),
      transferControlToOffscreen: () => offscreen,
      requestPointerLock: vi.fn(() => Promise.resolve()),
      requestFullscreen: vi.fn(() => Promise.reject(new Error('no user gesture'))),
    });
    let init: WorkerGameInit | null = null;
    const workers: Array<{ url: string | URL; options: WorkerOptions }> = [];
    const worker = Object.assign(new EventTarget(), {
      postMessage: vi.fn<(message: WorkerGameInit, transfer: Transferable[]) => void>((message) => {
        init = message;
      }),
      terminate: vi.fn(),
    });
    vi.stubGlobal(
      'Worker',
      function FakeWorker(url: string | URL, options: WorkerOptions) {
        workers.push({ url, options });
        return worker;
      },
    );

    const game = hostWorkerGame(canvas as unknown as HTMLCanvasElement, 'blob:game');
    expect(workers).toEqual([{ url: 'blob:game', options: { type: 'module' } }]);
    expect([canvas.width, canvas.height]).toEqual([600, 300]);
    expect(worker.postMessage).not.toHaveBeenCalled();
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'periberri:ready' } }));
    expect(init).not.toBeNull();
    const { canvas: handedCanvas, window: windowState, title, pageUrl, port } = init!;
    expect(handedCanvas).toBe(offscreen);
    expect(windowState).toEqual({ size: { width: 300, height: 150, dpr: 2 }, hidden: false, fullscreen: false });
    expect(title).toBe('Page');
    expect(pageUrl).toBe(PAGE_URL);
    expect(worker.postMessage.mock.calls[0]![1]).toEqual([offscreen, port]);

    const hal = connectWorkerHal(init!, new HeadlessGpuDevice(600, 300));
    cleanups.push(() => hal.destroy());

    win.dispatchEvent(
      Object.assign(new Event('keydown'), {
        code: 'Space',
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
      }),
    );
    canvas.dispatchEvent(Object.assign(new Event('mousedown'), { button: 2, clientX: 15, clientY: 30 }));
    await vi.waitFor(() => {
      hal.input.poll();
      expect(hal.input.getFrameEvents()).toEqual([
        { type: 'keyDown', code: 'Space', repeat: false },
        { type: 'mouseDown', button: 2, x: 5, y: 10 },
      ]);
    });

    canvas.clientWidth = 400;
    observeResize();
    await vi.waitFor(() => expect(hal.window.width).toBe(400));
    expect(hal.gpu.width).toBe(800);

    win.devicePixelRatio = 1;
    frames.run();
    await vi.waitFor(() => expect(hal.window.dpr).toBe(1));
    expect([hal.window.width, hal.gpu.width]).toEqual([400, 400]);

    hal.input.requestPointerLock();
    hal.window.setTitle('Arena');
    await vi.waitFor(() => expect(doc.title).toBe('Arena'));
    expect(canvas.requestPointerLock).toHaveBeenCalledOnce();

    // A refused fullscreen is reported instead of left as an unhandled rejection.
    hal.window.setFullscreen(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(canvas.requestFullscreen).toHaveBeenCalledOnce();

    game.destroy();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(frames.pending.size).toBe(0);
  });
});

describe('WebWindowSurface', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the pixel ratio while the CSS size stays the same, until it is destroyed', () => {
    const win = { devicePixelRatio: 1 };
    const frames = stubAnimationFrames();
    vi.stubGlobal('window', win);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    const canvas = { clientWidth: 300, clientHeight: 150, width: 0, height: 0 };
    const surface = new WebWindowSurface(canvas as HTMLCanvasElement);
    const sizes: WindowSize[] = [];
    surface.onResize((size) => sizes.push(size));

    for (const ratio of [2, 2, 1.5]) {
      win.devicePixelRatio = ratio;
      frames.run();
    }
    expect(surface.dpr).toBe(1.5);
    expect([canvas.width, canvas.height]).toEqual([450, 225]);
    expect(sizes).toEqual([
      { width: 300, height: 150, dpr: 2 },
      { width: 300, height: 150, dpr: 1.5 },
    ]);

    surface.destroy();
    expect(frames.pending.size).toBe(0);
  });

  it('puts the element around the canvas fullscreen when it is given one, and the canvas otherwise', () => {
    const doc: { fullscreenElement: unknown } = { fullscreenElement: null };
    vi.stubGlobal('document', doc);
    const createElement = () => ({
      requestFullscreen(): Promise<void> {
        doc.fullscreenElement = this;
        return Promise.resolve();
      },
    });
    const canvas = Object.assign(createElement(), { clientWidth: 300, clientHeight: 150, width: 0, height: 0 });
    const box = createElement();

    const framed = new WebWindowSurface(canvas as unknown as HTMLCanvasElement, box as unknown as HTMLElement);
    framed.setFullscreen(true);
    expect(doc.fullscreenElement).toBe(box);
    expect(framed.isFullscreen()).toBe(true);

    const bare = new WebWindowSurface(canvas as unknown as HTMLCanvasElement);
    expect(bare.isFullscreen()).toBe(false);
    bare.setFullscreen(true);
    expect(doc.fullscreenElement).toBe(canvas);
    expect(bare.isFullscreen()).toBe(true);
  });
});
