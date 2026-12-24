import type { TouchControls, TouchControlState } from '@periberri/core';
import { useEffect, useState } from './hooks.ts';

/**
 * The sticks and buttons on the screen, for a component that draws them. Positions are in the units of `hal.window`,
 * so divide them by the scale of a `GuiRoot` that has one. Draw them with `pointerEvents: 'none'`: `TouchControls`
 * follows the fingers itself.
 */
export function useTouchControls(touch: TouchControls): readonly TouchControlState[] {
  const [states, setStates] = useState(touch.states);
  useEffect(() => {
    setStates(touch.states);
    return touch.onChange(() => setStates(touch.states));
  }, [touch]);
  return states;
}
