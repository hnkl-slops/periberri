import type { AudioSink } from './audio.ts';
import type { GpuDevice } from './gpu.ts';
import type { InputDevice } from './input.ts';
import type { NetTransport } from './net.ts';
import type { AssetStorage } from './storage.ts';
import type { WindowSurface } from './window.ts';
import type { GamePage } from './page.ts';
import type { InlineWorkerHandler, WorkerPool } from './worker.ts';

export {
  GpuBufferUsage,
  GpuColorWrite,
  GpuShaderStage,
  GpuTextureUsage,
  HeadlessGpuDevice,
  bytesPerPixel,
  type GpuBindGroupDesc,
  type GpuBindGroupEntry,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutDesc,
  type GpuBindGroupLayoutEntry,
  type GpuBindGroupLayoutHandle,
  type GpuBindGroupResource,
  type GpuBlendComponent,
  type GpuBlendState,
  type GpuBufferDesc,
  type GpuBufferHandle,
  type GpuColor,
  type GpuCommandBufferHandle,
  type GpuCommandEncoder,
  type GpuCompareFunction,
  type GpuCullMode,
  type GpuDevice,
  type GpuIndexFormat,
  type GpuPipelineDesc,
  type GpuPipelineHandle,
  type GpuPrimitiveTopology,
  type GpuRenderPassEncoder,
  type GpuSamplerDesc,
  type GpuSamplerHandle,
  type GpuShaderDesc,
  type GpuShaderHandle,
  type GpuStencilOperation,
  type GpuStencilState,
  type GpuTextureDesc,
  type GpuTextureFormat,
  type GpuTextureHandle,
  type GpuVertexAttribute,
  type GpuVertexBufferLayout,
  type GpuVertexFormat,
  type HeadlessBufferRecord,
  type HeadlessTextureRecord,
  type RecordedGpuCommand,
  type RenderPassColorAttachment,
  type RenderPassDepthStencilAttachment,
  type RenderPassDesc,
} from './gpu.ts';

export {
  HeadlessWindowSurface,
  type FrameCallback,
  type WindowSize,
  type WindowSurface,
} from './window.ts';

export type { KeyCode } from './keyCode.ts';

export {
  HeadlessInputDevice,
  matchesAnyKeyChord,
  type BrowserDefaultRules,
  type GamepadSnapshot,
  type InputDevice,
  type InputDeviceEvent,
  type TextInputField,
  type KeyChord,
  type KeyChordEventLike,
  type TouchArea,
  type TouchPoint,
} from './input.ts';

export {
  AUDIO_SAMPLE_RATE,
  HeadlessAudioSink,
  type AudioSink,
  type ClipSamples,
  type DecodedAudio,
  type PlacedSoundStart,
  type PlacedSoundState,
  type PlatformMixer,
  type SoundLoop,
  type StreamStart,
} from './audio.ts';

export {
  InlineWorkerPool,
  WORKER_IN_FLIGHT,
  type InlineWorkerHandler,
  type WorkerPool,
  type WorkerResponse,
} from './worker.ts';

export {
  LoopbackPeerChannel,
  createLoopbackTransportPair,
  type HttpRequestInit,
  type HttpResponse,
  type IceServer,
  type LoopbackOptions,
  type LoopbackTransportPair,
  type NetTransport,
  type PeerChannel,
  type PeerConnection,
  type PeerConnectionOptions,
  type PeerPacket,
  type PeerSignal,
  type ReliabilityMode,
  type WebSocketChannel,
  type WebSocketReadyState,
} from './net.ts';

export type { GamePage } from './page.ts';

export {
  addTraceThread,
  beginSpan,
  endSpan,
  isTracing,
  readSpans,
  registerSpan,
  spanName,
  startTrace,
  stopTrace,
  watchSpans,
  type SpanId,
  type TraceThread,
  type TraceTrack,
} from './trace.ts';

export {
  MemoryAssetStorage,
  type AssetStorage,
} from './storage.ts';

/**
 * Aggregated Platform HAL bundle injected into the PeriBerri runtime.
 */
export interface HalBundle {
  readonly gpu: GpuDevice;
  readonly window: WindowSurface;
  readonly input: InputDevice;
  readonly audio: AudioSink;
  readonly net: NetTransport;
  readonly storage: AssetStorage;
  /** `null` outside a browser, and for a game in a worker, which cannot reach its page. */
  readonly page: GamePage | null;
  /** How many threads the machine runs at once. */
  readonly processorCount: number;
  createWorkerPool(handler: InlineWorkerHandler, bufferByteLength?: number): WorkerPool;
  destroy(): void;
}
