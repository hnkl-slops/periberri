import type { KeyCode } from '@periberri/hal';

export type BindingSource =
  | { readonly type: 'key'; readonly code: KeyCode }
  | { readonly type: 'mouseButton'; readonly button: number }
  | { readonly type: 'mouseAxis'; readonly axis: 'x' | 'y' | 'wheelX' | 'wheelY'; readonly scale?: number }
  | { readonly type: 'keyAxis'; readonly positive: KeyCode; readonly negative: KeyCode }
  | { readonly type: 'gamepadButton'; readonly button: number; readonly padIndex?: number }
  | { readonly type: 'gamepadAxis'; readonly axis: number; readonly deadzone?: number; readonly padIndex?: number };

/** Name of the key, button or axis of a source, the same for every source that reads it. */
export function sourcePhysicalKey(src: BindingSource): string {
  switch (src.type) {
    case 'key':
      return `k:${src.code}`;
    case 'mouseButton':
      return `mb:${src.button}`;
    case 'mouseAxis':
      return `ma:${src.axis}`;
    case 'keyAxis':
      return `ka:${src.positive}:${src.negative}`;
    case 'gamepadButton':
      return `gb:${src.padIndex ?? 0}:${src.button}`;
    case 'gamepadAxis':
      return `ga:${src.padIndex ?? 0}:${src.axis}`;
  }
}
