/** The fonts that Studio offers, and the CSS lists of them that styles hold. */

/** Names that stand for a font of the player's own machine. Every platform has something for them. */
export const GENERIC_FAMILIES = ['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'] as const;

/** Fonts that come with macOS, iOS or Windows, and those that the page of a preview loads. */
export const COMMON_FAMILIES = [
  'Arial',
  'Avenir Next',
  'BIZ UDGothic',
  'BIZ UDMincho',
  'Calibri',
  'Cambria',
  'Chalkboard',
  'Comic Sans MS',
  'Consolas',
  'Courier New',
  'Fredoka',
  'Futura',
  'Georgia',
  'Helvetica Neue',
  'Hiragino Maru Gothic ProN',
  'Hiragino Mincho ProN',
  'Hiragino Sans',
  'Impact',
  'Klee',
  'Meiryo',
  'Menlo',
  'Palatino',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Toppan Bunkyu Gothic',
  'Toppan Bunkyu Mincho',
  'Trebuchet MS',
  'Tsukushi A Round Gothic',
  'UD Digi Kyokasho N-R',
  'Verdana',
  'YuGothic',
  'YuKyokasho Yoko',
  'YuMincho',
  'Yu Gothic',
  'Yu Mincho',
  'Zen Maru Gothic',
] as const;

export const isGenericFamily = (family: string): boolean => (GENERIC_FAMILIES as readonly string[]).includes(family);

/** Reads a CSS `font-family` list, such as `"Klee One", cursive`, into its names. A name that comes again is left out. */
export function parseFontList(list: string): string[] {
  const names = Array.from(list.matchAll(/"([^"]*)"|'([^']*)'|([^,"']+)/g), ([, double, single, bare]) => (double ?? single ?? bare!).trim());
  return [...new Set(names.filter((name) => name !== ''))];
}

/** Writes names as a CSS `font-family` list. Generic families only work without quotes. */
export function formatFontList(families: readonly string[]): string {
  return families.map((family) => (isGenericFamily(family) ? family : `"${family.replaceAll('"', '')}"`)).join(', ');
}

/** Adds `family` before the generic ones, since a generic one always has a font and nothing after it is reached. */
export function addToFontList(families: readonly string[], family: string): string[] {
  const generic = families.findIndex(isGenericFamily);
  const at = generic === -1 || isGenericFamily(family) ? families.length : generic;
  return families.toSpliced(at, 0, family);
}
