/** The `display` section of `periberri.yaml`: how the game may be turned on a phone, and its shape in a desktop window. */

export const SCREEN_ORIENTATIONS = ['any', 'portrait', 'landscape'] as const;
export type ScreenOrientation = (typeof SCREEN_ORIENTATIONS)[number];

/** `immersive` puts the title bar over the picture of the game, and `reserved` keeps the top of the window free for it. */
export const TITLE_BAR_MODES = ['immersive', 'reserved'] as const;
export type TitleBarMode = (typeof TITLE_BAR_MODES)[number];

export interface DisplaySettings {
  mobile: {
    orientation: ScreenOrientation;
  };
  desktop: {
    /** Width and height such as `16:9`, which `parseAspectRatio` reads. Empty to fill the window. */
    aspectRatio: string;
    /** Color of the bars beside a game that does not fill the window, as `#rrggbb`. */
    letterboxColor: string;
    titleBar: TitleBarMode;
  };
}

const DEFAULT_LETTERBOX_COLOR = '#000000';

const isOrientation = (v: unknown): v is ScreenOrientation => SCREEN_ORIENTATIONS.some((orientation) => orientation === v);
const isTitleBarMode = (v: unknown): v is TitleBarMode => TITLE_BAR_MODES.some((mode) => mode === v);
const isLetterboxColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The width of `16:9` over its height, or `null` for text of another form. */
export function parseAspectRatio(text: string): number | null {
  const parts = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(text);
  if (!parts) return null;
  const ratio = Number(parts[1]) / Number(parts[2]);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

/** Reads `display`. A value that `checkDisplaySettings` refuses counts as left out. */
export function decodeDisplaySettings(display: unknown): DisplaySettings {
  const { mobile, desktop } = asRecord(display);
  const { orientation } = asRecord(mobile);
  const { aspectRatio, letterboxColor, titleBar } = asRecord(desktop);
  return {
    mobile: { orientation: isOrientation(orientation) ? orientation : 'any' },
    desktop: {
      aspectRatio: typeof aspectRatio === 'string' && parseAspectRatio(aspectRatio) !== null ? aspectRatio : '',
      letterboxColor: isLetterboxColor(letterboxColor) ? letterboxColor : DEFAULT_LETTERBOX_COLOR,
      titleBar: isTitleBarMode(titleBar) ? titleBar : 'immersive',
    },
  };
}

export interface DisplayProblem {
  /** The keys that lead to the value from the root of `periberri.yaml`. */
  readonly path: readonly string[];
  readonly message: string;
}

/** Says which values of `display` have no effect, and why. */
export function checkDisplaySettings(display: unknown): DisplayProblem[] {
  const { mobile, desktop } = asRecord(display);
  const { orientation } = asRecord(mobile);
  const { aspectRatio, letterboxColor, titleBar } = asRecord(desktop);
  const problems: DisplayProblem[] = [];
  if (orientation !== undefined && !isOrientation(orientation)) {
    problems.push({ path: ['display', 'mobile', 'orientation'], message: `Expected one of ${SCREEN_ORIENTATIONS.join(', ')}.` });
  }
  const hasAspectRatio = aspectRatio !== undefined && aspectRatio !== '';
  if (hasAspectRatio && (typeof aspectRatio !== 'string' || parseAspectRatio(aspectRatio) === null)) {
    problems.push({ path: ['display', 'desktop', 'aspectRatio'], message: 'Expected a width and a height such as "16:9".' });
  }
  if (letterboxColor !== undefined) {
    const path = ['display', 'desktop', 'letterboxColor'];
    if (!isLetterboxColor(letterboxColor)) problems.push({ path, message: 'Expected a color such as "#101820".' });
    else if (!hasAspectRatio) problems.push({ path, message: 'There are no bars to color without an aspectRatio.' });
  }
  if (titleBar !== undefined && !isTitleBarMode(titleBar)) {
    problems.push({ path: ['display', 'desktop', 'titleBar'], message: `Expected one of ${TITLE_BAR_MODES.join(', ')}.` });
  }
  return problems;
}
