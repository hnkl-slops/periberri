/** The components in JSX that the scenes of a project list. The start code of the game finds and gives them. */

import type { UiLayer } from './sceneUi.tsx';

let current: Readonly<Record<string, UiLayer>> = {};
let version = 0;

export function setUiComponents(components: Readonly<Record<string, UiLayer>>): void {
  current = components;
  version += 1;
}

/** Puts an edited component in place of the one that runs. The states in it start anew, and the rest of the game goes on. */
export function replaceUiComponent(name: string, component: UiLayer): void {
  setUiComponents({ ...current, [name]: component });
}

export function getUiComponents(): Readonly<Record<string, UiLayer>> {
  return current;
}

/** Counts the times the components have changed, for what is rendered with them. */
export function uiComponentsVersion(): number {
  return version;
}
