import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Returns a stable callback reference that always invokes the latest closure.
 * Safe for pointer-capture event handlers and window listeners.
 */
export function useEventCallback<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: Args) => ref.current(...args), []);
}
