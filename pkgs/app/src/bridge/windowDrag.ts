import { isTauriEnvironment, moveNativeWindow } from './tauriBridge.ts';

/** Pointer travel in CSS pixels that turns a press into a drag. */
const DRAG_THRESHOLD = 3;

/** Time in milliseconds that macOS gets to take over a drag before the page moves the window. */
const NATIVE_DRAG_GRACE = 100;

/**
 * The top left corner of the window on the screen. The page fills the whole window under the overlay title bar.
 * `window.screenX` and `window.screenY` do not follow the window in a WKWebView.
 */
function windowPositionAt(e: MouseEvent): { x: number; y: number } {
  return { x: e.screenX - e.clientX, y: e.screenY - e.clientY };
}

/**
 * Moves the window from its drag regions when macOS does not.
 *
 * Tauri starts a native drag from `data-tauri-drag-region`, and the page gets no pointer moves while it runs.
 * On macOS 27.2 the window server often drops that drag, and the moves keep coming to the page.
 * https://github.com/warpdotdev/warp/issues/16508
 */
export function installWindowDragFallback(): void {
  if (!isTauriEnvironment() || !/Mac/i.test(navigator.userAgent)) return;

  let press: { time: number; x: number; y: number; window: { x: number; y: number } } | null = null;
  let dragging = false;
  let target: { x: number; y: number } | null = null;
  let sending = false;

  // One request at a time, so that an older position never lands after a newer one.
  const moveToTarget = async () => {
    if (sending) return;
    sending = true;
    while (target) {
      const { x, y } = target;
      target = null;
      await moveNativeWindow(x, y);
    }
    sending = false;
  };

  // Tauri stops the event at `document`, so these listen on `window` in the capture phase.
  window.addEventListener(
    'mousedown',
    (e) => {
      dragging = false;
      press =
        e.button === 0 &&
        e.detail === 1 &&
        e.target instanceof HTMLElement &&
        e.target.hasAttribute('data-tauri-drag-region')
          ? { time: e.timeStamp, x: e.screenX, y: e.screenY, window: windowPositionAt(e) }
          : null;
    },
    true,
  );

  window.addEventListener(
    'mousemove',
    (e) => {
      if (!press) return;
      if ((e.buttons & 1) === 0) {
        press = null;
        return;
      }
      const dx = e.screenX - press.x;
      const dy = e.screenY - press.y;
      if (!dragging) {
        if (e.timeStamp - press.time < NATIVE_DRAG_GRACE || Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        const { x, y } = windowPositionAt(e);
        if (x !== press.window.x || y !== press.window.y) {
          press = null;
          return;
        }
        dragging = true;
      }
      target = { x: press.window.x + dx, y: press.window.y + dy };
      void moveToTarget();
    },
    true,
  );

  window.addEventListener(
    'mouseup',
    () => {
      press = null;
    },
    true,
  );
}
