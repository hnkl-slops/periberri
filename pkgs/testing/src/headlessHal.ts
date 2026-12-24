import {
  HeadlessAudioSink,
  HeadlessGpuDevice,
  HeadlessInputDevice,
  HeadlessWindowSurface,
  InlineWorkerPool,
  MemoryAssetStorage,
  type HalBundle,
  type NetTransport,
} from '@periberri/hal';

/** A `HalBundle` without a window, a GPU, speakers, files or a network, for running a game in a test. */
export interface HeadlessHal extends HalBundle {
  readonly gpu: HeadlessGpuDevice;
  readonly window: HeadlessWindowSurface;
  readonly input: HeadlessInputDevice;
  readonly audio: HeadlessAudioSink;
  readonly storage: MemoryAssetStorage;
}

export interface HeadlessHalOptions {
  readonly width?: number;
  readonly height?: number;
  readonly dpr?: number;
  /** Holds the packs and saves the game finds. Hand the same one to a second HAL to test what is left after a restart. */
  readonly storage?: MemoryAssetStorage;
  /** Answers the requests of the game. Whatever is left out fails, so that no test reaches a real server. */
  readonly net?: Partial<NetTransport>;
}

function failWithoutNetwork(method: keyof NetTransport): never {
  throw new Error(`The game called hal.net.${method}, which this test does not answer. Pass it as net.${method} to createHeadlessHal.`);
}

/** Creates the platform for a game under test. Its saves stay in memory. */
export function createHeadlessHal(options: HeadlessHalOptions = {}): HeadlessHal {
  const { width = 1280, height = 720, dpr = 1, storage = new MemoryAssetStorage() } = options;
  const gpu = new HeadlessGpuDevice(width * dpr, height * dpr);
  const window = new HeadlessWindowSurface(width, height, dpr);
  window.onResize((size) => gpu.resize(size.width * size.dpr, size.height * size.dpr));
  const input = new HeadlessInputDevice();
  const audio = new HeadlessAudioSink();
  return {
    gpu,
    window,
    input,
    audio,
    storage,
    net: {
      fetch: async () => failWithoutNetwork('fetch'),
      connectWebSocket: () => failWithoutNetwork('connectWebSocket'),
      createPeerChannel: () => failWithoutNetwork('createPeerChannel'),
      connectPeer: () => failWithoutNetwork('connectPeer'),
      ...options.net,
    },
    page: null,
    processorCount: 4,
    createWorkerPool: (handler, bufferByteLength) => new InlineWorkerPool(handler, bufferByteLength),
    destroy() {
      audio.destroy();
      input.destroy();
      gpu.destroy();
      window.destroy();
    },
  };
}
