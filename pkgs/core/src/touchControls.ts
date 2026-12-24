/**
 * Sticks and buttons on the screen, without a look of their own. They follow the fingers and stand in for keys, mouse
 * buttons or a gamepad in `ActionMapStack`. The game draws them from `states`.
 */

import type { InputDevice, InputDeviceEvent } from '@periberri/hal';
import { sourcePhysicalKey, type BindingSource } from './bindingSource.ts';

/** Where a control is, in the units of `hal.window`. `x` and `y` lead from the corner to the center of the control. */
export interface TouchControlPlace {
  readonly corner: 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
  readonly x: number;
  readonly y: number;
  /** How far from the center a finger takes hold of it. A stick is fully tilted at this distance. */
  readonly radius: number;
}

type StickAxisSource = Extract<BindingSource, { type: 'keyAxis' | 'gamepadAxis' }>;

/** A stick stands in for two axes, of which `y` grows downwards. */
export interface TouchStick extends TouchControlPlace {
  readonly kind: 'stick';
  readonly id: string;
  readonly xAxis: StickAxisSource;
  readonly yAxis: StickAxisSource;
}

export interface TouchButton extends TouchControlPlace {
  readonly kind: 'button';
  readonly id: string;
  readonly source: Extract<BindingSource, { type: 'key' | 'mouseButton' | 'gamepadButton' }>;
}

export type TouchControl = TouchStick | TouchButton;

/** What a game needs to draw a control. */
export interface TouchControlState {
  readonly id: string;
  readonly kind: TouchControl['kind'];
  /** Center on the screen, in the units of `hal.window`. */
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly held: boolean;
  /** How far a stick is tilted, together at most 1 long. Always 0 for a button. */
  readonly tiltX: number;
  readonly tiltY: number;
}

/** A finger resting near the center of a stick is not meant to move anything. */
const STICK_DEAD_ZONE = 0.15;

export class TouchControls {
  /** The controls to draw. Empty until the player touches the screen, and again after a key is pressed. */
  states: readonly TouchControlState[] = [];

  private controls: readonly TouchControl[] = [];
  private shown = false;
  /** Finger on each control, by the id of the control. */
  private readonly fingers = new Map<string, number>();
  private readonly amounts = new Map<string, number>();
  private readonly pressed = new Set<string>();
  private readonly readEvents = new WeakSet<InputDeviceEvent>();
  private readonly listeners = new Set<() => void>();
  /** Areas the input device was last told about, as text. */
  private sentAreas = '[]';

  /** Replaces the controls, for example with none while a menu is open. A finger keeps a control that stays. */
  set(controls: readonly TouchControl[]): void {
    this.controls = controls;
    for (const id of this.fingers.keys()) {
      if (!controls.some((control) => control.id === id)) this.fingers.delete(id);
    }
  }

  /** `listener` runs whenever `states` was replaced. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** How far the key, button or axis named by `sourcePhysicalKey` is pressed. */
  getAmount(physicalKey: string): number {
    return this.amounts.get(physicalKey) ?? 0;
  }

  /** Keys and buttons that went down in this frame, including taps that are already over. */
  getPressed(): ReadonlySet<string> {
    return this.pressed;
  }

  /** Reads the fingers of the frame. `width` and `height` are the size of the window. */
  update(input: InputDevice, width: number, height: number): void {
    this.pressed.clear();
    this.amounts.clear();
    const places = this.controls.map((control) => ({
      control,
      x: control.corner.endsWith('Left') ? control.x : width - control.x,
      y: control.corner.startsWith('top') ? control.y : height - control.y,
    }));

    for (const event of input.getFrameEvents()) {
      if (this.readEvents.has(event)) continue;
      this.readEvents.add(event);
      if (event.type === 'keyDown') {
        this.shown = false;
        this.fingers.clear();
      } else if (event.type === 'touchStart') {
        // The finger that brings the controls up cannot have aimed at one.
        if (this.shown) this.takeHold(places, event.id, event.x, event.y);
        this.shown = true;
      } else if (event.type === 'touchEnd' || event.type === 'touchCancel') {
        for (const [id, finger] of this.fingers) if (finger === event.id) this.fingers.delete(id);
      }
    }

    const touches = input.getTouches();
    const states: TouchControlState[] = [];
    for (const { control, x, y } of this.shown ? places : []) {
      const touch = touches.find(({ id }) => id === this.fingers.get(control.id));
      if (!touch) this.fingers.delete(control.id);
      let tiltX = 0;
      let tiltY = 0;
      if (touch && control.kind === 'button') {
        this.amounts.set(sourcePhysicalKey(control.source), 1);
      } else if (touch && control.kind === 'stick') {
        const length = Math.hypot(touch.x - x, touch.y - y);
        const reach = Math.max(length, control.radius);
        tiltX = (touch.x - x) / reach;
        tiltY = (touch.y - y) / reach;
        if (length / control.radius > STICK_DEAD_ZONE) {
          this.tilt(control.xAxis, tiltX);
          this.tilt(control.yAxis, tiltY);
        }
      }
      const { id, kind, radius } = control;
      states.push({ id, kind, x, y, radius, held: touch !== undefined, tiltX, tiltY });
    }
    this.publish(states);

    const areas = states.map(({ x, y, radius }) => ({ x, y, radius }));
    const areasText = JSON.stringify(areas);
    if (areasText === this.sentAreas) return;
    this.sentAreas = areasText;
    input.setTouchAreas(areas);
  }

  /** Gives the finger the nearest free control it is on. */
  private takeHold(
    places: ReadonlyArray<{ readonly control: TouchControl; readonly x: number; readonly y: number }>,
    finger: number,
    x: number,
    y: number,
  ): void {
    let nearest: TouchControl | undefined;
    let nearestDistance = Infinity;
    for (const place of places) {
      const distance = Math.hypot(x - place.x, y - place.y);
      if (distance > place.control.radius || distance >= nearestDistance || this.fingers.has(place.control.id)) continue;
      nearest = place.control;
      nearestDistance = distance;
    }
    if (!nearest) return;
    this.fingers.set(nearest.id, finger);
    if (nearest.kind === 'button') this.pressed.add(sourcePhysicalKey(nearest.source));
  }

  /** Two controls may stand in for one key, of which the one pressed further counts. */
  private tilt(axis: StickAxisSource, amount: number): void {
    if (axis.type === 'gamepadAxis') {
      this.amounts.set(sourcePhysicalKey(axis), amount);
      return;
    }
    const key = sourcePhysicalKey({ type: 'key', code: amount < 0 ? axis.negative : axis.positive });
    this.amounts.set(key, Math.max(this.getAmount(key), Math.abs(amount)));
  }

  private publish(states: readonly TouchControlState[]): void {
    const isSame =
      states.length === this.states.length &&
      states.every((state, i) => {
        const old = this.states[i]!;
        return (
          state.id === old.id &&
          state.kind === old.kind &&
          state.x === old.x &&
          state.y === old.y &&
          state.radius === old.radius &&
          state.held === old.held &&
          state.tiltX === old.tiltX &&
          state.tiltY === old.tiltY
        );
      });
    if (isSame) return;
    this.states = states;
    for (const listener of this.listeners) listener();
  }
}
