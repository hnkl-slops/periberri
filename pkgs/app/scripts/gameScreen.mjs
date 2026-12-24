/**
 * The box around the canvas of a page, which applies `display` of `periberri.yaml`. The box goes fullscreen in place of the
 * canvas, since a browser stretches a fullscreen element over the whole screen.
 */

import { parseAspectRatio } from '../../builder/src/displaySettings.ts';

/** Shown while a phone is held the wrong way: the phone as it is in dashes, an arrow, and the phone as it should be. */
export const ROTATE_PICTURE = `<div class="periberri-rotate"><svg viewBox="0 0 96 96" role="img" aria-label="Rotate your device" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
  <rect x="10" y="8" width="34" height="62" rx="6" stroke-dasharray="1 8" />
  <rect x="26" y="52" width="62" height="34" rx="6" fill="#111827" />
  <path d="M56 18a24 24 0 0 1 22 22M70 33l8 8 8-8" />
</svg></div>`;

/** The style of the box `.periberri-screen`, of the canvas in it and of `ROTATE_PICTURE`. */
export function gameScreenStyle({ mobile, desktop }) {
  const ratio = parseAspectRatio(desktop.aspectRatio);
  const rules = [
    // An automatic row would take its height from the picture in the canvas, which has the old shape after a turn.
    '.periberri-screen { display: grid; grid-template: 100% / 100%; place-items: center; width: 100%; height: 100%; }',
    // Without touch-action, a drag scrolls or zooms the page, and the browser takes the touch away from the game.
    '.periberri-screen > canvas { display: block; width: 100%; height: 100%; touch-action: none; }',
  ];
  if (ratio !== null) {
    // Whole pixels, because the HAL gives the game a whole width and height.
    rules.push(`@media not (pointer: coarse) {
  .periberri-screen { background: ${desktop.letterboxColor}; }
  .periberri-screen > canvas { width: round(down, min(100vw, 100vh * ${ratio}), 1px); height: round(down, min(100vh, 100vw / ${ratio}), 1px); }
}`);
  }
  if (mobile.orientation !== 'any') {
    const wrongOrientation = mobile.orientation === 'landscape' ? 'portrait' : 'landscape';
    rules.push(
      '.periberri-rotate { display: none; position: fixed; inset: 0; place-items: center; background: #111827; color: #f9fafb; touch-action: none; }',
      `.periberri-rotate > svg { width: 40vmin; height: 40vmin;${mobile.orientation === 'portrait' ? ' transform: rotate(90deg);' : ''} }`,
      `@media (pointer: coarse) and (orientation: ${wrongOrientation}) { .periberri-rotate { display: grid; } }`,
    );
  }
  return rules.join('\n');
}

/** Holds a phone or a tablet in `orientation` while `box` is fullscreen. Leaving fullscreen ends the lock. */
export function lockOrientationInFullscreen(box, orientation) {
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement !== box || !matchMedia('(pointer: coarse)').matches) return;
    // Where the browser cannot lock, `ROTATE_PICTURE` asks the player instead.
    window.screen.orientation?.lock?.(orientation === 'portrait' ? 'portrait-primary' : orientation)?.catch(() => {});
  });
}
