/// <reference types="node" />

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  GpuBufferUsage,
  GpuTextureUsage,
  HeadlessAudioSink,
  HeadlessGpuDevice,
  HeadlessInputDevice,
  HeadlessWindowSurface,
  InlineWorkerPool,
  MemoryAssetStorage,
  WORKER_IN_FLIGHT,
  createLoopbackTransportPair,
} from './index.ts';
import { NativeAudioSink, createNativeHal, type NativeAudioBindings, type NativeFfiBindings } from './native/index.ts';

describe('@periberri/hal', () => {
  it('refuses commands whose bind groups or buffers a real device would refuse', () => {
    const gpu = new HeadlessGpuDevice(100, 100);
    const shader = gpu.createShaderModule({ code: '' });
    const pipeline = gpu.createRenderPipeline({ label: 'a', shader });
    const other = gpu.createRenderPipeline({ label: 'b', shader });
    const bindGroup = gpu.createBindGroup({ pipeline, entries: [] });
    const buffer = gpu.createBuffer({ size: 4, usage: GpuBufferUsage.VERTEX });
    const drawWith = (used: typeof pipeline, beforeSubmit = (): void => {}): void => {
      const encoder = gpu.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [] });
      pass.setPipeline(used);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, buffer);
      pass.draw(3);
      pass.end();
      beforeSubmit();
      gpu.submit([encoder.finish()]);
    };
    expect(() => drawWith(pipeline)).not.toThrow();
    expect(() => drawWith(other)).toThrow(/layout of pipeline "b"/);
    expect(() => drawWith(pipeline, () => gpu.destroyBuffer(buffer))).toThrow(/Buffer .* destroyed/);
    expect(() => drawWith(pipeline, () => gpu.destroyBindGroup(bindGroup))).toThrow(/Bind group .* destroyed/);
  });

  it('records commands and manages buffer/texture data in HeadlessGpuDevice', () => {
    const gpu = new HeadlessGpuDevice(800, 600);
    const vbo = gpu.createBuffer({
      label: 'quad-verts',
      size: 16,
      usage: GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST | GpuBufferUsage.COPY_SRC,
    });
    const staging = gpu.createBuffer({
      size: 16,
      usage: GpuBufferUsage.COPY_DST,
    });
    const payload = new Float32Array([1, 2, 3, 4]);
    gpu.writeBuffer(vbo, payload);
    expect(new Float32Array(gpu.readBuffer(vbo).buffer)).toEqual(payload);

    const tex = gpu.createTexture({
      width: 2,
      height: 2,
      format: 'rgba8unorm',
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
    });
    const pixels = new Uint8Array(16).fill(0xab);
    gpu.writeTexture(tex, pixels, 2, 2);
    expect(gpu.readTexture(tex)).toEqual(pixels);

    const shader = gpu.createShaderModule({ code: '@vertex fn vs_main() {}' });
    const pipeline = gpu.createRenderPipeline({ shader });

    const encoder = gpu.createCommandEncoder();
    encoder.copyBufferToBuffer(vbo, 0, staging, 0, 16);
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          texture: gpu.getCurrentTexture(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vbo);
    pass.draw(6, 4);
    pass.end();
    const cmd = encoder.finish();

    gpu.submit([cmd]);
    gpu.present();

    expect(gpu.presentCount).toBe(1);
    expect(new Float32Array(gpu.readBuffer(staging).buffer)).toEqual(payload);
    expect(
      gpu.submittedCommands.some((c) => c.op === 'draw' && c.vertexCount === 6 && c.instanceCount === 4),
    ).toBe(true);
  });

  it('handles WindowSurface resize, continuousPresent, and InputDevice masking', () => {
    const win = new HeadlessWindowSurface(1280, 720, 2);
    let resized: { width: number; height: number; dpr: number } | null = null;
    win.onResize((s) => {
      resized = s;
    });
    win.continuousPresent = true;
    win.simulateResize(1920, 1080, 2);
    expect(resized).toEqual({ width: 1920, height: 1080, dpr: 2 });
    expect(win.continuousPresent).toBe(true);

    const input = new HeadlessInputDevice();
    input.setKey('KeyW', true);
    input.addMouseDelta(12, -4);
    expect(input.isKeyDown('KeyW')).toBe(true);
    input.setMasked(true);
    expect(input.isKeyDown('KeyW')).toBe(false);
    input.setMasked(false);
    expect(input.isKeyDown('KeyW')).toBe(true);
    input.endFrame();
    expect(input.mouseDeltaX).toBe(0);
    expect(input.mouseDeltaY).toBe(0);
  });

  it('lets time pass for the sounds of HeadlessAudioSink only when it is told to', () => {
    const sink = new HeadlessAudioSink();
    const frames: number[] = [];
    const mixer = sink.startMixer((seconds) => frames.push(seconds));
    const samples = new Float32Array(4800).fill(0.5);
    const clip = mixer.addClip({ left: samples, right: samples }, 48000);
    const stream = { bus: 4, gain: 0.5, pan: 0, loop: null, offsetSec: 0, hall: null };
    expect(mixer.playStream(9, stream)).toBe(0);
    const once = mixer.playStream(clip, stream);
    const looped = mixer.playStream(clip, { ...stream, bus: 0, loop: { startSec: 0, endSec: 0.1 } });
    sink.advance(0.05);
    expect(mixer.speakerLevel(4)).toBeCloseTo(0.25);
    expect(mixer.takeEnded()).toBe(0);
    sink.advance(0.05);
    expect([mixer.takeEnded(), mixer.takeEnded(), mixer.speakerLevel(4)]).toEqual([once, 0, 0]);
    mixer.fadeStream(looped, 0, 0.02, true);
    sink.advance(0.03);
    expect([mixer.takeEnded(), sink.voiceCount]).toEqual([looped, 0]);
    expect(frames).toEqual([0.05, 0.05, 0.03]);
  });

  it('enforces IN_FLIGHT = 2 ping-pong buffer ownership in InlineWorkerPool', () => {
    const pool = new InlineWorkerPool((input, output) => {
      for (let i = 0; i < input.length; i++) {
        output[i] = (input[i]! + 1) & 0xff;
      }
      return input.length;
    }, 256);

    expect(pool.inFlightLimit).toBe(WORKER_IN_FLIGHT);
    const b1 = pool.acquireBuffer();
    const b2 = pool.acquireBuffer();
    const b3 = pool.acquireBuffer();
    expect(b1).not.toBeNull();
    expect(b2).not.toBeNull();
    expect(b3).toBeNull();

    new Uint8Array(b1!, 0, 3).set([10, 20, 30]);
    new Uint8Array(b2!, 0, 2).set([1, 2]);
    const j1 = pool.submit(b1!, 3);
    const j2 = pool.submit(b2!, 2);
    expect(pool.pendingCount).toBe(2);

    const responses = pool.pollResponses();
    expect(responses.length).toBe(2);
    expect(responses[0]!.jobId).toBe(j1);
    expect(new Uint8Array(responses[0]!.buffer, 0, responses[0]!.byteLength)).toEqual(
      new Uint8Array([11, 21, 31]),
    );
    expect(responses[1]!.jobId).toBe(j2);
    expect(new Uint8Array(responses[1]!.buffer, 0, responses[1]!.byteLength)).toEqual(new Uint8Array([2, 3]));

    pool.releaseBuffer(responses[0]!.buffer);
    pool.releaseBuffer(responses[1]!.buffer);
    const reused = pool.acquireBuffer();
    expect(reused === b1 || reused === b2).toBe(true);
  });

  it('delivers reliable ordered & unreliable packets over createLoopbackTransportPair', () => {
    const pair = createLoopbackTransportPair('host', 'client', {
      latencyTicks: 2,
      unreliableDropRate: 0.5,
      seed: 1337,
    });

    for (let i = 0; i < 10; i++) {
      pair.a.send('client', new Uint8Array([i]), 'reliable');
      pair.a.send('client', new Uint8Array([100 + i]), 'unreliable');
    }

    pair.step();
    expect(pair.b.poll().length).toBe(0);

    pair.step();
    const received = pair.b.poll();
    const reliableVals = received.filter((p) => p.channel === 'reliable').map((p) => p.data[0]);
    const unreliableVals = received.filter((p) => p.channel === 'unreliable').map((p) => p.data[0]);

    expect(reliableVals).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(unreliableVals.length).toBeLessThan(10);
    expect(unreliableVals.length).toBeGreaterThan(0);
  });

  it('supports MemoryAssetStorage and Native HAL Node fs atomic saves', async () => {
    const mem = new MemoryAssetStorage();
    mem.registerPak('boot.pak', new Uint8Array([0, 1, 2, 3, 4, 5]));
    expect(await mem.readPakRange('boot.pak', 2, 3)).toEqual(new Uint8Array([2, 3, 4]));
    await mem.writeSave('slot_001', new Uint8Array([9, 8, 7]));
    expect(await mem.readSave('slot_001')).toEqual(new Uint8Array([9, 8, 7]));
    expect(await mem.listSaves()).toEqual(['slot_001']);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'periberri-hal-test-'));
    try {
      const hal = createNativeHal({ pakDir: tmpDir, saveDir: path.join(tmpDir, 'saves') });
      await hal.storage.writeSave('slot_002', new Uint8Array([42, 43]));
      expect(await hal.storage.readSave('slot_002')).toEqual(new Uint8Array([42, 43]));
      expect(await hal.storage.listSaves()).toEqual(['slot_002']);
      await hal.storage.deleteSave('slot_002');
      expect(await hal.storage.readSave('slot_002')).toBeNull();
      hal.destroy();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('opens a native window with the aspect ratio and the color of the bars, and without a ratio by default', () => {
    const opened: number[][] = [];
    const ffi = {
      periberri_window_open: (width: number, height: number, aspectRatio: number, letterboxColor: number, titleBarInset: number) => {
        opened.push([width, height, aspectRatio, letterboxColor, titleBarInset]);
        return 0;
      },
    } as Partial<NativeFfiBindings> as NativeFfiBindings;
    expect(() => createNativeHal({ ffi, aspectRatio: 0.5625, letterboxColor: 0x101820, titleBarInset: 32 })).toThrow('failed to open');
    expect(() => createNativeHal({ ffi })).toThrow('failed to open');
    expect(opened).toEqual([
      [1280, 720, 0.5625, 0x101820, 32],
      [1280, 720, 0, 0, 0],
    ]);
  });

  it('follows the pixel ratio of a native window whose logical size stays the same', () => {
    vi.useFakeTimers();
    let ratio = 1;
    let reported = 0;
    const gpuSizes: number[][] = [];
    const ffi = {
      periberri_window_open: () => 1,
      // Bit 0: still open. Bit 1: the size or the ratio differs from the last call.
      periberri_window_pump: () => {
        const changed = ratio !== reported;
        reported = ratio;
        return changed ? 3 : 1;
      },
      periberri_window_metrics: (out: Uint8Array) => {
        new Float64Array(out.buffer).set([300, 150, ratio, 300 * ratio, 150 * ratio]);
      },
      periberri_window_close: () => {},
      periberri_gpu_resize: (width: number, height: number) => gpuSizes.push([width, height]),
      periberri_gpu_preferred_format: () => 0,
      periberri_input_set_pointer_lock: () => {},
    } as Partial<NativeFfiBindings> as NativeFfiBindings;
    try {
      const hal = createNativeHal({ ffi });
      vi.advanceTimersByTime(20);
      const ratios: number[] = [];
      hal.window.onResize((size) => ratios.push(size.dpr));
      ratio = 2;
      vi.advanceTimersByTime(20);
      expect(ratios).toEqual([2]);
      expect([hal.window.width, hal.window.height, hal.window.dpr]).toEqual([300, 150, 2]);
      expect([hal.gpu.width, hal.gpu.height]).toEqual([600, 300]);
      expect(gpuSizes.at(-1)).toEqual([600, 300]);
      hal.window.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** The functions of `periberri-audio` without a device. */
const SILENT_AUDIO: NativeAudioBindings = {
  periberri_audio_decode: () => 0,
  periberri_audio_decoded_frames: () => -2,
  periberri_audio_take_decoded: () => {},
  periberri_audio_mixer_open: () => 1,
  periberri_audio_mixer_close: () => {},
  periberri_audio_mixer_check_output: () => {},
  periberri_audio_mixer_add_clip: () => 1,
  periberri_audio_mixer_remove_clip: () => {},
  periberri_audio_mixer_set_master_gain: () => {},
  periberri_audio_mixer_set_bus_gain: () => {},
  periberri_audio_mixer_speaker_level: () => 0,
  periberri_audio_mixer_set_room: () => {},
  periberri_audio_mixer_set_distance_model: () => {},
  periberri_audio_mixer_set_ears: () => {},
  periberri_audio_mixer_play_stream: () => 1,
  periberri_audio_mixer_fade_stream: () => {},
  periberri_audio_mixer_play_placed: () => 1,
  periberri_audio_mixer_update_placed: () => {},
  periberri_audio_mixer_stop_placed: () => {},
  periberri_audio_mixer_take_ended: () => 0,
};

describe('NativeAudioSink', () => {
  it('waits for a file to be decoded, and rejects one that cannot be read', async () => {
    const answers = [-1, -1, 2, -2];
    const sink = new NativeAudioSink({
      ...SILENT_AUDIO,
      periberri_audio_decode: () => 1,
      periberri_audio_decoded_frames: () => answers.shift()!,
      periberri_audio_take_decoded: (_handle, out) => out.set(new Uint8Array(new Float32Array([1, 2, 3, 4]).buffer)),
    });
    const { left, right } = await sink.decode(new Uint8Array(1));
    expect([...left, ...right]).toEqual([1, 2, 3, 4]);
    await expect(sink.decode(new Uint8Array(1))).rejects.toThrow('Ogg Vorbis');
  });

  it('leaves the mixing to the native mixer, and writes the values in its order', () => {
    const calls: unknown[] = [];
    const numbers = (bytes: Uint8Array): number[] => [...new Float64Array(bytes.slice().buffer)];
    const sink = new NativeAudioSink({
      ...SILENT_AUDIO,
      periberri_audio_mixer_add_clip: (left, right) => {
        calls.push([left.length, right.length]);
        return 7;
      },
      periberri_audio_mixer_play_stream: (clip, values) => {
        calls.push([clip, ...numbers(values)]);
        return 1;
      },
      periberri_audio_mixer_play_placed: (clip, values) => {
        calls.push([clip, ...numbers(values)]);
        return 2;
      },
      periberri_audio_mixer_close: () => calls.push('closed'),
    });
    let frames = 0;
    const mixer = sink.startMixer(() => frames++)!;
    expect(sink.running).toBe(true);
    sink.endFrame();
    expect(frames).toBe(1);

    const left = new Float32Array(3);
    mixer.addClip({ left, right: left }, 48000);
    mixer.addClip({ left, right: new Float32Array(3) }, 48000);
    const loop = { startSec: 1, endSec: 2 };
    mixer.playStream(7, { bus: 3, gain: 0.5, pan: -1, loop, offsetSec: 4, hall: { impulse: 5, dry: 0.6, wet: 0.7 } });
    const sound = { gain: 0.5, rate: 2, reverbSend: 0.1, cutoffHz: 900, throughGain: 0.4 };
    mixer.playPlaced(7, { ...sound, at: [1, 2, 3], loop, delaySec: 0.2, fadeInSec: 0.3, echoDetour: undefined });
    sink.stop();
    sink.endFrame();
    expect(calls).toEqual([
      [12, 0],
      [12, 12],
      [7, 3, 0.5, -1, 1, 1, 2, 4, 5, 0.6, 0.7],
      [7, 1, 1, 2, 3, 0.5, 2, 0.1, 900, 0.4, 1, 1, 2, 0.2, 0.3, -1],
      'closed',
    ]);
    expect(frames).toBe(1);
  });
});
