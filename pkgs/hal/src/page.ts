/** The web page a game runs on, whose address other players can follow. A native game has none. */
export interface GamePage {
  readonly url: string;
  /** The server the page came from. */
  readonly origin: string;
  /** What the address says after `name=` in its query. */
  getQuery(name: string): string | null;
  /** The part of the address after `#`. Changing it loads nothing. */
  fragment: string;
  /** Puts the address on the clipboard. Browsers allow it only in answer to a click or a key. */
  copyUrl(): Promise<void>;
}
