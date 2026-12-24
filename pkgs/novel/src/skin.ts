/**
 * Data-driven Visual Novel Skinning (`NovelSkin`, `NOVEL_SKIN_PRESETS`, JSON
 * serialization, `WorldStore`-backed `NovelSkinResource`, and `useNovelSkin()` hook).
 */

import { defineResource, t, type WorldStore } from '@periberri/core';
import { IMAGE_FILE_FORMATS, getProjectTheme, recordThemeReads, useResource, type GuiThemeTokens } from '@periberri/gui';

export type SkinSlices = readonly [number, number, number, number];

export interface NovelSkin {
  readonly presetId: string;
  readonly window: {
    readonly frameTexture: string; // '' for vector Box/Col, or the path of a PNG among the assets, or a name registered with `registerTexture`, to render <NineSlice>
    readonly frameSlices: SkinSlices;
    readonly backgroundColor: string;
    readonly opacity: number;
    readonly borderColor: string;
    readonly borderWidth: number;
    readonly borderRadius: number;
    readonly height: number;
    readonly marginX: number;
    readonly marginBottom: number;
    readonly padding: number;
  };
  readonly nameplate: {
    readonly backgroundColor: string;
    readonly textColor: string;
    readonly fontSize: number;
    readonly borderRadius: number;
  };
  readonly typography: {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly lineHeight: number;
    readonly textColor: string;
    readonly rubyColor: string;
    readonly emphasisColor: string;
    readonly waitIndicator: string;
    readonly waitIndicatorColor: string;
  };
  readonly choice: {
    readonly frameTexture: string;
    readonly frameSlices: SkinSlices;
    readonly backgroundColor: string;
    readonly hoverBackgroundColor: string;
    readonly borderColor: string;
    readonly focusBorderColor: string;
    readonly textColor: string;
    readonly fontSize: number;
    readonly borderRadius: number;
    readonly width: number;
    readonly gap: number;
  };
  readonly comms: {
    readonly backgroundColor: string;
    readonly accentColor: string;
    readonly portraitBorderColor: string;
    readonly subtitleFontSize: number;
  };
}

export type DeepPartial<T> = {
  readonly [K in keyof T]?: T[K] extends SkinSlices
    ? SkinSlices
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export type NovelSkinPresetId =
  | 'midnight-slate'
  | 'literary-ivory'
  | 'classic-9slice'
  | 'tactical-comms';

export const NOVEL_SKIN_PRESETS: Readonly<Record<NovelSkinPresetId, NovelSkin>> = {
  'midnight-slate': {
    presetId: 'midnight-slate',
    window: {
      frameTexture: '',
      frameSlices: [16, 16, 16, 16],
      backgroundColor: 'rgba(15, 23, 42, 0.88)',
      opacity: 1,
      borderColor: '#475569',
      borderWidth: 2,
      borderRadius: 12,
      height: 200,
      marginX: 80,
      marginBottom: 28,
      padding: 20,
    },
    nameplate: {
      backgroundColor: '#1e3a8a',
      textColor: '#f8fafc',
      fontSize: 18,
      borderRadius: 6,
    },
    typography: {
      fontFamily: 'sans-serif',
      fontSize: 20,
      lineHeight: 28,
      textColor: '#f1f5f9',
      rubyColor: '#93c5fd',
      emphasisColor: '#fbbf24',
      waitIndicator: '▼',
      waitIndicatorColor: '#38bdf8',
    },
    choice: {
      frameTexture: '',
      frameSlices: [12, 12, 12, 12],
      backgroundColor: 'rgba(30, 41, 59, 0.94)',
      hoverBackgroundColor: 'rgba(51, 65, 85, 0.98)',
      borderColor: '#60a5fa',
      focusBorderColor: '#93c5fd',
      textColor: '#f8fafc',
      fontSize: 18,
      borderRadius: 8,
      width: 680,
      gap: 14,
    },
    comms: {
      backgroundColor: 'rgba(15, 23, 42, 0.80)',
      accentColor: '#38bdf8',
      portraitBorderColor: '#38bdf8',
      subtitleFontSize: 18,
    },
  },
  'literary-ivory': {
    presetId: 'literary-ivory',
    window: {
      frameTexture: '',
      frameSlices: [16, 16, 16, 16],
      backgroundColor: 'rgba(250, 245, 234, 0.94)',
      opacity: 1,
      borderColor: '#b49a78',
      borderWidth: 2,
      borderRadius: 8,
      height: 215,
      marginX: 96,
      marginBottom: 32,
      padding: 24,
    },
    nameplate: {
      backgroundColor: '#7c5c3b',
      textColor: '#fffdf7',
      fontSize: 18,
      borderRadius: 4,
    },
    typography: {
      fontFamily: 'Georgia, serif',
      fontSize: 21,
      lineHeight: 32,
      textColor: '#1f2937',
      rubyColor: '#8b5a2b',
      emphasisColor: '#991b1b',
      waitIndicator: '◆',
      waitIndicatorColor: '#9a3412',
    },
    choice: {
      frameTexture: '',
      frameSlices: [12, 12, 12, 12],
      backgroundColor: 'rgba(245, 238, 224, 0.96)',
      hoverBackgroundColor: 'rgba(232, 220, 198, 0.98)',
      borderColor: '#a68a64',
      focusBorderColor: '#7c2d12',
      textColor: '#1c1917',
      fontSize: 18,
      borderRadius: 6,
      width: 640,
      gap: 12,
    },
    comms: {
      backgroundColor: 'rgba(250, 245, 234, 0.90)',
      accentColor: '#9a3412',
      portraitBorderColor: '#b49a78',
      subtitleFontSize: 18,
    },
  },
  'classic-9slice': {
    presetId: 'classic-9slice',
    window: {
      frameTexture: 'ui/classic_window_frame',
      frameSlices: [24, 24, 24, 24],
      backgroundColor: 'rgba(18, 24, 54, 0.92)',
      opacity: 1,
      borderColor: '#d97706',
      borderWidth: 2,
      borderRadius: 4,
      height: 210,
      marginX: 72,
      marginBottom: 24,
      padding: 24,
    },
    nameplate: {
      backgroundColor: '#92400e',
      textColor: '#fffbeb',
      fontSize: 18,
      borderRadius: 4,
    },
    typography: {
      fontFamily: 'serif',
      fontSize: 20,
      lineHeight: 30,
      textColor: '#fef3c7',
      rubyColor: '#fde68a',
      emphasisColor: '#fb923c',
      waitIndicator: '▸',
      waitIndicatorColor: '#fbbf24',
    },
    choice: {
      frameTexture: 'ui/classic_choice_frame',
      frameSlices: [16, 16, 16, 16],
      backgroundColor: 'rgba(28, 36, 76, 0.94)',
      hoverBackgroundColor: 'rgba(46, 58, 114, 0.98)',
      borderColor: '#d97706',
      focusBorderColor: '#fde047',
      textColor: '#fffbeb',
      fontSize: 18,
      borderRadius: 4,
      width: 660,
      gap: 14,
    },
    comms: {
      backgroundColor: 'rgba(18, 24, 54, 0.88)',
      accentColor: '#fbbf24',
      portraitBorderColor: '#d97706',
      subtitleFontSize: 18,
    },
  },
  'tactical-comms': {
    presetId: 'tactical-comms',
    window: {
      frameTexture: '',
      frameSlices: [12, 12, 12, 12],
      backgroundColor: 'rgba(8, 16, 28, 0.86)',
      opacity: 1,
      borderColor: '#06b6d4',
      borderWidth: 1,
      borderRadius: 4,
      height: 180,
      marginX: 64,
      marginBottom: 24,
      padding: 18,
    },
    nameplate: {
      backgroundColor: '#0e7490',
      textColor: '#ecfeff',
      fontSize: 16,
      borderRadius: 2,
    },
    typography: {
      fontFamily: 'monospace',
      fontSize: 18,
      lineHeight: 26,
      textColor: '#e0f2fe',
      rubyColor: '#67e8f9',
      emphasisColor: '#f59e0b',
      waitIndicator: '▮',
      waitIndicatorColor: '#22d3ee',
    },
    choice: {
      frameTexture: '',
      frameSlices: [10, 10, 10, 10],
      backgroundColor: 'rgba(12, 24, 38, 0.92)',
      hoverBackgroundColor: 'rgba(14, 116, 144, 0.85)',
      borderColor: '#0891b2',
      focusBorderColor: '#22d3ee',
      textColor: '#ecfeff',
      fontSize: 16,
      borderRadius: 2,
      width: 620,
      gap: 10,
    },
    comms: {
      backgroundColor: 'rgba(8, 16, 28, 0.84)',
      accentColor: '#22d3ee',
      portraitBorderColor: '#f59e0b',
      subtitleFontSize: 17,
    },
  },
};

export const DEFAULT_NOVEL_SKIN: NovelSkin = NOVEL_SKIN_PRESETS['midnight-slate'];

export const NovelSkinResource = defineResource(
  'novel.skin',
  {
    presetId: t.str('midnight-slate'),
    skinJson: t.str(''),
  },
  { lifetime: 'profile', sync: 'local' },
);

export function isNovelSkinPresetId(value: string): value is NovelSkinPresetId {
  return Object.prototype.hasOwnProperty.call(NOVEL_SKIN_PRESETS, value);
}

function pickStr(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function pickNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function pickSlices(v: unknown, fallback: SkinSlices): SkinSlices {
  if (
    Array.isArray(v) &&
    v.length === 4 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    typeof v[3] === 'number'
  ) {
    return [v[0], v[1], v[2], v[3]];
  }
  return [fallback[0], fallback[1], fallback[2], fallback[3]];
}

export function mergeNovelSkin(
  base: NovelSkin,
  partial?: DeepPartial<NovelSkin> | null,
): NovelSkin {
  if (!partial) {
    return {
      presetId: base.presetId,
      window: { ...base.window, frameSlices: pickSlices(base.window.frameSlices, base.window.frameSlices) },
      nameplate: { ...base.nameplate },
      typography: { ...base.typography },
      choice: { ...base.choice, frameSlices: pickSlices(base.choice.frameSlices, base.choice.frameSlices) },
      comms: { ...base.comms },
    };
  }

  const w = partial.window;
  const n = partial.nameplate;
  const ty = partial.typography;
  const c = partial.choice;
  const cm = partial.comms;

  return {
    presetId: pickStr(partial.presetId, base.presetId),
    window: {
      frameTexture: pickStr(w?.frameTexture, base.window.frameTexture),
      frameSlices: pickSlices(w?.frameSlices, base.window.frameSlices),
      backgroundColor: pickStr(w?.backgroundColor, base.window.backgroundColor),
      opacity: pickNum(w?.opacity, base.window.opacity),
      borderColor: pickStr(w?.borderColor, base.window.borderColor),
      borderWidth: pickNum(w?.borderWidth, base.window.borderWidth),
      borderRadius: pickNum(w?.borderRadius, base.window.borderRadius),
      height: pickNum(w?.height, base.window.height),
      marginX: pickNum(w?.marginX, base.window.marginX),
      marginBottom: pickNum(w?.marginBottom, base.window.marginBottom),
      padding: pickNum(w?.padding, base.window.padding),
    },
    nameplate: {
      backgroundColor: pickStr(n?.backgroundColor, base.nameplate.backgroundColor),
      textColor: pickStr(n?.textColor, base.nameplate.textColor),
      fontSize: pickNum(n?.fontSize, base.nameplate.fontSize),
      borderRadius: pickNum(n?.borderRadius, base.nameplate.borderRadius),
    },
    typography: {
      fontFamily: pickStr(ty?.fontFamily, base.typography.fontFamily),
      fontSize: pickNum(ty?.fontSize, base.typography.fontSize),
      lineHeight: pickNum(ty?.lineHeight, base.typography.lineHeight),
      textColor: pickStr(ty?.textColor, base.typography.textColor),
      rubyColor: pickStr(ty?.rubyColor, base.typography.rubyColor),
      emphasisColor: pickStr(ty?.emphasisColor, base.typography.emphasisColor),
      waitIndicator: pickStr(ty?.waitIndicator, base.typography.waitIndicator),
      waitIndicatorColor: pickStr(ty?.waitIndicatorColor, base.typography.waitIndicatorColor),
    },
    choice: {
      frameTexture: pickStr(c?.frameTexture, base.choice.frameTexture),
      frameSlices: pickSlices(c?.frameSlices, base.choice.frameSlices),
      backgroundColor: pickStr(c?.backgroundColor, base.choice.backgroundColor),
      hoverBackgroundColor: pickStr(c?.hoverBackgroundColor, base.choice.hoverBackgroundColor),
      borderColor: pickStr(c?.borderColor, base.choice.borderColor),
      focusBorderColor: pickStr(c?.focusBorderColor, base.choice.focusBorderColor),
      textColor: pickStr(c?.textColor, base.choice.textColor),
      fontSize: pickNum(c?.fontSize, base.choice.fontSize),
      borderRadius: pickNum(c?.borderRadius, base.choice.borderRadius),
      width: pickNum(c?.width, base.choice.width),
      gap: pickNum(c?.gap, base.choice.gap),
    },
    comms: {
      backgroundColor: pickStr(cm?.backgroundColor, base.comms.backgroundColor),
      accentColor: pickStr(cm?.accentColor, base.comms.accentColor),
      portraitBorderColor: pickStr(cm?.portraitBorderColor, base.comms.portraitBorderColor),
      subtitleFontSize: pickNum(cm?.subtitleFontSize, base.comms.subtitleFontSize),
    },
  };
}

/**
 * Parses a skin as JSON (full or partial override), automatically using
 * `parsed.presetId` as the base preset when present and known.
 */
export function parseNovelSkinJson(
  jsonText: string,
  base: NovelSkin = DEFAULT_NOVEL_SKIN,
): NovelSkin {
  const trimmed = jsonText.trim();
  if (trimmed.length === 0) return mergeNovelSkin(base);
  try {
    const raw = JSON.parse(trimmed) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return mergeNovelSkin(base);
    }
    const partial = raw as DeepPartial<NovelSkin>;
    const resolvedBase =
      typeof partial.presetId === 'string' && isNovelSkinPresetId(partial.presetId)
        ? NOVEL_SKIN_PRESETS[partial.presetId]
        : base;
    return mergeNovelSkin(resolvedBase, partial);
  } catch {
    return mergeNovelSkin(base);
  }
}

export function serializeNovelSkinJson(skin: NovelSkin, pretty = true): string {
  return JSON.stringify(skin, null, pretty ? 2 : undefined);
}

function resolveSkinFromRecord(presetId: string, skinJson: string): NovelSkin {
  const preset = isNovelSkinPresetId(presetId) ? NOVEL_SKIN_PRESETS[presetId] : DEFAULT_NOVEL_SKIN;
  if (skinJson.trim().length === 0) {
    return mergeNovelSkin(preset);
  }
  return parseNovelSkinJson(skinJson, preset);
}

/**
 * Resolves the active `NovelSkin` from `WorldStore`'s `NovelSkinResource`.
 */
export function getNovelSkin(store: WorldStore): NovelSkin {
  const rec = store.resource(NovelSkinResource).get();
  return resolveSkinFromRecord(rec.presetId, rec.skinJson);
}

/**
 * Updates `NovelSkinResource` in `WorldStore` with a full `NovelSkin` or partial overrides.
 */
export function setNovelSkin(
  store: WorldStore,
  skinOrPartial: DeepPartial<NovelSkin>,
): NovelSkin {
  const res = store.resource(NovelSkinResource);
  const cur = res.get();
  const base =
    typeof skinOrPartial.presetId === 'string' &&
    skinOrPartial.presetId !== cur.presetId &&
    isNovelSkinPresetId(skinOrPartial.presetId)
      ? NOVEL_SKIN_PRESETS[skinOrPartial.presetId]
      : resolveSkinFromRecord(cur.presetId, cur.skinJson);

  const merged = mergeNovelSkin(base, skinOrPartial);
  res.set({
    presetId: merged.presetId,
    skinJson: serializeNovelSkinJson(merged, false),
  });
  return merged;
}

/**
 * Switches `NovelSkinResource` to one of the built-in presets, clearing prior overrides.
 */
export function applyNovelSkinPreset(
  store: WorldStore,
  presetId: NovelSkinPresetId,
): NovelSkin {
  const preset = NOVEL_SKIN_PRESETS[presetId];
  store.resource(NovelSkinResource).set({
    presetId: preset.presetId,
    skinJson: '',
  });
  return mergeNovelSkin(preset);
}

/** What the tokens of the project's theme mean for the novel views, where they are set. */
function deriveSkinFromTokens(tokens: Partial<GuiThemeTokens>): DeepPartial<NovelSkin> {
  return {
    window: {
      frameTexture: tokens.panelFrameTexture,
      frameSlices: tokens.panelFrameSlices,
      backgroundColor: tokens.panelBackgroundColor,
      borderColor: tokens.panelBorderColor,
      borderWidth: tokens.panelBorderWidth,
      borderRadius: tokens.panelBorderRadius,
    },
    typography: { fontFamily: tokens.fontFamily, textColor: tokens.textColor },
    choice: {
      frameTexture: tokens.buttonFrameTexture,
      frameSlices: tokens.buttonFrameSlices,
      backgroundColor: tokens.buttonBackgroundColor,
      hoverBackgroundColor: tokens.buttonHoverColor,
      borderColor: tokens.buttonBorderColor,
      focusBorderColor: tokens.buttonFocusBorderColor,
      textColor: tokens.buttonTextColor,
      borderRadius: tokens.buttonBorderRadius,
    },
  };
}

/** The values of the skin that name files. */
const SKIN_FILES = { 'novel.window.frameTexture': IMAGE_FILE_FORMATS, 'novel.choice.frameTexture': IMAGE_FILE_FORMATS };

/**
 * The skin the views are drawn in: `NovelSkinResource`, then the project's `ui/theme.yaml`, then the `override` of the
 * view. In the file, the `novel` section wins over the `tokens` it shares with the rest of the GUI.
 */
export function useNovelSkin(override?: DeepPartial<NovelSkin>): NovelSkin {
  const rec = useResource(NovelSkinResource);
  const { tokens, sections } = getProjectTheme();
  let skin = mergeNovelSkin(resolveSkinFromRecord(rec.presetId, rec.skinJson), deriveSkinFromTokens(tokens));
  skin = mergeNovelSkin(skin, sections['novel'] as DeepPartial<NovelSkin> | undefined);
  return recordThemeReads('novel', override ? mergeNovelSkin(skin, override) : skin, SKIN_FILES);
}
