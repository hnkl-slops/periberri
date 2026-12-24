/**
 * Data-driven UI Theme & Skinning (`GuiThemeTokens`, built-in presets, JSON serialization,
 * and `WorldStore`-backed `GuiThemeJsonResource`) for `@periberri/gui`.
 */

import { defineResource, t, type WorldStore } from '@periberri/core';

export type NineSliceInsets = readonly [number, number, number, number];

export interface GuiThemeTokens {
  readonly fontFamily: string;
  readonly baseFontSize: number;
  readonly baseLineHeight: number;
  readonly textColor: string;
  readonly mutedTextColor: string;
  readonly accentColor: string;
  readonly panelBackgroundColor: string;
  readonly panelBorderColor: string;
  readonly panelBorderWidth: number;
  readonly panelBorderRadius: number;
  readonly panelFrameTexture: string;
  readonly panelFrameSlices: NineSliceInsets;
  readonly buttonBackgroundColor: string;
  readonly buttonHoverColor: string;
  /** Empty for the hover color. */
  readonly buttonPressedColor: string;
  readonly buttonDisabledColor: string;
  readonly buttonBorderColor: string;
  readonly buttonFocusBorderColor: string;
  readonly buttonTextColor: string;
  readonly buttonBorderRadius: number;
  readonly buttonFrameTexture: string;
  readonly buttonFrameSlices: NineSliceInsets;
}

export type GuiThemePresetId =
  | 'midnight-slate'
  | 'coastal-paper'
  | 'classic-frame'
  | 'tactical-amber';

export const GUI_THEME_PRESETS: Readonly<Record<GuiThemePresetId, GuiThemeTokens>> = {
  'midnight-slate': {
    fontFamily: 'sans-serif',
    baseFontSize: 16,
    baseLineHeight: 22,
    textColor: '#f8fafc',
    mutedTextColor: '#94a3b8',
    accentColor: '#3b82f6',
    panelBackgroundColor: 'rgba(15, 23, 42, 0.90)',
    panelBorderColor: '#374151',
    panelBorderWidth: 1,
    panelBorderRadius: 8,
    panelFrameTexture: '',
    panelFrameSlices: [12, 12, 12, 12],
    buttonBackgroundColor: '#1f2937',
    buttonHoverColor: '#334155',
    buttonPressedColor: '',
    buttonDisabledColor: '#2a2e38',
    buttonBorderColor: '#374151',
    buttonFocusBorderColor: '#93c5fd',
    buttonTextColor: '#f9fafb',
    buttonBorderRadius: 6,
    buttonFrameTexture: '',
    buttonFrameSlices: [8, 8, 8, 8],
  },
  'coastal-paper': {
    fontFamily: 'Georgia, serif',
    baseFontSize: 16,
    baseLineHeight: 24,
    textColor: '#1e293b',
    mutedTextColor: '#64748b',
    accentColor: '#0284c7',
    panelBackgroundColor: 'rgba(248, 245, 238, 0.95)',
    panelBorderColor: '#cbd5e1',
    panelBorderWidth: 1,
    panelBorderRadius: 10,
    panelFrameTexture: '',
    panelFrameSlices: [12, 12, 12, 12],
    buttonBackgroundColor: '#e2e8f0',
    buttonHoverColor: '#cbd5e1',
    buttonPressedColor: '',
    buttonDisabledColor: '#2a2e38',
    buttonBorderColor: '#94a3b8',
    buttonFocusBorderColor: '#0284c7',
    buttonTextColor: '#0f172a',
    buttonBorderRadius: 8,
    buttonFrameTexture: '',
    buttonFrameSlices: [8, 8, 8, 8],
  },
  'classic-frame': {
    fontFamily: 'serif',
    baseFontSize: 17,
    baseLineHeight: 25,
    textColor: '#fef3c7',
    mutedTextColor: '#d6c5a3',
    accentColor: '#f59e0b',
    panelBackgroundColor: 'rgba(20, 24, 48, 0.92)',
    panelBorderColor: '#d97706',
    panelBorderWidth: 2,
    panelBorderRadius: 4,
    panelFrameTexture: 'ui/classic_panel_frame',
    panelFrameSlices: [20, 20, 20, 20],
    buttonBackgroundColor: 'rgba(30, 36, 70, 0.92)',
    buttonHoverColor: 'rgba(52, 62, 112, 0.96)',
    buttonPressedColor: '',
    buttonDisabledColor: '#2a2e38',
    buttonBorderColor: '#b45309',
    buttonFocusBorderColor: '#fbbf24',
    buttonTextColor: '#fffbeb',
    buttonBorderRadius: 4,
    buttonFrameTexture: 'ui/classic_button_frame',
    buttonFrameSlices: [12, 12, 12, 12],
  },
  'tactical-amber': {
    fontFamily: 'monospace',
    baseFontSize: 15,
    baseLineHeight: 21,
    textColor: '#fef08a',
    mutedTextColor: '#a1a1aa',
    accentColor: '#f59e0b',
    panelBackgroundColor: 'rgba(12, 14, 18, 0.88)',
    panelBorderColor: '#78350f',
    panelBorderWidth: 1,
    panelBorderRadius: 2,
    panelFrameTexture: '',
    panelFrameSlices: [8, 8, 8, 8],
    buttonBackgroundColor: 'rgba(24, 24, 27, 0.92)',
    buttonHoverColor: 'rgba(63, 45, 16, 0.95)',
    buttonPressedColor: '',
    buttonDisabledColor: '#2a2e38',
    buttonBorderColor: '#92400e',
    buttonFocusBorderColor: '#facc15',
    buttonTextColor: '#fef9c3',
    buttonBorderRadius: 2,
    buttonFrameTexture: '',
    buttonFrameSlices: [6, 6, 6, 6],
  },
};

export const DEFAULT_GUI_THEME: GuiThemeTokens = GUI_THEME_PRESETS['midnight-slate'];

export const GuiThemeJsonResource = defineResource(
  'periberri.gui.theme',
  {
    presetId: t.str('midnight-slate'),
    overridesJson: t.str('{}'),
  },
  { lifetime: 'profile', sync: 'local' },
);

export function isGuiThemePresetId(value: string): value is GuiThemePresetId {
  return Object.prototype.hasOwnProperty.call(GUI_THEME_PRESETS, value);
}

function normalizeSlices(
  candidate: unknown,
  fallback: NineSliceInsets,
): NineSliceInsets {
  if (
    Array.isArray(candidate) &&
    candidate.length === 4 &&
    typeof candidate[0] === 'number' &&
    typeof candidate[1] === 'number' &&
    typeof candidate[2] === 'number' &&
    typeof candidate[3] === 'number'
  ) {
    return [candidate[0], candidate[1], candidate[2], candidate[3]];
  }
  return [fallback[0], fallback[1], fallback[2], fallback[3]];
}

function pickStr(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function pickNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function mergeGuiTheme(
  base: GuiThemeTokens,
  partial?: Partial<GuiThemeTokens> | null,
): GuiThemeTokens {
  if (!partial) {
    return {
      ...base,
      panelFrameSlices: [
        base.panelFrameSlices[0],
        base.panelFrameSlices[1],
        base.panelFrameSlices[2],
        base.panelFrameSlices[3],
      ],
      buttonFrameSlices: [
        base.buttonFrameSlices[0],
        base.buttonFrameSlices[1],
        base.buttonFrameSlices[2],
        base.buttonFrameSlices[3],
      ],
    };
  }
  return {
    fontFamily: pickStr(partial.fontFamily, base.fontFamily),
    baseFontSize: pickNum(partial.baseFontSize, base.baseFontSize),
    baseLineHeight: pickNum(partial.baseLineHeight, base.baseLineHeight),
    textColor: pickStr(partial.textColor, base.textColor),
    mutedTextColor: pickStr(partial.mutedTextColor, base.mutedTextColor),
    accentColor: pickStr(partial.accentColor, base.accentColor),
    panelBackgroundColor: pickStr(partial.panelBackgroundColor, base.panelBackgroundColor),
    panelBorderColor: pickStr(partial.panelBorderColor, base.panelBorderColor),
    panelBorderWidth: pickNum(partial.panelBorderWidth, base.panelBorderWidth),
    panelBorderRadius: pickNum(partial.panelBorderRadius, base.panelBorderRadius),
    panelFrameTexture: pickStr(partial.panelFrameTexture, base.panelFrameTexture),
    panelFrameSlices: normalizeSlices(partial.panelFrameSlices, base.panelFrameSlices),
    buttonBackgroundColor: pickStr(partial.buttonBackgroundColor, base.buttonBackgroundColor),
    buttonHoverColor: pickStr(partial.buttonHoverColor, base.buttonHoverColor),
    buttonPressedColor: pickStr(partial.buttonPressedColor, base.buttonPressedColor),
    buttonDisabledColor: pickStr(partial.buttonDisabledColor, base.buttonDisabledColor),
    buttonBorderColor: pickStr(partial.buttonBorderColor, base.buttonBorderColor),
    buttonFocusBorderColor: pickStr(partial.buttonFocusBorderColor, base.buttonFocusBorderColor),
    buttonTextColor: pickStr(partial.buttonTextColor, base.buttonTextColor),
    buttonBorderRadius: pickNum(partial.buttonBorderRadius, base.buttonBorderRadius),
    buttonFrameTexture: pickStr(partial.buttonFrameTexture, base.buttonFrameTexture),
    buttonFrameSlices: normalizeSlices(partial.buttonFrameSlices, base.buttonFrameSlices),
  };
}

export function parseGuiThemeJson(
  jsonText: string,
  base: GuiThemeTokens = DEFAULT_GUI_THEME,
): GuiThemeTokens {
  const trimmed = jsonText.trim();
  if (trimmed.length === 0) return mergeGuiTheme(base);
  try {
    const raw = JSON.parse(trimmed) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return mergeGuiTheme(base);
    }
    const rec = raw as Record<string, unknown>;
    const resolvedBase =
      typeof rec['presetId'] === 'string' && isGuiThemePresetId(rec['presetId'])
        ? GUI_THEME_PRESETS[rec['presetId']]
        : base;
    return mergeGuiTheme(resolvedBase, rec as Partial<GuiThemeTokens>);
  } catch {
    return mergeGuiTheme(base);
  }
}

export function serializeGuiThemeJson(theme: GuiThemeTokens, pretty = true): string {
  return JSON.stringify(theme, null, pretty ? 2 : undefined);
}

export function resolveGuiThemeFromRecord(
  presetId: string,
  overridesJson: string,
  rootOverlay?: Partial<GuiThemeTokens> | null,
): GuiThemeTokens {
  const preset = isGuiThemePresetId(presetId) ? GUI_THEME_PRESETS[presetId] : DEFAULT_GUI_THEME;
  const withOverrides =
    overridesJson.trim().length > 0 && overridesJson.trim() !== '{}'
      ? parseGuiThemeJson(overridesJson, preset)
      : mergeGuiTheme(preset);
  return rootOverlay ? mergeGuiTheme(withOverrides, rootOverlay) : withOverrides;
}

/**
 * Resolves the active `GuiThemeTokens` from `WorldStore`'s `GuiThemeJsonResource`,
 * optionally overlaid with `rootOverlay`.
 */
export function getGuiTheme(
  store: WorldStore,
  rootOverlay?: Partial<GuiThemeTokens> | null,
): GuiThemeTokens {
  const rec = store.resource(GuiThemeJsonResource).get();
  return resolveGuiThemeFromRecord(rec.presetId, rec.overridesJson, rootOverlay);
}

export type SetGuiThemeInput =
  | GuiThemePresetId
  | Partial<GuiThemeTokens>
  | {
      readonly presetId?: GuiThemePresetId | string;
      readonly overrides?: Partial<GuiThemeTokens>;
    };

/**
 * Updates `GuiThemeJsonResource` in `WorldStore` with either a preset ID, partial token
 * overrides, or `{ presetId, overrides }`.
 */
export function setGuiTheme(store: WorldStore, partialOrPreset: SetGuiThemeInput): GuiThemeTokens {
  const res = store.resource(GuiThemeJsonResource);
  if (typeof partialOrPreset === 'string') {
    const nextPreset = isGuiThemePresetId(partialOrPreset) ? partialOrPreset : 'midnight-slate';
    res.set({ presetId: nextPreset, overridesJson: '{}' });
    return getGuiTheme(store);
  }

  const cur = res.get();
  if ('presetId' in partialOrPreset || 'overrides' in partialOrPreset) {
    const wrapped = partialOrPreset as {
      readonly presetId?: string;
      readonly overrides?: Partial<GuiThemeTokens>;
    };
    const nextPreset =
      wrapped.presetId && isGuiThemePresetId(wrapped.presetId) ? wrapped.presetId : cur.presetId;
    const nextOverrides = wrapped.overrides ?? {};
    res.set({
      presetId: nextPreset,
      overridesJson: JSON.stringify(nextOverrides),
    });
    return getGuiTheme(store);
  }

  // Merge partial token overrides on top of any existing overrides
  let existingOverrides: Partial<GuiThemeTokens> = {};
  if (cur.overridesJson.trim().length > 0 && cur.overridesJson.trim() !== '{}') {
    try {
      const parsed = JSON.parse(cur.overridesJson) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        existingOverrides = parsed as Partial<GuiThemeTokens>;
      }
    } catch {
      existingOverrides = {};
    }
  }
  const mergedOverrides: Partial<GuiThemeTokens> = {
    ...existingOverrides,
    ...(partialOrPreset as Partial<GuiThemeTokens>),
  };
  res.set({
    presetId: cur.presetId,
    overridesJson: JSON.stringify(mergedOverrides),
  });
  return getGuiTheme(store);
}
