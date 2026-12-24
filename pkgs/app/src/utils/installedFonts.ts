/** Finds out which fonts this machine has. */

declare global {
  interface Window {
    /** Only in browsers based on Chromium, which ask the user first. */
    queryLocalFonts?: () => Promise<readonly { readonly family: string }[]>;
  }
}

const SAMPLE = 'mmmmmmmmmmlliあア永';
/** A font that is there draws the sample alike whatever comes after it. */
const FALLBACKS = ['monospace', 'serif'];
let context: CanvasRenderingContext2D | null = null;

/** Whether text in `family` is drawn with it rather than with the font after it. */
export function hasFont(family: string): boolean {
  context ??= document.createElement('canvas').getContext('2d');
  const measure = (font: string) => {
    context!.font = `72px ${font}`;
    return context!.measureText(SAMPLE).width;
  };
  return FALLBACKS.some((fallback) => measure(`"${family}", ${fallback}`) !== measure(fallback));
}

let listed: readonly string[] | null = null;

/** Every font family of this machine, or nothing where the browser does not tell. */
export async function listInstalledFonts(): Promise<readonly string[]> {
  if (listed !== null || !window.queryLocalFonts) return listed ?? [];
  try {
    listed = [...new Set((await window.queryLocalFonts()).map(({ family }) => family))];
  } catch {
    // The user said no.
    listed = [];
  }
  return listed;
}
