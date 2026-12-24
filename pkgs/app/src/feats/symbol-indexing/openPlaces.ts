import type { NamedPlace } from '@periberri/builder/projectIndex';
import { openEditorLayer, openFileInScriptEditor, type StudioState } from '../../state/studioStore.ts';

/** Shows `places` of `name` in the Scripts tab. It goes to the place itself when there is one, and to a list otherwise. */
export function openPlaces(state: StudioState, name: string, places: readonly NamedPlace[]): void {
  const [first] = places;
  if (places.length === 1) {
    openFileInScriptEditor(state, first!.path, first);
    return;
  }
  const { files } = state.project;
  const lines = places.map(({ path, line, column }) => ({
    kind: 'line' as const,
    path,
    line,
    column,
    text: files[path]!.content.split('\n')[line - 1]!.trim(),
  }));
  state.activeMode = 'script';
  openEditorLayer(state, { kind: 'name', name, targets: { assets: [], places: lines } }, null);
}
