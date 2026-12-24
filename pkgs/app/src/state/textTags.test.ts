import { beforeEach, expect, it } from 'vitest';
import { buildProjectFromEntries } from '../data/studioProject.ts';
import { createStudioStore, loadProjectIntoStore, updateTextFile, type StudioState } from './studioStore.ts';
import { refreshTextTags } from './textTags.ts';

const SCRIPT = 'content/main/scenarios/a.pbtalk';
const CODE = 'src/textTags.ts';

let store: StudioState;
beforeEach(() => {
  store = createStudioStore();
  loadProjectIntoStore(
    store,
    buildProjectFromEntries('/game', [
      { path: 'periberri.yaml', content: 'name: game\ndefaultLocale: ja\nlocales: [ja]\n' },
      { path: SCRIPT, content: '@scene a\n\n[~wave speed=2]はい[/~wave] #id:a_1\n' },
      { path: CODE, content: "defineTextTag({ name: 'wave', args: { speed: 1 }, move: () => ({}) });\n" },
    ], false),
  );
  refreshTextTags(store);
});

const codes = () => store.lspDiagnostics[SCRIPT]!.map(({ code }) => code);

it('checks the scripts again when the code declares other tags', () => {
  expect(codes()).toEqual([]);
  updateTextFile(store, CODE, "defineTextTag({ name: 'wave', args: {}, move: () => ({}) });\n");
  refreshTextTags(store);
  expect(codes()).toEqual(['unknown-text-tag-arg']);
  updateTextFile(store, CODE, '');
  refreshTextTags(store);
  expect(codes()).toEqual(['unknown-text-tag']);
});

it('checks them in the build of the project too', () => {
  expect(store.buildOutput!.diagnostics.map(({ code }) => code)).not.toContain('unknown-text-tag');
});
