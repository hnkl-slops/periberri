/**
 * Native (PerryTS FFI) Platform HAL adapter with automatic Node/headless fallback.
 *
 * Calls the C-ABI symbols exposed by `native/periberri-wgpu`, `native/periberri-audio`,
 * `native/periberri-fs`, and `native/periberri-net`. When running under Node tests without
 * native FFI symbols loaded, automatically falls back to `HeadlessGpuDevice`,
 * `HeadlessWindowSurface`, `HeadlessInputDevice`, `HeadlessAudioSink`, `NodeFsAssetStorage`,
 * and Node's built-in `fetch` / `WebSocket`.
 */

/// <reference types="node" />

import type { RequestInfo } from '@periberri/fetch';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AUDIO_SAMPLE_RATE,
  bytesPerPixel,
  HeadlessAudioSink,
  HeadlessGpuDevice,
  HeadlessInputDevice,
  HeadlessWindowSurface,
  InlineWorkerPool,
  beginSpan,
  createLoopbackTransportPair,
  endSpan,
  registerSpan,
  type AssetStorage,
  type DecodedAudio,
  type AudioSink,
  type PlatformMixer,
  type FrameCallback,
  type GamepadSnapshot,
  type GpuBindGroupDesc,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutDesc,
  type GpuBindGroupLayoutHandle,
  type GpuBufferDesc,
  type GpuBufferHandle,
  type GpuCommandBufferHandle,
  type GpuCommandEncoder,
  type GpuDevice,
  type GpuPipelineDesc,
  type GpuRenderPassEncoder,
  type GpuPipelineHandle,
  type GpuSamplerDesc,
  type GpuSamplerHandle,
  type GpuShaderDesc,
  type GpuShaderHandle,
  type GpuTextureDesc,
  type GpuTextureFormat,
  type GpuTextureHandle,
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
  type ReliabilityMode,
  type RenderPassDesc,
  type TouchArea,
  type TouchPoint,
  type WebSocketChannel,
  type WindowSize,
  type WindowSurface,
  type WorkerPool,
} from '../index.ts';
import { TouchMouse } from '../touchMouse.ts';
import { toUint8 } from './bytes.ts';
import { NativeMixer } from './mixer.ts';
import { connectWebSocket, fetchHttp } from './network.ts';

/**
 * C-ABI functions of the `native/periberri-*` Rust crates, as the TypeScript side of a
 * `perry.nativeLibrary` package exposes them. Byte spans are `Uint8Array` because Perry passes
 * them to Rust as `(*const u8, usize)` without copying.
 */
export interface NativeFfiBindings extends Partial<NativeFetchBindings>, Partial<NativeAudioBindings> {
  // periberri-wgpu: window
  periberri_window_open(width: number, height: number, aspectRatio: number, letterboxColor: number, titleBarInset: number, title: Uint8Array): number;
  periberri_window_pump(waitMs: number): number;
  periberri_window_metrics(out: Uint8Array): void;
  periberri_window_set_title(title: Uint8Array): void;
  periberri_window_set_fullscreen(fullscreen: number): void;
  periberri_window_is_fullscreen(): number;
  /** `area` is the height of the title bar, and the left and right edges of minimize, maximize and close, as f64. */
  periberri_window_set_title_bar(isShown: number, area: Uint8Array): void;
  /** Writes the width and height of the window, the button under the pointer from 1, whether it is maximized and fullscreen, and the height the system gives its title bar or 0, as f64. */
  periberri_window_title_bar(out: Uint8Array): void;
  periberri_window_close(): void;

  // periberri-wgpu: input
  periberri_input_snapshot(out: Uint8Array): void;
  periberri_input_keys(out: Uint8Array): number;
  periberri_input_events(out: Uint8Array): number;
  periberri_input_touches(out: Uint8Array): number;
  periberri_input_set_pointer_lock(locked: number): void;
  /** Opens the text field whose caret is there. `kind` is 1 for text, 2 for a number and 0 for no field. */
  periberri_input_set_text_input(kind: number, x: number, y: number, width: number, height: number): void;

  // periberri-wgpu: GPU
  periberri_gpu_preferred_format(): number;
  periberri_gpu_create_buffer(size: number, usage: number): number;
  periberri_gpu_write_buffer(handle: number, offset: number, data: Uint8Array): void;
  periberri_gpu_destroy_buffer(handle: number): void;
  periberri_gpu_create_texture(descJson: Uint8Array): number;
  periberri_gpu_write_texture(
    handle: number,
    data: Uint8Array,
    width: number,
    height: number,
    bytesPerRow: number,
    mipLevel: number,
  ): void;
  periberri_gpu_destroy_texture(handle: number): void;
  periberri_gpu_create_sampler(descJson: Uint8Array): number;
  periberri_gpu_destroy_sampler(handle: number): void;
  periberri_gpu_create_shader(code: Uint8Array): number;
  periberri_gpu_create_bind_group_layout(descJson: Uint8Array): number;
  periberri_gpu_create_pipeline(descJson: Uint8Array): number;
  periberri_gpu_create_bind_group(descJson: Uint8Array): number;
  periberri_gpu_destroy_bind_group(handle: number): void;
  periberri_gpu_acquire(): number;
  periberri_gpu_submit(stream: Uint8Array): number;
  /** Ends the picture of the game and copies the window to the texture `backdrop`. Until `present` the surface is the whole window. */
  periberri_gpu_draw_over_window(backdrop: number): number;
  periberri_gpu_present(): void;
  periberri_gpu_resize(width: number, height: number): void;

  // periberri-fs
  periberri_fs_read_pak?(pakPath: string): Uint8Array;
  periberri_fs_read_pak_range?(pakPath: string, offset: number, length: number): Uint8Array;
  periberri_fs_write_save?(slot: string, data: Uint8Array): void;
  periberri_fs_read_save?(slot: string): Uint8Array | null;
  periberri_fs_delete_save?(slot: string): void;
  periberri_fs_list_saves?(): string[];

  // periberri-net
  periberri_net_peer_send?(peerId: string, data: Uint8Array, reliable: boolean): void;
  periberri_net_peer_poll?(): Array<{ peerId: string; reliable: boolean; data: Uint8Array }>;
}

/** Functions of `native/periberri-audio`. */
export interface NativeAudioBindings {
  /** Starts to decode an Ogg Vorbis file, and returns a handle. */
  periberri_audio_decode(file: Uint8Array, sampleRate: number): number;
  /** The number of frames once the file is decoded, -1 until then, and -2 for a file that cannot be read. */
  periberri_audio_decoded_frames(handle: number): number;
  /** Writes the samples as `f32`, all of the left side and then all of the right one, and lets go of the handle. */
  periberri_audio_take_decoded(handle: number, out: Uint8Array): void;
  /** Starts to mix and to play. Returns 0 if it cannot. */
  periberri_audio_mixer_open(sampleRate: number): number;
  periberri_audio_mixer_close(): void;
  /** Looks for another output device if the one before went away. */
  periberri_audio_mixer_check_output(): void;
  /** Takes samples in `f32`, and returns the number of the clip. A clip of one channel has an empty `right`. */
  periberri_audio_mixer_add_clip(left: Uint8Array, right: Uint8Array, sampleRate: number): number;
  periberri_audio_mixer_remove_clip(clip: number): void;
  periberri_audio_mixer_set_master_gain(gain: number): void;
  periberri_audio_mixer_set_bus_gain(bus: number, gain: number): void;
  /** How loud a speaker is right now, as the root of the mean square. */
  periberri_audio_mixer_speaker_level(bus: number): number;
  /** 0 is no room. */
  periberri_audio_mixer_set_room(clip: number): void;
  /** The `values` of this function and the next ones are `f64`, in the order that `mixer_abi.rs` reads them. */
  periberri_audio_mixer_set_distance_model(values: Uint8Array): void;
  periberri_audio_mixer_set_ears(values: Uint8Array): void;
  /** Returns the number of the voice, or 0 if it does not play. So does `periberri_audio_mixer_play_placed`. */
  periberri_audio_mixer_play_stream(clip: number, values: Uint8Array): number;
  periberri_audio_mixer_fade_stream(voice: number, gain: number, seconds: number, stops: number): void;
  periberri_audio_mixer_play_placed(clip: number, values: Uint8Array): number;
  periberri_audio_mixer_update_placed(voice: number, values: Uint8Array): void;
  periberri_audio_mixer_stop_placed(voice: number, seconds: number): void;
  /** The number of a voice that ended since the last call, and 0 once there is none. */
  periberri_audio_mixer_take_ended(): number;
}

/** Functions of `native/periberri-fetch`. */
export interface NativeFetchBindings {
  /** Returns a handle, or 0 when the request is not valid. `Request::parse` of the crate describes `head`. */
  periberri_http_send(head: Uint8Array, body: Uint8Array): number;
  /** Adds to a streamed request body, and returns how many bytes still wait to be sent. */
  periberri_http_write(handle: number, data: Uint8Array): number;
  periberri_http_end_body(handle: number): void;
  /**
   * Returns 0 while the request runs. Then writes the head of the response, as `encode_head` of the crate describes, and
   * returns its length, which may be more than fits.
   */
  periberri_http_head(handle: number, out: Uint8Array): number;
  /** Moves what has arrived of the body to `out` and returns its length, 0x7fffffff at the end or 0x7ffffffe on failure. */
  periberri_http_read(handle: number, out: Uint8Array): number;
  /** Writes why the response broke off, and returns the length of that. */
  periberri_http_failure(handle: number, out: Uint8Array): number;
  /** Ends the handle, and the request when it still runs. */
  periberri_http_close(handle: number): void;
  /** Returns a handle, or 0 when `url` is not a WebSocket address. `protocols` are joined by commas. */
  periberri_ws_connect(url: Uint8Array, protocols: Uint8Array): number;
  /** Returns the length of the event, or 0 when there is none. A longer event than `out` stays queued. */
  periberri_ws_next_event(handle: number, out: Uint8Array): number;
  periberri_ws_send(handle: number, isText: number, data: Uint8Array): void;
  periberri_ws_close(handle: number, code: number, reason: Uint8Array): void;
}

// What `network.ts` and `network.native.ts` both export.
export type FetchHttp = (
  input: RequestInfo,
  init: HttpRequestInit | undefined,
  ffi: Partial<NativeFetchBindings> | undefined,
) => Promise<HttpResponse>;
export type ConnectWebSocket = (
  url: string,
  protocols: string[] | undefined,
  ffi: Partial<NativeFetchBindings> | undefined,
) => WebSocketChannel;

const textEncoder = new TextEncoder();

function encodeText(text: string): Uint8Array {
  return textEncoder.encode(text);
}

function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value));
}

/** Index order shared with `FORMATS` in `native/periberri-wgpu/src/device.rs`. */
const NATIVE_TEXTURE_FORMATS: readonly GpuTextureFormat[] = [
  'rgba8unorm',
  'rgba8unorm-srgb',
  'bgra8unorm',
  'bgra8unorm-srgb',
  'r8unorm',
  'rg8unorm',
  'rgba16float',
  'depth24plus',
  'depth24plus-stencil8',
  'depth32float',
];

/** Handle of the surface texture of the current frame, reserved by the Rust side. */
const SWAPCHAIN_TEXTURE = 1 as GpuTextureHandle;

const ACQUIRE_SPAN = registerSpan('gpu acquire');
const SUBMIT_SPAN = registerSpan('gpu submit');
const PRESENT_SPAN = registerSpan('gpu present');

/** Opcodes of the command stream decoded by `Gpu::submit` in `native/periberri-wgpu/src/device.rs`. */
const Op = {
  BEGIN_PASS: 1,
  SET_PIPELINE: 2,
  SET_BIND_GROUP: 3,
  SET_VERTEX_BUFFER: 4,
  SET_INDEX_BUFFER: 5,
  SET_VIEWPORT: 6,
  SET_SCISSOR: 7,
  DRAW: 8,
  DRAW_INDEXED: 9,
  END_PASS: 10,
  COPY_BUFFER: 11,
} as const;

interface RecordedCommandBuffer {
  readonly stream: readonly number[];
  readonly usesSwapchain: boolean;
}

function checkedHandle<T extends number>(handle: number, what: string): T {
  if (handle === 0) {
    throw new Error(`periberri-wgpu failed to create ${what}; the reason is printed on stderr`);
  }
  return handle as T;
}

// ---------------------------------------------------------------------------
// NativeGpuDevice
// ---------------------------------------------------------------------------

/** `GpuDevice` backed by wgpu through `native/periberri-wgpu`. Needs an open native window. */
export class NativeGpuDevice implements GpuDevice {
  readonly backend = 'wgpu-native' as const;
  readonly preferredFormat: GpuTextureFormat;
  width: number;
  height: number;

  private readonly ffi: NativeFfiBindings;
  private readonly textureFormats = new Map<GpuTextureHandle, GpuTextureFormat>();
  private readonly commandBuffers = new Map<GpuCommandBufferHandle, RecordedCommandBuffer>();
  private nextCommandBuffer = 1;
  private frameAcquired = false;

  constructor(ffi: NativeFfiBindings, width: number, height: number) {
    this.ffi = ffi;
    this.width = width;
    this.height = height;
    this.preferredFormat = NATIVE_TEXTURE_FORMATS[ffi.periberri_gpu_preferred_format()] ?? 'bgra8unorm';
  }

  createBuffer(desc: GpuBufferDesc): GpuBufferHandle {
    return checkedHandle(this.ffi.periberri_gpu_create_buffer(desc.size, desc.usage), `buffer ${desc.label ?? ''}`);
  }

  writeBuffer(handle: GpuBufferHandle, data: ArrayBufferView | ArrayBuffer, offset = 0): void {
    this.ffi.periberri_gpu_write_buffer(handle, offset, toUint8(data));
  }

  destroyBuffer(handle: GpuBufferHandle): void {
    this.ffi.periberri_gpu_destroy_buffer(handle);
  }

  createTexture(desc: GpuTextureDesc): GpuTextureHandle {
    const handle = checkedHandle<GpuTextureHandle>(
      this.ffi.periberri_gpu_create_texture(encodeJson(desc)),
      `texture ${desc.label ?? ''}`,
    );
    this.textureFormats.set(handle, desc.format);
    return handle;
  }

  writeTexture(
    handle: GpuTextureHandle,
    data: ArrayBufferView | ArrayBuffer,
    width: number,
    height: number,
    bytesPerRow?: number,
    mipLevel = 0,
  ): void {
    const format = this.textureFormats.get(handle);
    if (!format) throw new Error(`Unknown native texture handle ${handle}`);
    this.ffi.periberri_gpu_write_texture(
      handle,
      toUint8(data),
      width,
      height,
      bytesPerRow ?? width * bytesPerPixel(format),
      mipLevel,
    );
  }

  destroyTexture(handle: GpuTextureHandle): void {
    this.textureFormats.delete(handle);
    this.ffi.periberri_gpu_destroy_texture(handle);
  }

  createSampler(desc: GpuSamplerDesc = {}): GpuSamplerHandle {
    return checkedHandle(this.ffi.periberri_gpu_create_sampler(encodeJson(desc)), 'sampler');
  }

  destroySampler(handle: GpuSamplerHandle): void {
    this.ffi.periberri_gpu_destroy_sampler(handle);
  }

  createShaderModule(desc: GpuShaderDesc): GpuShaderHandle {
    return checkedHandle(this.ffi.periberri_gpu_create_shader(encodeText(desc.code)), `shader ${desc.label ?? ''}`);
  }

  createRenderPipeline(desc: GpuPipelineDesc): GpuPipelineHandle {
    return checkedHandle(this.ffi.periberri_gpu_create_pipeline(encodeJson(desc)), `pipeline ${desc.label ?? ''}`);
  }

  createBindGroupLayout(desc: GpuBindGroupLayoutDesc): GpuBindGroupLayoutHandle {
    return checkedHandle(
      this.ffi.periberri_gpu_create_bind_group_layout(encodeJson(desc)),
      `bind group layout ${desc.label ?? ''}`,
    );
  }

  createBindGroup(desc: GpuBindGroupDesc): GpuBindGroupHandle {
    return checkedHandle(this.ffi.periberri_gpu_create_bind_group(encodeJson(desc)), `bind group ${desc.label ?? ''}`);
  }

  destroyBindGroup(handle: GpuBindGroupHandle): void {
    this.ffi.periberri_gpu_destroy_bind_group(handle);
  }

  getCurrentTexture(): GpuTextureHandle {
    beginSpan(ACQUIRE_SPAN);
    this.frameAcquired = this.ffi.periberri_gpu_acquire() === 1;
    endSpan(ACQUIRE_SPAN);
    return SWAPCHAIN_TEXTURE;
  }

  createCommandEncoder(): GpuCommandEncoder {
    const stream: number[] = [];
    let usesSwapchain = false;
    const textureId = (handle: GpuTextureHandle): number => {
      if (handle === SWAPCHAIN_TEXTURE) usesSwapchain = true;
      return handle;
    };
    const pass: GpuRenderPassEncoder = {
      setPipeline(pipeline) {
        stream.push(Op.SET_PIPELINE, pipeline);
      },
      setBindGroup(index, bindGroup, dynamicOffsets = []) {
        stream.push(Op.SET_BIND_GROUP, index, bindGroup, dynamicOffsets.length, ...dynamicOffsets);
      },
      setVertexBuffer(slot, buffer, offset = 0) {
        stream.push(Op.SET_VERTEX_BUFFER, slot, buffer, offset);
      },
      setIndexBuffer(buffer, format, offset = 0) {
        stream.push(Op.SET_INDEX_BUFFER, buffer, format === 'uint32' ? 1 : 0, offset);
      },
      setViewport(x, y, width, height, minDepth = 0, maxDepth = 1) {
        stream.push(Op.SET_VIEWPORT, x, y, width, height, minDepth, maxDepth);
      },
      setScissorRect(x, y, width, height) {
        stream.push(Op.SET_SCISSOR, x, y, width, height);
      },
      draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
        stream.push(Op.DRAW, vertexCount, instanceCount, firstVertex, firstInstance);
      },
      drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
        stream.push(Op.DRAW_INDEXED, indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
      },
      end() {
        stream.push(Op.END_PASS);
      },
    };
    return {
      beginRenderPass(desc: RenderPassDesc): GpuRenderPassEncoder {
        stream.push(Op.BEGIN_PASS, desc.colorAttachments.length);
        for (const att of desc.colorAttachments) {
          const clear = att.clearValue ?? { r: 0, g: 0, b: 0, a: 0 };
          stream.push(
            textureId(att.texture),
            att.loadOp === 'clear' ? 1 : 0,
            att.storeOp === 'store' ? 1 : 0,
            clear.r,
            clear.g,
            clear.b,
            clear.a,
            att.resolveTarget === undefined ? 0 : textureId(att.resolveTarget),
          );
        }
        const ds = desc.depthStencilAttachment;
        if (ds) {
          stream.push(
            1,
            ds.texture,
            (ds.depthLoadOp ?? 'clear') === 'clear' ? 1 : 0,
            (ds.depthStoreOp ?? 'store') === 'store' ? 1 : 0,
            ds.depthClearValue ?? 1,
            (ds.stencilLoadOp ?? 'clear') === 'clear' ? 1 : 0,
            (ds.stencilStoreOp ?? 'store') === 'store' ? 1 : 0,
            ds.stencilClearValue ?? 0,
          );
        } else {
          stream.push(0);
        }
        return pass;
      },
      copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) {
        stream.push(Op.COPY_BUFFER, src, srcOffset, dst, dstOffset, size);
      },
      finish: (): GpuCommandBufferHandle => {
        const handle = this.nextCommandBuffer++ as GpuCommandBufferHandle;
        this.commandBuffers.set(handle, { stream, usesSwapchain });
        return handle;
      },
    };
  }

  submit(commands: readonly GpuCommandBufferHandle[]): void {
    beginSpan(SUBMIT_SPAN);
    this.submitStreams(commands);
    endSpan(SUBMIT_SPAN);
  }

  private submitStreams(commands: readonly GpuCommandBufferHandle[]): void {
    const stream: number[] = [];
    for (const handle of commands) {
      const recorded = this.commandBuffers.get(handle);
      if (!recorded) throw new Error(`Unknown command buffer handle ${handle}`);
      this.commandBuffers.delete(handle);
      // A hidden or minimized window has no surface texture; its frame is dropped, as a browser does.
      if (recorded.usesSwapchain && !this.frameAcquired) continue;
      for (const value of recorded.stream) stream.push(value);
    }
    if (stream.length === 0) return;
    const encoded = Float64Array.from(stream);
    if (this.ffi.periberri_gpu_submit(toUint8(encoded)) !== 1) {
      throw new Error('periberri-wgpu rejected a command buffer; the reason is printed on stderr');
    }
  }

  present(): void {
    beginSpan(PRESENT_SPAN);
    this.ffi.periberri_gpu_present();
    endSpan(PRESENT_SPAN);
    this.frameAcquired = false;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.frameAcquired = false;
    this.ffi.periberri_gpu_resize(this.width, this.height);
  }

  /** Forgets local state. The GPU objects are released when the window closes. */
  destroy(): void {
    this.textureFormats.clear();
    this.commandBuffers.clear();
  }
}

// ---------------------------------------------------------------------------
// NativeWindowSurface & NativeInputDevice & NativeAudioSink
// ---------------------------------------------------------------------------

const FRAME_INTERVAL_MS = 1000 / 60;
const PUMP_SPAN = registerSpan('window pump and wait');
const FRAME_SPAN = registerSpan('frame');

/**
 * `WindowSurface` of the native window. It pumps OS events on a timer for as long as the window
 * is open, so the window stays responsive even when no frame callback is registered.
 */
export class NativeWindowSurface implements WindowSurface {
  width = 1;
  height = 1;
  dpr = 1;
  continuousPresent = false;
  runInBackground = false;

  private readonly ffi: NativeFfiBindings;
  private readonly metrics = new Float64Array(5);
  private readonly resizeListeners = new Set<(size: WindowSize) => void>();
  private readonly pendingFrames = new Map<number, FrameCallback>();
  private nextFrameId = 1;
  private loopCb: FrameCallback | null = null;
  private title: string;
  private open = true;
  private lastTick = 0;
  /** Called at the end of each tick, after the frame callbacks. */
  afterFrame: (() => void) | null = null;

  constructor(ffi: NativeFfiBindings, title: string) {
    this.ffi = ffi;
    this.title = title;
    this.readMetrics();
    setTimeout(() => this.tick(), 0);
  }

  /** Size of the area the game draws in, in physical pixels. */
  get pixelWidth(): number {
    return this.metrics[3]!;
  }

  get pixelHeight(): number {
    return this.metrics[4]!;
  }

  private readMetrics(): void {
    this.ffi.periberri_window_metrics(toUint8(this.metrics));
    this.width = this.metrics[0]!;
    this.height = this.metrics[1]!;
    this.dpr = this.metrics[2]!;
  }

  private tick(): void {
    if (!this.open) return;
    const wait = Math.max(0, FRAME_INTERVAL_MS - (performance.now() - this.lastTick));
    beginSpan(PUMP_SPAN);
    const status = this.ffi.periberri_window_pump(wait);
    endSpan(PUMP_SPAN);
    if ((status & 1) === 0) {
      this.destroy();
      return;
    }
    if ((status & 2) !== 0) {
      this.readMetrics();
      const size: WindowSize = { width: this.width, height: this.height, dpr: this.dpr };
      for (const cb of this.resizeListeners) cb(size);
    }
    this.lastTick = performance.now();
    beginSpan(FRAME_SPAN);
    if (this.pendingFrames.size > 0) {
      const batch = Array.from(this.pendingFrames.values());
      this.pendingFrames.clear();
      for (const cb of batch) cb(this.lastTick);
    }
    this.loopCb?.(this.lastTick);
    this.afterFrame?.();
    endSpan(FRAME_SPAN);
    setTimeout(() => this.tick(), 0);
  }

  setTitle(title: string): void {
    this.title = title;
    this.ffi.periberri_window_set_title(encodeText(title));
  }

  getTitle(): string {
    return this.title;
  }

  setFullscreen(fullscreen: boolean): void {
    this.ffi.periberri_window_set_fullscreen(fullscreen ? 1 : 0);
  }

  isFullscreen(): boolean {
    return this.ffi.periberri_window_is_fullscreen() === 1;
  }

  onResize(cb: (size: WindowSize) => void): () => void {
    this.resizeListeners.add(cb);
    return () => {
      this.resizeListeners.delete(cb);
    };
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
      if (this.loopCb === cb) this.loopCb = null;
    };
  }

  destroy(): void {
    if (!this.open) return;
    this.open = false;
    this.pendingFrames.clear();
    this.loopCb = null;
    this.afterFrame = null;
    this.resizeListeners.clear();
    this.ffi.periberri_window_close();
  }
}

const textDecoder = new TextDecoder();

/**
 * Appends to `events` the lines that `encode_frame_input_events` in `native/periberri-wgpu` writes.
 * Lines of an unknown kind are skipped.
 */
function appendNativeInputEvents(encoded: string, events: InputDeviceEvent[]): void {
  if (encoded === '') return;
  const lines = encoded.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const fields = lines[i]!.split(' ');
    const kind = fields[0];
    const first = fields[1] ?? '';
    if (kind === 'kd' || kind === 'kr') {
      events.push({ type: 'keyDown', code: first as KeyCode, repeat: kind === 'kr' });
    } else if (kind === 'ku') {
      events.push({ type: 'keyUp', code: first as KeyCode });
    } else if (kind === 'tx' || kind === 'cp') {
      // The text may have spaces of its own.
      events.push({ type: kind === 'tx' ? 'text' : 'composition', text: lines[i]!.slice(3) });
    } else if (kind === 'md' || kind === 'mu') {
      events.push({
        type: kind === 'md' ? 'mouseDown' : 'mouseUp',
        button: Number(first),
        x: Number(fields[2]),
        y: Number(fields[3]),
      });
    } else if (kind === 'ts' || kind === 'te' || kind === 'tc') {
      events.push({
        type: kind === 'ts' ? 'touchStart' : kind === 'te' ? 'touchEnd' : 'touchCancel',
        id: Number(first),
        x: Number(fields[2]),
        y: Number(fields[3]),
      });
    }
  }
}

/** How many fingers one frame can report. iPads follow up to 11. */
const MAX_TOUCHES = 16;

/** `InputDevice` of the native window. Gamepads are not reported, and touches only on iOS. */
export class NativeInputDevice implements InputDevice {
  mouseX = 0;
  mouseY = 0;
  mouseDeltaX = 0;
  mouseDeltaY = 0;
  wheelDeltaX = 0;
  wheelDeltaY = 0;
  pointerLocked = false;

  private readonly ffi: NativeFfiBindings;
  private readonly snapshot = new Float64Array(8);
  private keyBuffer = new Uint8Array(256);
  private eventBuffer = new Uint8Array(1024);
  /** `[id, x, y, pressure]` for each finger. */
  private readonly touchValues = new Float64Array(MAX_TOUCHES * 4);
  private keys: KeyCode[] = [];
  private touches: TouchPoint[] = [];
  private readonly touchMouse = new TouchMouse();
  private touchHoldsButton = false;
  private frameEvents: InputDeviceEvent[] = [];
  private buttons = 0;
  private masked = false;

  constructor(ffi: NativeFfiBindings) {
    this.ffi = ffi;
  }

  isKeyDown(code: KeyCode): boolean {
    if (this.masked) return false;
    return this.keys.includes(code);
  }

  getPressedKeys(): readonly KeyCode[] {
    if (this.masked) return [];
    return this.keys;
  }

  isMouseButtonDown(button: number): boolean {
    if (this.masked) return false;
    return (this.buttons & (1 << button)) !== 0 || (button === 0 && this.touchHoldsButton);
  }

  requestPointerLock(): void {
    this.ffi.periberri_input_set_pointer_lock(1);
  }

  exitPointerLock(): void {
    this.ffi.periberri_input_set_pointer_lock(0);
  }

  getGamepads(): readonly GamepadSnapshot[] {
    return [];
  }

  getTouches(): readonly TouchPoint[] {
    if (this.masked) return [];
    return this.touches;
  }

  getFrameEvents(): readonly InputDeviceEvent[] {
    if (this.masked) return [];
    return this.frameEvents;
  }

  preventBrowserDefaults(): void {
    // The native window has no browser defaults.
  }

  setTouchAreas(areas: readonly TouchArea[]): void {
    this.touchMouse.setAreas(areas);
  }

  setTextInput(field: TextInputField | null): void {
    const { x, y, width, height } = field ?? { x: 0, y: 0, width: 0, height: 0 };
    this.ffi.periberri_input_set_text_input(!field ? 0 : field.kind === 'text' ? 1 : 2, x, y, width, height);
  }

  setMasked(masked: boolean): void {
    this.masked = masked;
  }

  isMasked(): boolean {
    return this.masked;
  }

  poll(): void {
    const s = this.snapshot;
    const [oldX, oldY] = [s[0]!, s[1]!];
    this.ffi.periberri_input_snapshot(toUint8(s));
    // A mouse that rests leaves the position to the finger that last acted as one.
    if (s[0] !== oldX || s[1] !== oldY) {
      this.mouseX = s[0]!;
      this.mouseY = s[1]!;
    }
    this.mouseDeltaX += s[2]!;
    this.mouseDeltaY += s[3]!;
    this.wheelDeltaX += s[4]!;
    this.wheelDeltaY += s[5]!;
    this.buttons = s[6]!;
    this.pointerLocked = s[7] === 1;

    let length = this.ffi.periberri_input_keys(this.keyBuffer);
    if (length > this.keyBuffer.length) {
      this.keyBuffer = new Uint8Array(length);
      length = this.ffi.periberri_input_keys(this.keyBuffer);
    }
    this.keys = length === 0 ? [] : textDecoder.decode(this.keyBuffer.subarray(0, length)).split(',') as KeyCode[];

    let eventLength = this.ffi.periberri_input_events(this.eventBuffer);
    if (eventLength > this.eventBuffer.length) {
      this.eventBuffer = new Uint8Array(eventLength);
      eventLength = this.ffi.periberri_input_events(this.eventBuffer);
    }
    const events: InputDeviceEvent[] = [];
    appendNativeInputEvents(textDecoder.decode(this.eventBuffer.subarray(0, eventLength)), events);
    for (const event of events) this.addEvent(event);

    const values = this.touchValues;
    const touchCount = Math.min(MAX_TOUCHES, this.ffi.periberri_input_touches(toUint8(values)));
    this.touches = [];
    for (let i = 0; i < touchCount * 4; i += 4) {
      this.touches.push({ id: values[i]!, x: values[i + 1]!, y: values[i + 2]!, pressure: values[i + 3]! });
    }
    const finger = this.touches.find(({ id }) => this.touchMouse.isFinger(id));
    if (finger) this.moveMouseTo(finger);
  }

  /** Adds an event of the window, and the mouse event it stands for as well. */
  private addEvent(event: InputDeviceEvent): void {
    this.frameEvents.push(event);
    if (event.type !== 'touchStart' && event.type !== 'touchEnd' && event.type !== 'touchCancel') return;
    const mouseEvent = this.touchMouse.translate(event);
    if (!mouseEvent) return;
    this.frameEvents.push(mouseEvent);
    this.touchHoldsButton = mouseEvent.type === 'mouseDown';
    this.moveMouseTo(mouseEvent);
  }

  private moveMouseTo({ x, y }: { readonly x: number; readonly y: number }): void {
    this.mouseX = x;
    this.mouseY = y;
  }

  endFrame(): void {
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.wheelDeltaX = 0;
    this.wheelDeltaY = 0;
    this.frameEvents = [];
  }

  destroy(): void {
    this.frameEvents = [];
    this.keys = [];
    this.touches = [];
    this.buttons = 0;
  }
}

/** How often to ask whether a file is decoded. */
const DECODE_POLL_MS = 10;

/** Plays on the default output of the system. The window calls `endFrame` after each frame. */
export class NativeAudioSink implements AudioSink {
  running = false;

  private readonly ffi: NativeAudioBindings;
  private onFrame: ((seconds: number) => void) | null = null;
  private lastFrameAt = 0;

  constructor(ffi: NativeAudioBindings) {
    this.ffi = ffi;
  }

  startMixer(onFrame: (seconds: number) => void): PlatformMixer | null {
    if (this.ffi.periberri_audio_mixer_open(AUDIO_SAMPLE_RATE) === 0) return null;
    this.onFrame = onFrame;
    this.lastFrameAt = performance.now();
    this.running = true;
    return new NativeMixer(this.ffi);
  }

  endFrame(): void {
    if (!this.running) return;
    this.ffi.periberri_audio_mixer_check_output();
    const now = performance.now();
    this.onFrame?.((now - this.lastFrameAt) / 1000);
    this.lastFrameAt = now;
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.onFrame = null;
    this.ffi.periberri_audio_mixer_close();
  }

  destroy(): void {
    this.stop();
  }

  async decode(file: Uint8Array): Promise<DecodedAudio> {
    const handle = this.ffi.periberri_audio_decode(file, AUDIO_SAMPLE_RATE);
    let frames = this.ffi.periberri_audio_decoded_frames(handle);
    while (frames === -1) {
      await new Promise((resolve) => setTimeout(resolve, DECODE_POLL_MS));
      frames = this.ffi.periberri_audio_decoded_frames(handle);
    }
    if (frames < 0) throw new Error('The sound file cannot be read. Native games read Ogg Vorbis');
    const samples = new Float32Array(frames * 2);
    this.ffi.periberri_audio_take_decoded(handle, toUint8(samples));
    return { left: samples.subarray(0, frames), right: samples.subarray(frames) };
  }
}

// ---------------------------------------------------------------------------
// NodeFsAssetStorage (atomic tmp+rename .psav persistence + local .pak reads)
// ---------------------------------------------------------------------------

function sanitizeSlotName(slot: string): string {
  const safe = slot.replace(/[^a-zA-Z0-9._-]/g, '_');
  return safe.endsWith('.psav') ? safe : `${safe}.psav`;
}

export class NodeFsAssetStorage implements AssetStorage {
  private readonly pakDir: string;
  private readonly saveDir: string;
  private readonly ffi?: NativeFfiBindings;

  constructor(options: { pakDir: string; saveDir: string; ffi?: NativeFfiBindings }) {
    this.pakDir = options.pakDir;
    this.saveDir = options.saveDir;
    this.ffi = options.ffi;
  }

  async readPak(pakPath: string): Promise<Uint8Array> {
    if (this.ffi?.periberri_fs_read_pak) {
      return this.ffi.periberri_fs_read_pak(pakPath);
    }
    const full = path.isAbsolute(pakPath) ? pakPath : path.join(this.pakDir, pakPath);
    const buf = await fs.readFile(full);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async readPakRange(pakPath: string, offset: number, length: number): Promise<Uint8Array> {
    if (this.ffi?.periberri_fs_read_pak_range) {
      return this.ffi.periberri_fs_read_pak_range(pakPath, offset, length);
    }
    const full = path.isAbsolute(pakPath) ? pakPath : path.join(this.pakDir, pakPath);
    const handle = await fs.open(full, 'r');
    try {
      const out = new Uint8Array(length);
      const { bytesRead } = await handle.read(out, 0, length, offset);
      return out.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async writeSave(slot: string, data: Uint8Array): Promise<void> {
    if (this.ffi?.periberri_fs_write_save) {
      this.ffi.periberri_fs_write_save(slot, data);
      return;
    }
    await fs.mkdir(this.saveDir, { recursive: true });
    const fileName = sanitizeSlotName(slot);
    const targetPath = path.join(this.saveDir, fileName);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    const fh = await fs.open(tmpPath, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmpPath, targetPath);
  }

  async readSave(slot: string): Promise<Uint8Array | null> {
    if (this.ffi?.periberri_fs_read_save) {
      return this.ffi.periberri_fs_read_save(slot);
    }
    const targetPath = path.join(this.saveDir, sanitizeSlotName(slot));
    try {
      const buf = await fs.readFile(targetPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async deleteSave(slot: string): Promise<void> {
    if (this.ffi?.periberri_fs_delete_save) {
      this.ffi.periberri_fs_delete_save(slot);
      return;
    }
    const targetPath = path.join(this.saveDir, sanitizeSlotName(slot));
    try {
      await fs.unlink(targetPath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  async listSaves(): Promise<string[]> {
    if (this.ffi?.periberri_fs_list_saves) {
      return this.ffi.periberri_fs_list_saves().slice().sort();
    }
    try {
      const entries = await fs.readdir(this.saveDir);
      return entries
        .filter((name) => name.endsWith('.psav'))
        .map((name) => name.slice(0, -5))
        .sort();
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// NativeNetTransport (Node / Perry fetch + WebSocket + FFI/Loopback PeerChannel)
// ---------------------------------------------------------------------------

export class NativeNetTransport implements NetTransport {
  private readonly ffi?: NativeFfiBindings;

  constructor(ffi?: NativeFfiBindings) {
    this.ffi = ffi;
  }

  fetch(input: RequestInfo, init?: HttpRequestInit): Promise<HttpResponse> {
    return fetchHttp(input, init, this.ffi);
  }

  connectWebSocket(url: string, protocols?: string[]): WebSocketChannel {
    return connectWebSocket(url, protocols, this.ffi);
  }

  createPeerChannel(localPeerId: string): PeerChannel {
    if (this.ffi?.periberri_net_peer_send && this.ffi?.periberri_net_peer_poll) {
      const sendFn = this.ffi.periberri_net_peer_send;
      const pollFn = this.ffi.periberri_net_peer_poll;
      const listeners = new Set<(packet: { peerId: string; channel: ReliabilityMode; data: Uint8Array }) => void>();
      return {
        localPeerId,
        send(peerId, data, channel) {
          sendFn(peerId, data, channel === 'reliable');
        },
        broadcast(data, channel) {
          sendFn('*', data, channel === 'reliable');
        },
        poll() {
          const raw = pollFn();
          const out = raw.map((p) => ({
            peerId: p.peerId,
            channel: (p.reliable ? 'reliable' : 'unreliable') as ReliabilityMode,
            data: p.data,
          }));
          for (let i = 0; i < out.length; i++) {
            const pkt = out[i]!;
            for (const cb of listeners) cb(pkt);
          }
          return out;
        },
        onPacket(cb) {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        close() {
          listeners.clear();
        },
      };
    }
    return createLoopbackTransportPair(localPeerId, `${localPeerId}-remote`).a;
  }

  connectPeer(): PeerConnection {
    throw new Error('Direct peer connections are only available on the Web.');
  }
}

function hasAudio(ffi: NativeFfiBindings): ffi is NativeFfiBindings & NativeAudioBindings {
  return ffi.periberri_audio_mixer_open !== undefined;
}

export interface NativeHalOptions {
  readonly ffi?: NativeFfiBindings;
  readonly width?: number;
  readonly height?: number;
  readonly dpr?: number;
  /** Width over height that the game keeps in a desktop window, with bars beside it. Without it, the game fills the window. */
  readonly aspectRatio?: number;
  /** Color of the bars as `0xrrggbb`. Black by default. */
  readonly letterboxColor?: number;
  /** Height at the top of the window that the game leaves to its title bar, in layout units. */
  readonly titleBarInset?: number;
  readonly title?: string;
  readonly pakDir?: string;
  readonly saveDir?: string;
}

/**
 * Creates a Native HAL bundle. With `ffi` it opens a real window drawn by wgpu; without it,
 * as under Node tests, it falls back to the headless devices plus Node fs/fetch.
 */
export function createNativeHal(options: NativeHalOptions = {}): HalBundle {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const dpr = options.dpr ?? 1;
  const title = options.title ?? 'PeriBerri';
  const ffi = options.ffi;

  let gpu: GpuDevice;
  let windowSurface: WindowSurface;
  let input: InputDevice;
  let audio: AudioSink = new HeadlessAudioSink();
  let unsubResize = (): void => {};
  if (ffi) {
    const { aspectRatio = 0, letterboxColor = 0, titleBarInset = 0 } = options;
    if (ffi.periberri_window_open(width, height, aspectRatio, letterboxColor, titleBarInset, encodeText(title)) !== 1) {
      throw new Error('periberri-wgpu failed to open the window; the reason is printed on stderr');
    }
    const nativeWindow = new NativeWindowSurface(ffi, title);
    const nativeGpu = new NativeGpuDevice(ffi, nativeWindow.pixelWidth, nativeWindow.pixelHeight);
    unsubResize = nativeWindow.onResize(() => {
      nativeGpu.resize(nativeWindow.pixelWidth, nativeWindow.pixelHeight);
    });
    gpu = nativeGpu;
    windowSurface = nativeWindow;
    input = new NativeInputDevice(ffi);
    if (hasAudio(ffi)) {
      const speakers = new NativeAudioSink(ffi);
      nativeWindow.afterFrame = () => speakers.endFrame();
      audio = speakers;
    }
  } else {
    gpu = new HeadlessGpuDevice(width, height);
    windowSurface = new HeadlessWindowSurface(width, height, dpr, title);
    input = new HeadlessInputDevice();
  }
  const net: NetTransport = new NativeNetTransport(ffi);
  const storage: AssetStorage = new NodeFsAssetStorage({
    pakDir: options.pakDir ?? process.cwd(),
    saveDir: options.saveDir ?? path.join(process.cwd(), '.periberri-saves'),
    ffi,
  });

  return {
    gpu,
    window: windowSurface,
    input,
    audio,
    net,
    storage,
    page: null,
    processorCount: os.availableParallelism(),
    createWorkerPool(handler: InlineWorkerHandler, bufferByteLength?: number): WorkerPool {
      return new InlineWorkerPool(handler, bufferByteLength);
    },
    destroy(): void {
      unsubResize();
      audio.destroy();
      input.destroy();
      gpu.destroy();
      windowSurface.destroy();
    },
  };
}
