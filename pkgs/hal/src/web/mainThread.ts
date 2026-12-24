/**
 * Browser work that needs the document, shared by `createWebHal` and `hostWorkerGame`.
 */

/** Shows `element` fullscreen, or leaves fullscreen. The browser refuses to enter without a recent user gesture. */
export function setElementFullscreen(element: HTMLElement, fullscreen: boolean): void {
  if (typeof document === 'undefined') return;
  const warnRefused = (error: unknown): void => console.warn('[periberri] fullscreen was refused', error);
  if (fullscreen) {
    element.requestFullscreen?.()?.catch(warnRefused);
  } else if (document.fullscreenElement) {
    document.exitFullscreen?.()?.catch(warnRefused);
  }
}

/**
 * Calls `onChange` when `devicePixelRatio` has changed, as when the window moves to a screen of another density.
 * Returns a function that stops it.
 *
 * It compares the ratio on every animation frame. A `ResizeObserver` stays silent while the CSS size is the same, and
 * Chrome sends no `change` event of a `resolution` media query when its developer tools change the ratio.
 */
export function watchPixelRatio(onChange: () => void): () => void {
  let ratio = window.devicePixelRatio;
  let frame = 0;
  const check = (): void => {
    frame = requestAnimationFrame(check);
    if (window.devicePixelRatio === ratio) return;
    ratio = window.devicePixelRatio;
    onChange();
  };
  frame = requestAnimationFrame(check);
  return () => cancelAnimationFrame(frame);
}
