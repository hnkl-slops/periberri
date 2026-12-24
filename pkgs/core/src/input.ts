/**
 * ActionMapStack: priority-ordered stack of InputContexts mapping physical device inputs
 * (keys, mouse buttons, mouse/wheel axes, gamepads) to logical actions with consume rules.
 */

import type { InputDevice, InputDeviceEvent, KeyCode } from '@periberri/hal';
import { sourcePhysicalKey, type BindingSource } from './bindingSource.ts';
import { TouchControls } from './touchControls.ts';

export interface ActionBinding {
  readonly action: string;
  readonly sources: readonly BindingSource[];
  /** When `true` (default), bound physical inputs are consumed so lower-priority contexts do not see them. */
  readonly consume?: boolean;
}

export interface InputContext {
  readonly id: string;
  /** Higher priority contexts evaluate first. */
  readonly priority: number;
  /** When `true`, stops all lower-priority contexts from receiving any input (e.g. modal menu). */
  readonly consumeAll?: boolean;
  readonly bindings: readonly ActionBinding[];
}

interface ActionState {
  value: number;
  down: boolean;
  prevDown: boolean;
  /** A bound key or button went down during the frame, even if it was released before `update`. */
  pressEvent: boolean;
}

/**
 * How far a source is pressed or moved, or 0 when a higher context has taken it.
 *
 * Written with `if` because Perry 0.5.1665 rounds the results of a `switch` with a `return 0` in it to whole numbers
 * when the function is called in a loop.
 */
function evaluateSource(
  src: BindingSource,
  input: InputDevice,
  touch: TouchControls,
  consumed: Set<string>,
): number {
  const readKey = (code: KeyCode): number => {
    const physical = sourcePhysicalKey({ type: 'key', code });
    if (consumed.has(physical)) return 0;
    return input.isKeyDown(code) ? 1 : touch.getAmount(physical);
  };
  if (src.type === 'key') return readKey(src.code);
  if (src.type === 'keyAxis') return readKey(src.positive) - readKey(src.negative);

  const physical = sourcePhysicalKey(src);
  if (consumed.has(physical)) return 0;
  if (src.type === 'mouseButton') return input.isMouseButtonDown(src.button) ? 1 : touch.getAmount(physical);
  if (src.type === 'mouseAxis') {
    const scale = src.scale ?? 1;
    if (src.axis === 'x') return input.mouseDeltaX * scale;
    if (src.axis === 'y') return input.mouseDeltaY * scale;
    if (src.axis === 'wheelX') return input.wheelDeltaX * scale;
    return input.wheelDeltaY * scale;
  }
  const pad = input.getGamepads()[src.padIndex ?? 0];
  if (src.type === 'gamepadButton') {
    return pad?.connected && (pad.buttons[src.button] ?? 0) !== 0 ? 1 : touch.getAmount(physical);
  }
  const raw = pad?.connected ? (pad.axes[src.axis] ?? 0) : 0;
  return Math.abs(raw) < (src.deadzone ?? 0.15) ? touch.getAmount(physical) : raw;
}

/**
 * Collects the physical keys of `sourcePhysicalKey` pressed by events not yet in `read`,
 * and adds those events to `read`.
 */
function collectFramePresses(input: InputDevice, read: WeakSet<InputDeviceEvent>, pressed: Set<string>): void {
  pressed.clear();
  const events = input.getFrameEvents();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (read.has(ev)) continue;
    read.add(ev);
    if (ev.type === 'keyDown' && !ev.repeat) pressed.add(`k:${ev.code}`);
    else if (ev.type === 'mouseDown') pressed.add(`mb:${ev.button}`);
  }
}

function markConsumed(src: BindingSource, consumed: Set<string>): void {
  if (src.type === 'keyAxis') {
    consumed.add(`k:${src.positive}`);
    consumed.add(`k:${src.negative}`);
  } else {
    consumed.add(sourcePhysicalKey(src));
  }
}

export class ActionMapStack {
  /** Sticks and buttons on the screen, which stand in for the sources of the bindings. */
  readonly touch = new TouchControls();

  private readonly contexts: InputContext[] = [];
  private readonly states = new Map<string, ActionState>();
  private readonly consumed = new Set<string>();
  private readonly touchedActions = new Set<string>();
  private readonly pressedInFrame = new Set<string>();
  /** Keeps a second `update` before `input.endFrame()` from counting the same press again. */
  private readonly readEvents = new WeakSet<InputDeviceEvent>();

  /** Pushes (or replaces by `id`) an `InputContext` and maintains descending priority order. */
  push(context: InputContext): void {
    const existingIdx = this.contexts.findIndex((c) => c.id === context.id);
    if (existingIdx !== -1) {
      this.contexts.splice(existingIdx, 1);
    }
    this.contexts.push(context);
    this.contexts.sort((a, b) => b.priority - a.priority);
  }

  /** Removes the highest-priority context (or the context matching `id`). */
  pop(id?: string): InputContext | undefined {
    if (this.contexts.length === 0) return undefined;
    if (id === undefined) {
      return this.contexts.shift();
    }
    const idx = this.contexts.findIndex((c) => c.id === id);
    if (idx === -1) return undefined;
    return this.contexts.splice(idx, 1)[0];
  }

  remove(id: string): boolean {
    return this.pop(id) !== undefined;
  }

  has(id: string): boolean {
    return this.contexts.some((c) => c.id === id);
  }

  getContexts(): readonly InputContext[] {
    return this.contexts;
  }

  private getOrCreateState(action: string): ActionState {
    let st = this.states.get(action);
    if (!st) {
      st = { value: 0, down: false, prevDown: false, pressEvent: false };
      this.states.set(action, st);
    }
    return st;
  }

  /**
   * Evaluates all active contexts against `input` for the current frame, including the events not read yet.
   * `touch` has to be updated before.
   */
  update(input: InputDevice): void {
    // Shift previous down state and zero current values.
    for (const st of this.states.values()) {
      st.prevDown = st.down;
      st.value = 0;
      st.down = false;
      st.pressEvent = false;
    }

    if (input.isMasked()) {
      return;
    }

    this.consumed.clear();
    this.touchedActions.clear();
    collectFramePresses(input, this.readEvents, this.pressedInFrame);
    for (const physical of this.touch.getPressed()) this.pressedInFrame.add(physical);

    for (let cIdx = 0; cIdx < this.contexts.length; cIdx++) {
      const ctx = this.contexts[cIdx]!;
      for (let bIdx = 0; bIdx < ctx.bindings.length; bIdx++) {
        const binding = ctx.bindings[bIdx]!;
        const shouldConsume = binding.consume !== false;
        let bestValue = 0;
        let pressEvent = false;

        for (let sIdx = 0; sIdx < binding.sources.length; sIdx++) {
          const src = binding.sources[sIdx]!;
          const v = evaluateSource(src, input, this.touch, this.consumed);
          if (Math.abs(v) > Math.abs(bestValue)) {
            bestValue = v;
          }
          const physical = sourcePhysicalKey(src);
          if (!this.consumed.has(physical)) {
            pressEvent ||= this.pressedInFrame.has(physical);
          }
          if (shouldConsume) {
            markConsumed(src, this.consumed);
          }
        }

        if (!this.touchedActions.has(binding.action)) {
          const st = this.getOrCreateState(binding.action);
          st.value = bestValue;
          st.down = Math.abs(bestValue) > 0.5;
          st.pressEvent = pressEvent;
          this.touchedActions.add(binding.action);
        }
      }

      if (ctx.consumeAll) {
        break;
      }
    }
  }

  isDown(action: string): boolean {
    return this.states.get(action)?.down ?? false;
  }

  /**
   * True on the frame the action goes down from up, including a tap released within that frame.
   * Pressing a second key of an action already held does not count.
   */
  justPressed(action: string): boolean {
    const st = this.states.get(action);
    return st !== undefined && !st.prevDown && (st.down || st.pressEvent);
  }

  /**
   * True on the frame the action goes up after its last key is released, including a tap pressed within that frame.
   * Releasing one key of an action while another stays held does not count.
   */
  justReleased(action: string): boolean {
    const st = this.states.get(action);
    return st !== undefined && !st.down && (st.prevDown || st.pressEvent);
  }

  axis(action: string): number {
    return this.states.get(action)?.value ?? 0;
  }

  reset(): void {
    this.states.clear();
  }
}
