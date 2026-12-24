/** The UI layers that scenes list by name, and the components in JSX that the names stand for. */

import type { SceneDefinition } from '@periberri/core';
import type { UiComponent } from './projectIndex.ts';

export function listSceneUiLayers(scenes: readonly Pick<SceneDefinition, 'ui'>[]): Set<string> {
  return new Set(scenes.flatMap(({ ui = [] }) => ui.map((layer) => (typeof layer === 'string' ? layer : layer.id))));
}

/** The components with one of the `names`. A name that two files export is left out, since it says too little. */
export function selectUiComponents(names: ReadonlySet<string>, components: readonly UiComponent[]): UiComponent[] {
  return components.filter(({ name }) => names.has(name) && components.filter((other) => other.name === name).length === 1);
}
