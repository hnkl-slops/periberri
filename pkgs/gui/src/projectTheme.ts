/**
 * The theme of a project, from its `ui/theme.yaml`. It is for the whole program and wins over every look the code
 * gives, so what is edited in Studio is what the game shows.
 */

import { GUI_THEME_PRESETS, isGuiThemePresetId, type GuiThemePresetId, type GuiThemeTokens } from './theme.ts';
import type { GuiStyle } from './types.ts';

/** How `ui/theme.yaml` restyles one element. The states go on top while the element is in them. */
export interface ElementTheme extends GuiStyle {
  readonly hovered?: GuiStyle;
  readonly pressed?: GuiStyle;
  readonly focused?: GuiStyle;
}

export interface ProjectTheme {
  /** The tokens of `preset` with those of `tokens` on top, for the parts of `@periberri/gui`. Other packages derive their own look from it too. */
  readonly tokens: Partial<GuiThemeTokens>;
  /** Styles by the `id` an element has in the code. */
  readonly elements: Readonly<Record<string, ElementTheme>>;
  /** What other packages read, by their name in the file, such as `novel`. */
  readonly sections: Readonly<Record<string, unknown>>;
}

const NO_THEME: ProjectTheme = { tokens: {}, elements: {}, sections: {} };

let current = NO_THEME;
let version = 0;

function readMapping(raw: unknown, where: string): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`ui/theme.yaml: ${where} must be a mapping`);
  return raw as Record<string, unknown>;
}

/** Puts the parsed contents of `ui/theme.yaml` in place, or takes the theme away with `null`. */
export function setProjectTheme(raw: unknown): void {
  const { preset, tokens, elements, ...sections } = readMapping(raw, 'the file');
  if (preset !== undefined && !isGuiThemePresetId(String(preset))) {
    throw new Error(`ui/theme.yaml: no preset is called "${preset}". There are: ${Object.keys(GUI_THEME_PRESETS).join(', ')}`);
  }
  const styles = readMapping(elements, 'elements');
  current = {
    tokens: {
      ...(isGuiThemePresetId(String(preset)) && GUI_THEME_PRESETS[String(preset) as GuiThemePresetId]),
      ...readMapping(tokens, 'tokens'),
    },
    elements: Object.fromEntries(Object.entries(styles).map(([id, style]) => [id, readMapping(style, `elements.${id}`)])),
    sections,
  };
  version += 1;
}

export function getProjectTheme(): ProjectTheme {
  return current;
}

/** Counts the times the theme has changed, for what is laid out or drawn with it. */
export function projectThemeVersion(): number {
  return version;
}
