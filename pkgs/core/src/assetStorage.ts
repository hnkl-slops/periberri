/**
 * The storage of the running game, for packages that read assets on their own, such as the pictures a theme names.
 * `defineGame` puts it in place before the game starts.
 */

import type { AssetStorage } from '@periberri/hal';

let storage: AssetStorage | null = null;

export function setAssetStorage(next: AssetStorage): void {
  storage = next;
}

/** The storage of the running game, or `null` before a game was given a HAL. */
export function getAssetStorage(): AssetStorage | null {
  return storage;
}
