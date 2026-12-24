/**
 * Lets Studio's preview and tests look into the packages a game uses. A package registers what it offers when the game first
 * uses it, so the preview does not have to bring the package into games that do without it.
 */

let on = false;
const inspectors = new Map<string, unknown>();

/** Turns inspection on. Studio's preview and `@periberri/testing` call it before the game starts. Other runners leave it off. */
export function enableInspection(): void {
  on = true;
}

export function isInspectionOn(): boolean {
  return on;
}

export function registerInspector(name: string, inspector: unknown): void {
  inspectors.set(name, inspector);
}

/** What the package `name` registered, or `undefined` while the game has not used it. */
export function getInspector(name: string): unknown {
  return inspectors.get(name);
}
