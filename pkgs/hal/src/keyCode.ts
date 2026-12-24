type Letter =
  | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M'
  | 'N' | 'O' | 'P' | 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W' | 'X' | 'Y' | 'Z';
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type Side = 'Left' | 'Right';

/**
 * Name of a key by its place on the keyboard, as `KeyboardEvent.code` gives it. `KeyQ` is the key right of Tab, also on
 * a keyboard that has an A there.
 *
 * Every platform uses these names. Keys that only few keyboards have, such as those for media, are not listed. The
 * input reports them all the same.
 */
export type KeyCode =
  | `Key${Letter}`
  | `Digit${Digit}`
  | `Arrow${'Up' | 'Down' | Side}`
  | `${'Shift' | 'Control' | 'Alt' | 'Meta' | 'Bracket'}${Side}`
  | `F${Exclude<Digit, '0'>}`
  | `F1${Digit}`
  | `F2${'0' | '1' | '2' | '3' | '4'}`
  | `Numpad${Digit | 'Add' | 'Subtract' | 'Multiply' | 'Divide' | 'Decimal' | 'Comma' | 'Equal' | 'Enter'}`
  | 'Space'
  | 'Enter'
  | 'Escape'
  | 'Tab'
  | 'Backspace'
  | 'Delete'
  | 'Insert'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown'
  | 'CapsLock'
  | 'NumLock'
  | 'ScrollLock'
  | 'PrintScreen'
  | 'Pause'
  | 'ContextMenu'
  | 'Backquote'
  | 'Minus'
  | 'Equal'
  | 'Backslash'
  | 'Semicolon'
  | 'Quote'
  | 'Comma'
  | 'Period'
  | 'Slash'
  | 'IntlBackslash'
  | 'IntlRo'
  | 'IntlYen'
  | 'Convert'
  | 'NonConvert'
  | 'KanaMode'
  | 'Lang1'
  | 'Lang2';
