/**
 * Web font loading, for the caches of measured and rasterized text. Until a web font arrives, the
 * browser measures and draws its text in a fallback font. Native builds have no web fonts, so the
 * version never moves there.
 */

const listeners = new Set<() => void>();
let version = 0;
let watching = false;

/** A page has its FontFaceSet on `document.fonts`, and a worker on `self.fonts`. */
export function getFontFaceSet(): FontFaceSet | undefined {
  const scope = globalThis as { fonts?: FontFaceSet; document?: { fonts?: FontFaceSet } };
  return scope.fonts ?? scope.document?.fonts;
}

function watch(): void {
  if (watching) return;
  watching = true;
  getFontFaceSet()?.addEventListener('loadingdone', () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  });
}

/**
 * Counts the times web fonts have finished loading. Text measured or rasterized under an older
 * count may be in a fallback font, so a cache of such text is dropped when the count moves.
 */
export function loadedFontsVersion(): number {
  watch();
  return version;
}

/** Calls `listener` each time web fonts finish loading. Returns the function that stops it. */
export function onFontsLoaded(listener: () => void): () => void {
  watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
