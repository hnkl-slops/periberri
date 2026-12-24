import type { InputDeviceEvent, TouchArea } from './input.ts';

type TouchDeviceEvent = Extract<InputDeviceEvent, { readonly id: number }>;
type MouseDeviceEvent = Extract<InputDeviceEvent, { readonly button: number }>;

/**
 * Lets one finger act as the mouse with its left button held, so that menus made for a mouse can be tapped and dragged.
 * It is the first finger that comes down outside the areas the game keeps for touches.
 */
export class TouchMouse {
  private finger: number | null = null;
  private areas: readonly TouchArea[] = [];

  setAreas(areas: readonly TouchArea[]): void {
    this.areas = areas;
  }

  isFinger(id: number): boolean {
    return this.finger === id;
  }

  /** Returns the mouse event that a touch event stands for as well. */
  translate({ type, id, x, y }: TouchDeviceEvent): MouseDeviceEvent | undefined {
    if (type === 'touchStart') {
      if (this.finger !== null || this.areas.some((area) => Math.hypot(x - area.x, y - area.y) <= area.radius)) return;
      this.finger = id;
      return { type: 'mouseDown', button: 0, x, y };
    }
    if (this.finger !== id) return;
    this.finger = null;
    return { type: 'mouseUp', button: 0, x, y };
  }
}
