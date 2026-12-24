/**
 * Utterance-head Snapshot Ring Buffer, Clean Checkpoint Save (`.psav`),
 * and Backlog Jump (Time-Travel Rewind) for `@periberri/novel`.
 */

import type { WorldStore } from '@periberri/core';
import type { DialogueRunner } from '@periberri/dialogue';
import {
  PSAV_MAGIC,
  Reader,
  Writer,
  computeShapeHash,
  packEnvelope,
  unpackEnvelope,
} from '@periberri/net';
import { DialogueConfig } from './schemas.ts';

const NOVEL_SAVE_VERSION = 1;
const NOVEL_SAVE_SHAPE_HASH = computeShapeHash('periberri-novel-clean-slot', NOVEL_SAVE_VERSION);

export interface UtteranceCheckpoint {
  readonly seq: number;
  readonly slotIndex: number;
  readonly channelId: string;
  readonly lineId: string;
  readonly lineIdHash: number;
  readonly chapterTitle: string;
  readonly speakerName: string;
  readonly previewText: string;
  readonly timestampMs: number;
  readonly storeSessionBytes: Uint8Array;
  readonly runnerBytes: Uint8Array;
}

export interface CaptureCheckpointParams {
  readonly seq: number;
  readonly channelId: string;
  readonly lineId: string;
  readonly lineIdHash: number;
  readonly chapterTitle: string;
  readonly speakerName: string;
  readonly previewText: string;
  readonly timestampMs?: number;
}

/**
 * Fixed-capacity ring buffer storing utterance-head `WorldStore` (`lifetime: 'session'`)
 * + `DialogueRunner` snapshots for clean mid-transition saves and instant Backlog Jump rewind.
 */
export class CheckpointRingBuffer {
  readonly capacity: number;
  private readonly slots: Array<UtteranceCheckpoint | null>;
  private writeCursor = 0;
  private latestSlotIndex = -1;

  constructor(capacity = 64) {
    if (capacity < 1) {
      throw new Error(`CheckpointRingBuffer capacity must be >= 1, got ${capacity}`);
    }
    this.capacity = capacity;
    this.slots = new Array<UtteranceCheckpoint | null>(capacity).fill(null);
  }

  /**
   * Reserves the next ring slot index so `BacklogTable` can record `snapshotSlot` BEFORE
   * `store.saveLifetime('session')` is serialized into that slot.
   */
  peekNextSlotIndex(): number {
    return this.writeCursor % this.capacity;
  }

  capture(
    store: WorldStore,
    runner: DialogueRunner,
    params: CaptureCheckpointParams,
  ): UtteranceCheckpoint {
    const slotIndex = this.writeCursor % this.capacity;
    this.writeCursor += 1;

    const storeSessionBytes = store.saveLifetime('session');
    const runnerBytes = runner.serialize();

    const cp: UtteranceCheckpoint = {
      seq: params.seq,
      slotIndex,
      channelId: params.channelId,
      lineId: params.lineId,
      lineIdHash: params.lineIdHash,
      chapterTitle: params.chapterTitle,
      speakerName: params.speakerName,
      previewText: params.previewText,
      timestampMs: params.timestampMs ?? Date.now(),
      storeSessionBytes,
      runnerBytes,
    };

    this.slots[slotIndex] = cp;
    this.latestSlotIndex = slotIndex;
    return cp;
  }

  getLatest(): UtteranceCheckpoint | null {
    if (this.latestSlotIndex < 0) return null;
    return this.slots[this.latestSlotIndex] ?? null;
  }

  getBySeq(seq: number): UtteranceCheckpoint | null {
    for (let i = 0; i < this.slots.length; i++) {
      const cp = this.slots[i];
      if (cp && cp.seq === seq) return cp;
    }
    return null;
  }

  /** Makes `checkpoint` the latest one and forgets those after it, which a rewind to it undoes. */
  rewindTo(checkpoint: UtteranceCheckpoint): void {
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i] && this.slots[i]!.seq > checkpoint.seq) this.slots[i] = null;
    }
    this.latestSlotIndex = checkpoint.slotIndex;
  }

  getBySlot(slotIndex: number, expectedSeq?: number): UtteranceCheckpoint | null {
    if (slotIndex < 0 || slotIndex >= this.capacity) return null;
    const cp = this.slots[slotIndex];
    if (!cp) return null;
    if (expectedSeq !== undefined && cp.seq !== expectedSeq) return null;
    return cp;
  }

  list(): UtteranceCheckpoint[] {
    const out: UtteranceCheckpoint[] = [];
    for (let i = 0; i < this.slots.length; i++) {
      const cp = this.slots[i];
      if (cp) out.push(cp);
    }
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  clear(): void {
    this.slots.fill(null);
    this.writeCursor = 0;
    this.latestSlotIndex = -1;
  }
}

export interface SaveSlotMeta {
  readonly slotId: string;
  readonly savedAtMs?: number;
  readonly thumbnailBytes?: Uint8Array;
  readonly note?: string;
}

export interface CleanSaveRecord {
  readonly slotId: string;
  readonly chapterTitle: string;
  readonly speakerName: string;
  readonly previewText: string;
  readonly lineId: string;
  readonly note: string;
  readonly savedAtMs: number;
  readonly thumbnailBytes: Uint8Array;
  /** Complete CRC32-protected `.psav` payload ready for `AssetStorage` persistence. */
  readonly payloadBytes: Uint8Array;
}

export interface DecodedCleanSave {
  readonly slotId: string;
  readonly chapterTitle: string;
  readonly speakerName: string;
  readonly previewText: string;
  readonly lineId: string;
  readonly note: string;
  readonly savedAtMs: number;
  readonly thumbnailBytes: Uint8Array;
  readonly storeSessionBytes: Uint8Array;
  readonly runnerBytes: Uint8Array;
}

export function encodeCleanSave(
  checkpoint: UtteranceCheckpoint,
  meta: SaveSlotMeta,
): CleanSaveRecord {
  const savedAtMs = meta.savedAtMs ?? Date.now();
  const thumbnailBytes = meta.thumbnailBytes ?? new Uint8Array(0);
  const note = meta.note ?? '';

  const w = new Writer(
    256 + checkpoint.storeSessionBytes.byteLength + checkpoint.runnerBytes.byteLength + thumbnailBytes.byteLength,
  );
  w.str(meta.slotId);
  w.str(checkpoint.chapterTitle);
  w.str(checkpoint.speakerName);
  w.str(checkpoint.previewText);
  w.str(checkpoint.lineId);
  w.str(note);
  w.f64(savedAtMs);
  w.bytes(thumbnailBytes);
  w.bytes(checkpoint.storeSessionBytes);
  w.bytes(checkpoint.runnerBytes);

  const payloadBytes = packEnvelope(NOVEL_SAVE_VERSION, NOVEL_SAVE_SHAPE_HASH, w.viewBytes(), {
    magic: PSAV_MAGIC,
  });

  return {
    slotId: meta.slotId,
    chapterTitle: checkpoint.chapterTitle,
    speakerName: checkpoint.speakerName,
    previewText: checkpoint.previewText,
    lineId: checkpoint.lineId,
    note,
    savedAtMs,
    thumbnailBytes,
    payloadBytes,
  };
}

export function decodeCleanSave(bytes: Uint8Array): DecodedCleanSave {
  const env = unpackEnvelope(bytes, {
    magic: PSAV_MAGIC,
    version: NOVEL_SAVE_VERSION,
    shapeHash: NOVEL_SAVE_SHAPE_HASH,
  });
  const r = new Reader(env.payload);
  const slotId = r.str();
  const chapterTitle = r.str();
  const speakerName = r.str();
  const previewText = r.str();
  const lineId = r.str();
  const note = r.str();
  const savedAtMs = r.f64();
  const thumbnailBytes = r.bytes();
  const storeSessionBytes = r.bytes();
  const runnerBytes = r.bytes();

  return {
    slotId,
    chapterTitle,
    speakerName,
    previewText,
    lineId,
    note,
    savedAtMs,
    thumbnailBytes,
    storeSessionBytes,
    runnerBytes,
  };
}

/**
 * Writes the most recent utterance-head clean snapshot into a `.psav` `CleanSaveRecord`,
 * preventing mid-transition / mid-shake corrupted saves.
 * Falls back to current live state only if no utterance has been captured yet.
 */
export function saveCleanSlot(
  checkpoints: CheckpointRingBuffer,
  store: WorldStore,
  runner: DialogueRunner,
  meta: SaveSlotMeta,
): CleanSaveRecord {
  const latest = checkpoints.getLatest();
  if (latest) {
    return encodeCleanSave(latest, meta);
  }
  const config = store.resource(DialogueConfig).get();
  const fallback: UtteranceCheckpoint = {
    seq: 0,
    slotIndex: 0,
    channelId: 'main',
    lineId: '',
    lineIdHash: 0,
    chapterTitle: config.currentChapterTitle,
    speakerName: '',
    previewText: '',
    timestampMs: meta.savedAtMs ?? Date.now(),
    storeSessionBytes: store.saveLifetime('session'),
    runnerBytes: runner.serialize(),
  };
  return encodeCleanSave(fallback, meta);
}

/**
 * Restores a clean save `.psav` record back into `WorldStore` (`lifetime: 'session'`) and `DialogueRunner`.
 */
export function loadCleanSlot(
  recordOrBytes: CleanSaveRecord | Uint8Array,
  store: WorldStore,
  runner: DialogueRunner,
): DecodedCleanSave {
  const bytes = recordOrBytes instanceof Uint8Array ? recordOrBytes : recordOrBytes.payloadBytes;
  const decoded = decodeCleanSave(bytes);
  store.loadLifetime('session', decoded.storeSessionBytes);
  runner.deserialize(decoded.runnerBytes);
  return decoded;
}

/**
 * Backlog Jump (Time-Travel Rewind):
 * Decodes the utterance-head ring-buffer snapshot for `seq` back into `WorldStore` and
 * `DialogueRunner`, rewinding actors, BGM, choices, backlog, and session flags to that exact line.
 */
export function jumpToBacklogEntry(
  seq: number,
  checkpoints: CheckpointRingBuffer,
  store: WorldStore,
  runner: DialogueRunner,
): UtteranceCheckpoint | null {
  const cp = checkpoints.getBySeq(seq);
  if (!cp) return null;
  store.loadLifetime('session', cp.storeSessionBytes);
  runner.deserialize(cp.runnerBytes);
  checkpoints.rewindTo(cp);
  return cp;
}
