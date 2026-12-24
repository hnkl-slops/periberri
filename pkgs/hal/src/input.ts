/**
 * Physical Input Device HAL (keyboard, mouse, pointer lock, gamepad, touch)
 * + HeadlessInputDevice for deterministic simulation and testing.
 */

import type { KeyCode } from './keyCode.ts';

export interface GamepadSnapshot {
  readonly index: number;
  readonly id: string;
  readonly connected: boolean;
  readonly axes: Float32Array;
  readonly buttons: Uint8Array;
}

export interface TouchPoint {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly pressure: number;
}

/**
 * Press or release of a key, a mouse button or a finger, in the order the OS or browser reported it.
 * `code` is the `KeyCode` and `button` the `MouseEvent.button` on every platform.
 * `x` and `y` are the position at that moment, in the same space as `mouseX` and `mouseY`.
 *
 * `id` is that of the `TouchPoint`, and stays the same until the finger leaves. A `touchCancel` ends a touch that the
 * system took over, for a call or a gesture of its own. The player did not lift the finger, so a game should drop the
 * action instead of completing it.
 *
 * One finger also acts as the mouse with its left button, and reports `mouseDown` and `mouseUp` beside the touch. It is
 * the first one that comes down outside the areas of `setTouchAreas`.
 */
export type InputDeviceEvent =
  | { readonly type: 'keyDown'; readonly code: KeyCode; readonly repeat: boolean }
  | { readonly type: 'keyUp'; readonly code: KeyCode }
  /** Text that was typed, pasted or picked in an IME, while `setTextInput` has a field. */
  | { readonly type: 'text'; readonly text: string }
  /** The text an IME shows while the player picks what it becomes. It is empty once that is over. */
  | { readonly type: 'composition'; readonly text: string }
  | { readonly type: 'mouseDown'; readonly button: number; readonly x: number; readonly y: number }
  | { readonly type: 'mouseUp'; readonly button: number; readonly x: number; readonly y: number }
  | { readonly type: 'touchStart' | 'touchEnd' | 'touchCancel'; readonly id: number; readonly x: number; readonly y: number };

/**
 * Key combination whose browser default action a game takes over.
 * A modifier set to `true` must be held and one set to `false` must not be. An omitted one is not checked.
 */
export interface KeyChord {
  readonly code: KeyCode;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
}

/** Browser default actions a game takes over. Platforms without a browser ignore them. */
export interface BrowserDefaultRules {
  readonly keys?: readonly KeyChord[];
  /** Suppresses the context menu on right click over the game. */
  readonly contextMenu?: boolean;
}

/** Circle on the screen, in the same space as `mouseX` and `mouseY`. */
export interface TouchArea {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/** The caret of the text field that the player types into, in the same space as `mouseX` and `mouseY`. */
export interface TextInputField {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** A field for a number needs no IME, and a touch screen shows the keys of digits for it. */
  readonly kind: 'text' | 'number';
}

/** Modifier state of a key event, named as on the DOM `KeyboardEvent`. */
export interface KeyChordEventLike {
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** Tells whether a key event matches one of the chords whose default action a game takes over. */
export function matchesAnyKeyChord(chords: readonly KeyChord[], event: KeyChordEventLike): boolean {
  return chords.some(
    (chord) =>
      chord.code === event.code &&
      (chord.ctrl === undefined || chord.ctrl === event.ctrlKey) &&
      (chord.shift === undefined || chord.shift === event.shiftKey) &&
      (chord.alt === undefined || chord.alt === event.altKey) &&
      (chord.meta === undefined || chord.meta === event.metaKey),
  );
}

export interface InputDevice {
  readonly mouseX: number;
  readonly mouseY: number;
  readonly mouseDeltaX: number;
  readonly mouseDeltaY: number;
  readonly wheelDeltaX: number;
  readonly wheelDeltaY: number;
  readonly pointerLocked: boolean;

  isKeyDown(code: KeyCode): boolean;
  getPressedKeys(): readonly KeyCode[];
  isMouseButtonDown(button: number): boolean;
  requestPointerLock(): void;
  exitPointerLock(): void;
  getGamepads(): readonly GamepadSnapshot[];
  /** The fingers on the screen now. A tap shorter than a frame appears only in `getFrameEvents`. */
  getTouches(): readonly TouchPoint[];
  /**
   * Key, mouse button and touch events since the last `endFrame`, oldest first.
   * A press and release that both fall inside one frame appear here though `isKeyDown` never saw them.
   * Each event is the same object on every call, so a reader can tell the events it has already read.
   */
  getFrameEvents(): readonly InputDeviceEvent[];
  /** Replaces the browser default actions the game takes over. */
  preventBrowserDefaults(rules: BrowserDefaultRules): void;
  /** Replaces the areas in which a finger never acts as the mouse. `TouchControls` of `@periberri/core` sets them. */
  setTouchAreas(areas: readonly TouchArea[]): void;
  /**
   * Turns on typing into a text field, or turns it off with `null`. While it is on, `text` and `composition` events tell
   * what is typed, an IME opens its list of candidates at the field, and a touch screen shows its keyboard. The keys an
   * IME takes for itself come with no `keyDown`. `GuiRoot.readTextInput` of `@periberri/gui` calls it.
   */
  setTextInput(field: TextInputField | null): void;

  /** Masks all gameplay input (e.g. while Steam Overlay is active). */
  setMasked(masked: boolean): void;
  isMasked(): boolean;

  /** Polls OS/browser device state at frame start. */
  poll(): void;
  /** Clears per-frame deltas (mouseDelta, wheelDelta) and the frame's events at frame end. */
  endFrame(): void;
  destroy(): void;
}

export class HeadlessInputDevice implements InputDevice {
  mouseX = 0;
  mouseY = 0;
  mouseDeltaX = 0;
  mouseDeltaY = 0;
  wheelDeltaX = 0;
  wheelDeltaY = 0;
  pointerLocked = false;

  private masked = false;
  private readonly keys = new Set<KeyCode>();
  private readonly mouseButtons = new Set<number>();
  private gamepads: GamepadSnapshot[] = [];
  private touches: TouchPoint[] = [];
  /** What `setTouchAreas` was last given. Here no finger acts as the mouse. */
  touchAreas: readonly TouchArea[] = [];
  /** What `setTextInput` was last given. */
  textField: TextInputField | null = null;
  private frameEvents: InputDeviceEvent[] = [];

  /** Setting a held key down again records an auto-repeat, as a browser does. */
  setKey(code: KeyCode, down: boolean): void {
    if (down) {
      this.frameEvents.push({ type: 'keyDown', code, repeat: this.keys.has(code) });
      this.keys.add(code);
      return;
    }
    if (!this.keys.delete(code)) return;
    this.frameEvents.push({ type: 'keyUp', code });
  }

  /** Types `text` at once, as a paste does. Like a real device it does nothing without a text field. */
  typeText(text: string): void {
    if (this.textField) this.frameEvents.push({ type: 'text', text });
  }

  /** Shows `text` as what an IME is composing. */
  composeText(text: string): void {
    if (this.textField) this.frameEvents.push({ type: 'composition', text });
  }

  setMousePosition(x: number, y: number): void {
    this.mouseX = x;
    this.mouseY = y;
  }

  addMouseDelta(dx: number, dy: number): void {
    this.mouseDeltaX += dx;
    this.mouseDeltaY += dy;
  }

  addWheelDelta(dx: number, dy: number): void {
    this.wheelDeltaX += dx;
    this.wheelDeltaY += dy;
  }

  setMouseButton(button: number, down: boolean): void {
    if (this.mouseButtons.has(button) === down) return;
    if (down) this.mouseButtons.add(button);
    else this.mouseButtons.delete(button);
    this.frameEvents.push({ type: down ? 'mouseDown' : 'mouseUp', button, x: this.mouseX, y: this.mouseY });
  }

  setGamepads(pads: GamepadSnapshot[]): void {
    this.gamepads = pads;
  }

  /** Records the fingers that are new as `touchStart` and those that are gone as `touchEnd`. */
  setTouches(touches: TouchPoint[]): void {
    for (const { id, x, y } of this.touches) {
      if (!touches.some((touch) => touch.id === id)) this.frameEvents.push({ type: 'touchEnd', id, x, y });
    }
    for (const { id, x, y } of touches) {
      if (!this.touches.some((touch) => touch.id === id)) this.frameEvents.push({ type: 'touchStart', id, x, y });
    }
    this.touches = touches;
  }

  isKeyDown(code: KeyCode): boolean {
    if (this.masked) return false;
    return this.keys.has(code);
  }

  getPressedKeys(): readonly KeyCode[] {
    if (this.masked) return [];
    return Array.from(this.keys);
  }

  isMouseButtonDown(button: number): boolean {
    if (this.masked) return false;
    return this.mouseButtons.has(button);
  }

  requestPointerLock(): void {
    this.pointerLocked = true;
  }

  exitPointerLock(): void {
    this.pointerLocked = false;
  }

  getGamepads(): readonly GamepadSnapshot[] {
    if (this.masked) return [];
    return this.gamepads;
  }

  getTouches(): readonly TouchPoint[] {
    if (this.masked) return [];
    return this.touches;
  }

  getFrameEvents(): readonly InputDeviceEvent[] {
    if (this.masked) return [];
    return this.frameEvents;
  }

  preventBrowserDefaults(): void {
    // No browser to take defaults from.
  }

  setTouchAreas(areas: readonly TouchArea[]): void {
    this.touchAreas = areas;
  }

  setTextInput(field: TextInputField | null): void {
    this.textField = field;
  }

  setMasked(masked: boolean): void {
    this.masked = masked;
  }

  isMasked(): boolean {
    return this.masked;
  }

  poll(): void {
    // Headless input is explicitly driven by test calls.
  }

  endFrame(): void {
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.wheelDeltaX = 0;
    this.wheelDeltaY = 0;
    this.frameEvents = [];
  }

  destroy(): void {
    this.frameEvents = [];
    this.keys.clear();
    this.mouseButtons.clear();
    this.gamepads = [];
    this.touches = [];
  }
}
