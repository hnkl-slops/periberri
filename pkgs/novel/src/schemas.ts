/**
 * De-privileged World Store schemas for `@periberri/novel`.
 *
 * Orthogonal `lifetime` policies:
 * - `'session'` schemas (`DialogueConfig`, `SpeechChannelTable`, `NovelStageTable`, `BacklogTable`)
 *   are automatically included in clean utterance-head snapshots & `.psav` slot saves.
 * - `'profile'` schemas (`NovelProfileResource`, `ReadLinesTable`, `CgGalleryTable`) persist across
 *   playthroughs (`global.psav`) and are isolated cleanly during `WorldStore.fork()`.
 */

import {
  defineResource,
  defineTable,
  t,
  type EntityId,
  type InferRow,
  type WorldStore,
} from '@periberri/core';
import type { DialogueRunner } from '@periberri/dialogue';

export type DialogueMode = 'adv' | 'nvl';
export type DialoguePresentation = 'novel_window' | 'comms_hud' | 'overhead';
export type NovelSkipMode = 'off' | 'read' | 'force';

export const DialogueConfig = defineResource(
  'NovelDialogueConfig',
  {
    mode: t.str('adv'),
    presentation: t.str('novel_window'),
    autoMode: t.bool(false),
    skipMode: t.str('off'),
    textSpeed: t.f32(40),
    currentChapterTitle: t.str(''),
    uiHidden: t.bool(false),
    backlogOpen: t.bool(false),
    saveMenuOpen: t.bool(false),
  },
  { lifetime: 'session', sync: 'local' },
);

export const SpeechChannelTable = defineTable(
  'NovelSpeechChannel',
  {
    channelId: t.str('main'),
    sceneName: t.str(''),
    lineId: t.str(''),
    lineIdHash: t.u32(0),
    speakerId: t.str(''),
    displayName: t.str(''),
    face: t.str(''),
    voiceAsset: t.str(''),
    plainText: t.str(''),
    rawText: t.str(''),
    visibleChars: t.f32(0),
    fullyRevealed: t.bool(false),
    waitingForClick: t.bool(false),
    /** `\u001e`-delimited NVL paragraphs accumulated until a `---` page break. */
    nvlBuffer: t.str(''),
    hasChoices: t.bool(false),
    choicesJson: t.str(''),
  },
  { lifetime: 'session', sync: 'local' },
);

export const NovelStageTable = defineTable(
  'NovelStage',
  {
    /** `'stage'` for per-channel stage state (bg/bgm/bgs/transition) or `'actor'` for actors. */
    entryKind: t.str('stage'),
    channelId: t.str('main'),
    actorId: t.str(''),
    background: t.str(''),
    pose: t.str(''),
    face: t.str(''),
    at: t.str(''),
    x: t.f32(0),
    y: t.f32(0),
    dx: t.f32(0),
    dy: t.f32(0),
    alpha: t.f32(1),
    visible: t.bool(true),
    bgm: t.str(''),
    bgs: t.str(''),
    transitionRule: t.str(''),
    transitionProgress: t.f32(1),
    transitionActive: t.bool(false),
  },
  { lifetime: 'session', sync: 'local' },
);

export const BacklogTable = defineTable(
  'NovelBacklog',
  {
    seq: t.u32(0),
    channelId: t.str('main'),
    lineId: t.str(''),
    lineIdHash: t.u32(0),
    speakerId: t.str(''),
    displayName: t.str(''),
    text: t.str(''),
    voiceAsset: t.str(''),
    snapshotSlot: t.i32(-1),
  },
  { lifetime: 'session', sync: 'local' },
);

/**
 * Compact 1024-bit (128-byte = 256 hex chars) read-line bloom/bitset summary + audio/profile settings.
 * Exact read hashes are also tracked in `ReadLinesTable` (`lifetime: 'profile'`).
 */
export const READ_BITSET_BITS = 1024;
const READ_BITSET_BYTES = READ_BITSET_BITS / 8;

export const NovelProfileResource = defineResource(
  'NovelProfile',
  {
    totalLinesRead: t.u32(0),
    readBitsetHex: t.str(''),
    masterVoiceVolume: t.f32(1),
    bgmVolume: t.f32(0.8),
    bgsVolume: t.f32(0.7),
    seVolume: t.f32(0.9),
  },
  { lifetime: 'profile', sync: 'local' },
);

export const ReadLinesTable = defineTable(
  'NovelReadLines',
  {
    lineIdHash: t.u32(0),
    lineId: t.str(''),
  },
  { lifetime: 'profile', sync: 'local' },
);

export const CgGalleryTable = defineTable(
  'NovelCgGallery',
  {
    groupId: t.str(''),
    diffId: t.str(''),
    diffIndex: t.u32(0),
    totalDiffs: t.u32(1),
    unlocked: t.bool(false),
    title: t.str(''),
    unlockedAt: t.u32(0),
  },
  { lifetime: 'profile', sync: 'local' },
);

// ---------------------------------------------------------------------------
// NVL paragraph & choice encoding helpers
// ---------------------------------------------------------------------------

const NVL_DELIMITER = '\u001e';

export function encodeNvlParagraphs(paragraphs: readonly string[]): string {
  return paragraphs.join(NVL_DELIMITER);
}

export function decodeNvlParagraphs(encoded: string): string[] {
  if (encoded.length === 0) return [];
  return encoded.split(NVL_DELIMITER);
}

export interface SerializedChoiceOption {
  readonly index: number;
  readonly text: string;
  readonly lineIdHash: number;
}

export function parseChannelChoices(choicesJson: string): SerializedChoiceOption[] {
  if (!choicesJson) return [];
  try {
    const parsed = JSON.parse(choicesJson) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed as SerializedChoiceOption[];
  } catch {
    return [];
  }
}

export type SpeechChannelRow = InferRow<typeof SpeechChannelTable.schema> & {
  readonly entity: EntityId;
};

export function findSpeechChannel(
  store: WorldStore,
  channelId = 'main',
): SpeechChannelRow | null {
  const tbl = store.table(SpeechChannelTable);
  const idCol = tbl.columns.channelId;
  for (let i = 0; i < tbl.count; i++) {
    if (idCol[i] === channelId) {
      const entity = tbl.entities[i]!;
      const row = tbl.get(entity);
      if (row) return { ...row, entity };
    }
  }
  return null;
}

export interface StageProjection {
  readonly background: string;
  readonly bgm: string;
  readonly bgs: string;
  readonly transitionRule: string;
  readonly transitionProgress: number;
  readonly transitionActive: boolean;
  readonly actors: Record<
    string,
    {
      readonly actorId: string;
      readonly pose: string;
      readonly face: string;
      readonly at: string;
      readonly x: number;
      readonly y: number;
      readonly dx: number;
      readonly dy: number;
      readonly alpha: number;
      readonly visible: boolean;
    }
  >;
}

export function getStageProjection(store: WorldStore, channelId = 'main'): StageProjection {
  const tbl = store.table(NovelStageTable);
  let background = '';
  let bgm = '';
  let bgs = '';
  let transitionRule = '';
  let transitionProgress = 1;
  let transitionActive = false;
  const actors: StageProjection['actors'] = {};

  for (let i = 0; i < tbl.count; i++) {
    if (tbl.columns.channelId[i] !== channelId) continue;
    const entity = tbl.entities[i]!;
    const row = tbl.get(entity);
    if (!row) continue;
    if (row.entryKind === 'stage') {
      background = row.background;
      bgm = row.bgm;
      bgs = row.bgs;
      transitionRule = row.transitionRule;
      transitionProgress = row.transitionProgress;
      transitionActive = row.transitionActive;
    } else if (row.entryKind === 'actor' && row.actorId.length > 0) {
      actors[row.actorId] = {
        actorId: row.actorId,
        pose: row.pose,
        face: row.face,
        at: row.at,
        x: row.x,
        y: row.y,
        dx: row.dx,
        dy: row.dy,
        alpha: row.alpha,
        visible: row.visible,
      };
    }
  }

  return {
    background,
    bgm,
    bgs,
    transitionRule,
    transitionProgress,
    transitionActive,
    actors,
  };
}

// ---------------------------------------------------------------------------
// Profile read-line bitset + exact hash table helpers
// ---------------------------------------------------------------------------

function decodeBitsetHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(READ_BITSET_BYTES);
  if (hex.length !== READ_BITSET_BYTES * 2) return bytes;
  for (let i = 0; i < READ_BITSET_BYTES; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return bytes;
}

function encodeBitsetHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function isProfileLineRead(store: WorldStore, lineIdHash: number): boolean {
  const hash = lineIdHash >>> 0;
  if (hash === 0) return false;
  const tbl = store.table(ReadLinesTable);
  const hashes = tbl.columns.lineIdHash;
  for (let i = 0; i < tbl.count; i++) {
    if (hashes[i] === hash) return true;
  }
  return false;
}

export function markProfileLineRead(
  store: WorldStore,
  lineIdHash: number,
  lineId = '',
): boolean {
  const hash = lineIdHash >>> 0;
  if (hash === 0) return false;
  if (isProfileLineRead(store, hash)) return false;

  const tbl = store.table(ReadLinesTable);
  const entity = store.spawn();
  tbl.insert(entity, { lineIdHash: hash, lineId });

  const profile = store.resource(NovelProfileResource);
  const cur = profile.get();
  const bits = decodeBitsetHex(cur.readBitsetHex);
  const bitIdx = hash % READ_BITSET_BITS;
  const byteIdx = bitIdx >>> 3;
  bits[byteIdx] = bits[byteIdx]! | (1 << (bitIdx & 7));

  profile.set({
    totalLinesRead: cur.totalLinesRead + 1,
    readBitsetHex: encodeBitsetHex(bits),
  });
  return true;
}

export function syncReadLinesToRunner(store: WorldStore, runner: DialogueRunner): void {
  const tbl = store.table(ReadLinesTable);
  const hashes = tbl.columns.lineIdHash;
  for (let i = 0; i < tbl.count; i++) {
    const h = hashes[i]!;
    if (h !== 0) {
      runner.markLineRead(h);
    }
  }
}

// ---------------------------------------------------------------------------
// CG Gallery expression-diff grouping helpers
// ---------------------------------------------------------------------------

export interface CgDiffEntry {
  readonly diffId: string;
  readonly diffIndex: number;
  readonly unlocked: boolean;
  readonly unlockedAt: number;
}

export interface CgGalleryGroup {
  readonly groupId: string;
  readonly title: string;
  readonly totalDiffs: number;
  readonly unlockedCount: number;
  readonly isSlotUnlocked: boolean;
  readonly diffs: readonly CgDiffEntry[];
}

/**
 * Registers a CG gallery slot with multiple expression/variant diffs grouped under 1 slot.
 */
export function registerCgGroup(
  store: WorldStore,
  groupId: string,
  diffIds: readonly string[],
  title: string,
): void {
  const tbl = store.table(CgGalleryTable);
  for (let idx = 0; idx < diffIds.length; idx++) {
    const diffId = diffIds[idx]!;
    let found = false;
    for (let r = 0; r < tbl.count; r++) {
      if (tbl.columns.groupId[r] === groupId && tbl.columns.diffId[r] === diffId) {
        found = true;
        break;
      }
    }
    if (!found) {
      const entity = store.spawn();
      tbl.insert(entity, {
        groupId,
        diffId,
        diffIndex: idx,
        totalDiffs: diffIds.length,
        unlocked: false,
        title,
        unlockedAt: 0,
      });
    }
  }
}

/**
 * Unlocks a specific CG expression variation within its gallery group.
 */
export function unlockCgDiff(
  store: WorldStore,
  groupId: string,
  diffId: string,
  unlockedAt = Math.floor(Date.now() / 1000),
): boolean {
  const tbl = store.table(CgGalleryTable);
  for (let r = 0; r < tbl.count; r++) {
    if (tbl.columns.groupId[r] === groupId && tbl.columns.diffId[r] === diffId) {
      if (tbl.columns.unlocked[r] !== 0) return false;
      tbl.setRow(r, { unlocked: true, unlockedAt });
      return true;
    }
  }
  // Auto-register standalone diff if group wasn't pre-registered
  const entity = store.spawn();
  tbl.insert(entity, {
    groupId,
    diffId,
    diffIndex: 0,
    totalDiffs: 1,
    unlocked: true,
    title: groupId,
    unlockedAt,
  });
  return true;
}

/**
 * Aggregates all `CgGalleryTable` rows by `groupId` so expression diffs (e.g. 4 variants)
 * appear under 1 gallery slot.
 */
export function getCgGalleryGroups(store: WorldStore): CgGalleryGroup[] {
  const tbl = store.table(CgGalleryTable);
  const byGroup = new Map<
    string,
    { title: string; totalDiffs: number; diffs: CgDiffEntry[] }
  >();

  for (let r = 0; r < tbl.count; r++) {
    const entity = tbl.entities[r]!;
    const row = tbl.get(entity);
    if (!row) continue;
    let group = byGroup.get(row.groupId);
    if (!group) {
      group = { title: row.title, totalDiffs: row.totalDiffs, diffs: [] };
      byGroup.set(row.groupId, group);
    }
    group.diffs.push({
      diffId: row.diffId,
      diffIndex: row.diffIndex,
      unlocked: row.unlocked,
      unlockedAt: row.unlockedAt,
    });
    if (row.totalDiffs > group.totalDiffs) {
      group.totalDiffs = row.totalDiffs;
    }
  }

  const result: CgGalleryGroup[] = [];
  for (const [groupId, g] of byGroup.entries()) {
    g.diffs.sort((a, b) => a.diffIndex - b.diffIndex);
    const unlockedCount = g.diffs.reduce((acc, d) => acc + (d.unlocked ? 1 : 0), 0);
    result.push({
      groupId,
      title: g.title,
      totalDiffs: Math.max(g.totalDiffs, g.diffs.length),
      unlockedCount,
      isSlotUnlocked: unlockedCount > 0,
      diffs: g.diffs,
    });
  }
  return result;
}
