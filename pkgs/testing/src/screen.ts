import { getInspector } from '@periberri/core';
import type { GuiInspector, ShownElement } from '@periberri/gui';
import type { HeadlessWindowSurface } from '@periberri/hal';

/** A place in the window, in the same space as `mouseX` and `mouseY` of the input. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** An element of the GUI as it was in the last frame. `x` and `y` are the middle of the part that can be seen. */
export interface ScreenElement extends Point, Pick<ShownElement, 'id' | 'type' | 'text' | 'disabled'> {
  readonly width: number;
  readonly height: number;
}

/**
 * Finds elements among those the player can see. What is transparent, scrolled away or outside of the window is not
 * among them. A `text` that is a string has to be the whole text of an element.
 */
export interface Screen {
  /** Throws when there is none, or more than one. */
  getByText(text: string | RegExp): ScreenElement;
  /** Gives `null` when there is none, and throws when there is more than one. */
  queryByText(text: string | RegExp): ScreenElement | null;
  /** Throws when there is none. */
  getAllByText(text: string | RegExp): ScreenElement[];
  /** Throws when there is none, or more than one. */
  getById(id: string): ScreenElement;
  /** Gives `null` when there is none, and throws when there is more than one. */
  queryById(id: string): ScreenElement | null;
  /** Lists every text on the screen. */
  listTexts(): string[];
}

const shownElements = new WeakMap<Point, ShownElement>();

/** Throws when `target` is an element that something in front of it keeps from being clicked. */
export function requireUncovered(target: Point): void {
  const element = shownElements.get(target);
  const cover = element?.findCover();
  if (element && cover) throw new Error(`"${element.id ?? element.text}" cannot be clicked, because "${cover}" lies in front of it`);
}

/** Creates the screen of a game from the GUIs it rendered since `getFrameStart`, a time of `performance.now`. */
export function createScreen(window: HeadlessWindowSurface, getFrameStart: () => number): Screen {
  const listShown = (): readonly ShownElement[] =>
    (getInspector('gui') as GuiInspector | undefined)?.listShownSince(getFrameStart()) ?? [];
  const listTexts = (): string[] => listShown().flatMap(({ text }) => (text === '' ? [] : [text]));

  const locate = (element: ShownElement): ScreenElement => {
    const { id, type, text, disabled, bounds } = element;
    const width = bounds.width * window.width;
    const height = bounds.height * window.height;
    const located = {
      id,
      type,
      text,
      disabled,
      x: bounds.left * window.width + width / 2,
      y: bounds.top * window.height + height / 2,
      width,
      height,
    };
    shownElements.set(located, element);
    return located;
  };
  const fail = (what: string, problem: string): never => {
    const texts = listTexts().map((text) => JSON.stringify(text));
    throw new Error(`${problem} ${what} on the screen. Its texts: ${texts.join(', ') || 'none'}`);
  };
  const findByText = (text: string | RegExp): ScreenElement[] =>
    listShown()
      .filter((element) => (typeof text === 'string' ? element.text === text : element.text.search(text) !== -1))
      .map(locate);
  const findById = (id: string): ScreenElement[] => listShown().filter((element) => element.id === id).map(locate);
  const takeOnly = (found: readonly ScreenElement[], what: string): ScreenElement | null => {
    if (found.length > 1) return fail(what, `${found.length} elements with`);
    return found[0] ?? null;
  };
  const nameText = (text: string | RegExp): string => `the text ${typeof text === 'string' ? JSON.stringify(text) : text}`;

  const queryByText = (text: string | RegExp) => takeOnly(findByText(text), nameText(text));
  const queryById = (id: string) => takeOnly(findById(id), `the id "${id}"`);
  return {
    queryByText,
    queryById,
    listTexts,
    getByText: (text) => queryByText(text) ?? fail(nameText(text), 'No element with'),
    getById: (id) => queryById(id) ?? fail(`the id "${id}"`, 'No element with'),
    getAllByText(text) {
      const found = findByText(text);
      return found.length > 0 ? found : fail(nameText(text), 'No element with');
    },
  };
}
