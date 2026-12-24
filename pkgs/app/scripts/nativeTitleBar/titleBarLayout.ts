/** Where the parts of a game's title bar go. Lengths are in layout units. */

/** What the buttons of a title bar look like. The system draws those of macOS itself. */
export type TitleBarLook = 'macos' | 'windows' | 'gnome' | 'other';
export type WindowButton = 'minimize' | 'maximize' | 'close';

interface LookMetrics {
  /** Of the row that the window is dragged by, unless the system has one of its own. */
  readonly height: number;
  readonly buttons: readonly WindowButton[];
  readonly buttonWidth: number;
  /** Between the buttons and the right edge. */
  readonly margin: number;
  /** What the buttons of the system take on the left. */
  readonly left: number;
}

export const LOOKS: Readonly<Record<TitleBarLook, LookMetrics>> = {
  macos: { height: 32, buttons: [], buttonWidth: 0, margin: 0, left: 72 },
  windows: { height: 32, buttons: ['minimize', 'maximize', 'close'], buttonWidth: 46, margin: 0, left: 0 },
  gnome: { height: 38, buttons: ['close'], buttonWidth: 36, margin: 2, left: 0 },
  other: { height: 32, buttons: ['minimize', 'maximize', 'close'], buttonWidth: 28, margin: 4, left: 0 },
};

/** How far the blur reaches below the top edge, in heights of the row. */
const BLUR_REACH = 2;
export const ICON_SIZE = 16;
const ICON_GAP = 6;
/** Kept free between the title and the buttons. */
const TITLE_MARGIN = 12;

/** Height that a title bar with a row of `height` takes from the top of the window, down to where its blur ends. */
export const titleBarReach = (height: number): number => height * BLUR_REACH;

export interface PlacedButton {
  readonly button: WindowButton;
  readonly x: number;
}

export function placeButtons(look: TitleBarLook, width: number): PlacedButton[] {
  const { buttons, buttonWidth, margin } = LOOKS[look];
  return buttons.map((button, i) => ({ button, x: width - margin - buttonWidth * (buttons.length - i) }));
}

export interface PlacedTitle {
  readonly iconX: number;
  readonly textX: number;
  readonly text: string;
}

/**
 * Puts the icon and the title in the middle of the window. A title that would run into the buttons moves aside first, and
 * is then shortened. Returns null when there is no room for anything.
 */
export function placeTitle(
  look: TitleBarLook,
  width: number,
  title: string,
  hasIcon: boolean,
  measure: (text: string) => number,
): PlacedTitle | null {
  const { buttons, buttonWidth, margin, left: systemButtons } = LOOKS[look];
  const left = systemButtons + TITLE_MARGIN;
  const right = width - margin - buttons.length * buttonWidth - TITLE_MARGIN;
  const iconWidth = hasIcon ? ICON_SIZE + ICON_GAP : 0;
  const room = right - left - iconWidth;
  if (room < 0) return null;
  let text = title;
  if (measure(text) > room) {
    const letters = [...new Intl.Segmenter().segment(title)].map(({ segment }) => segment);
    while (letters.length > 0 && measure(`${letters.join('')}…`) > room) letters.pop();
    text = letters.length > 0 ? `${letters.join('').trimEnd()}…` : '';
  }
  if (text === '' && !hasIcon) return null;
  const full = iconWidth + measure(text);
  const iconX = Math.round(Math.max(left, Math.min(right - full, (width - full) / 2)));
  return { iconX, textX: iconX + iconWidth, text };
}
