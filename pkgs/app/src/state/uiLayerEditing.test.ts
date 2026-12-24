import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { findUiPart, type UiPart } from '@periberri/builder';
import { buildProjectFromEntries } from '../data/studioProject.ts';
import { getProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { addProjectTextFile } from './projectFiles.ts';
import { redoSceneEdit, undoSceneEdit } from './sceneEditing.ts';
import { createStudioStore, loadProjectIntoStore, setStudioLanguage, studioStore, updateTextFile, type StudioState } from './studioStore.ts';
import {
  addUiPart,
  canDropUiPart,
  createUiLayer,
  deleteUiPart,
  dropUiPart,
  duplicateUiPart,
  listComponentsToEmbed,
  listUiLayers,
  locateElement,
  parseUiPartTreeId,
  refuseUiLayerName,
  removeUiLayer,
  setUiPart,
  shiftUiPart,
  uiPartTreeId,
  uiSourceOf,
} from './uiLayerEditing.ts';

const FILE = 'content/main/ui/hero-hud.ui.tsx';
const LAYER = 'HeroHud';
const at = (...places: number[]) => places;

const languageBefore = studioStore.language;
beforeAll(() => setStudioLanguage(studioStore, 'en'));
afterAll(() => setStudioLanguage(studioStore, languageBefore));

let store: StudioState;
beforeEach(() => {
  store = createStudioStore();
  loadProjectIntoStore(
    store,
    buildProjectFromEntries('/game', [
      { path: 'periberri.yaml', content: 'name: game\nentryScene: content/main/scenes/a.scene.yaml\n' },
      { path: 'content/main/scenes/a.scene.yaml', content: 'id: a\nentities: []\n' },
    ], false),
  );
});

const layers = () => store.project.scene!.definition.ui;
const layer = () => getProjectMetadata(store).uiLayers.get(LAYER)!.layer;
const textOf = () => store.project.files[FILE]!.content;
/** The ids in the order of the file, with those in a container in brackets. */
const outline = () => {
  const describe = ({ id, component, children }: UiPart): string => `${id?.replace('hero-hud', '') ?? component}${children ? `(${children.map(describe).join(' ')})` : ''}`;
  return describe(layer().root);
};

it('makes a layer in the scene and in a file, and takes back both at once', () => {
  createUiLayer(store, LAYER);
  expect(layers()).toEqual([LAYER]);
  expect(textOf()).toContain('export function HeroHud()');
  expect(store.dirtyFiles).toContain(FILE);
  expect(store.selectedTreeIds).toEqual(['part:HeroHud:']);
  expect(refuseUiLayerName(store, LAYER)).toContain('already');
  expect(refuseUiLayerName(store, 'Col')).toContain('already');
  expect(refuseUiLayerName(store, 'hud')).toContain('capital');

  undoSceneEdit(store);
  expect(layers()).toBeUndefined();
  expect(FILE in store.project.files).toBe(false);
  expect(store.dirtyFiles).toEqual([]);

  redoSceneEdit(store);
  expect(layers()).toEqual([LAYER]);
  expect(FILE in store.project.files).toBe(true);
});

it('adds, copies, moves and deletes parts', () => {
  createUiLayer(store, LAYER);
  addUiPart(store, LAYER, at(), { type: 'Text' });
  // The text holds nothing, so the next one goes after it.
  addUiPart(store, LAYER, at(0), { type: 'Row' });
  addUiPart(store, LAYER, at(1), { type: 'Button' });
  expect(outline()).toBe('(-text -row(-button))');
  expect(store.selectedTreeIds).toEqual([uiPartTreeId(LAYER, at(1, 0))]);

  duplicateUiPart(store, LAYER, at(1));
  expect(outline()).toBe('(-text -row(-button) -row-2(-button-2))');
  dropUiPart(store, LAYER, at(0), at(2), 'inside');
  expect(outline()).toBe('(-row(-button) -row-2(-button-2 -text))');
  expect(store.selectedTreeIds).toEqual([uiPartTreeId(LAYER, at(1, 1))]);
  shiftUiPart(store, LAYER, at(1), -1);
  expect(outline()).toBe('(-row-2(-button-2 -text) -row(-button))');
  shiftUiPart(store, LAYER, at(0), -1);
  expect(canDropUiPart(store, LAYER, at(0), at(0, 1), 'inside')).toBe(false);
  expect(canDropUiPart(store, LAYER, at(0), at(1, 0), 'inside')).toBe(false);
  expect(canDropUiPart(store, LAYER, at(0), at(), 'before')).toBe(false);

  deleteUiPart(store, LAYER, at(0));
  expect(outline()).toBe('(-row(-button))');
  for (let i = 0; i < 4; i += 1) undoSceneEdit(store);
  expect(outline()).toBe('(-text -row(-button))');
});

it('lets go of the drawn element of a part that it takes back', () => {
  createUiLayer(store, LAYER);
  addUiPart(store, LAYER, at(), { type: 'Meter' });
  store.pickedElement = { id: 'hero-hud-meter', type: 'box', text: '', interactive: false, style: {}, ancestors: [], location: null, part: null };
  undoSceneEdit(store);
  expect(store.selectedTreeIds).toEqual([uiPartTreeId(LAYER, at())]);
  expect(store.pickedElement).toBeNull();
  expect(store.elementToFind).toBeNull();
});

it('keeps comments, and what was typed into the file between two edits', () => {
  createUiLayer(store, LAYER);
  setUiPart(store, LAYER, at(), [[['style', 'gap'], 4]]);
  updateTextFile(store, FILE, `// Mine\n${textOf()}`);
  setUiPart(store, LAYER, at(), [[['style', 'gap'], 12]]);
  expect(textOf()).toMatch(/^\/\/ Mine[^]*gap: 12/);
  undoSceneEdit(store);
  expect(textOf()).toMatch(/^\/\/ Mine[^]*gap: 4/);
});

it('puts parts into a component in JSX that shows them, and gives it what it needs', () => {
  addProjectTextFile(
    store,
    'src/hud.tsx',
    `export function Panel({ title, children }: { id?: string; title: string; size?: number; children?: GuiChild }) { return <Col>{title}{children}</Col>; }
export const Clock = () => <Text>12</Text>;
`,
  );
  expect(listUiLayers(store, getProjectMetadata(store))).toEqual(['Clock', 'Panel']);
  createUiLayer(store, LAYER);
  addUiPart(store, LAYER, at(), { component: 'Panel' });
  addUiPart(store, LAYER, at(0), { type: 'Text' });
  addUiPart(store, LAYER, at(0, 0), { component: 'Clock' });
  addUiPart(store, LAYER, at(0, 1), { type: 'Button' });
  expect(outline()).toBe('(-panel(-text Clock -button))');
  expect(layer().root.children![0]).toMatchObject({ component: 'Panel', props: { title: '' } });
  expect(textOf()).toContain(`import { Panel, Clock } from '../../../src/hud.tsx';`);
  expect(listComponentsToEmbed(getProjectMetadata(store), LAYER)).toEqual(['Clock', 'Panel']);
});

it('makes no change that would break the file, and none in a broken file', () => {
  createUiLayer(store, LAYER);
  addUiPart(store, LAYER, at(), { type: 'Text' });
  const text = textOf();
  setUiPart(store, LAYER, at(0), [[['id'], 'hero-hud']]);
  deleteUiPart(store, LAYER, at());
  expect(textOf()).toBe(text);
  updateTextFile(store, FILE, `${text}  oops: [`);
  setUiPart(store, LAYER, at(0), [[['id'], 'title']]);
  expect(textOf()).toBe(`${text}  oops: [`);
});

it('takes a layer out of the scene and leaves its file', () => {
  createUiLayer(store, LAYER);
  removeUiLayer(store, LAYER);
  expect(layers()).toBeUndefined();
  expect(FILE in store.project.files).toBe(true);
});

it('names parts in the tree by their place', () => {
  expect(uiPartTreeId('Hud', at(0, 2))).toBe('part:Hud:0.2');
  expect(parseUiPartTreeId('part:Hud:0.2')).toEqual({ layer: 'Hud', path: at(0, 2) });
  expect(parseUiPartTreeId('part:Hud:')).toEqual({ layer: 'Hud', path: at() });
  expect(parseUiPartTreeId('ui:A')).toBeNull();
});

it('reads a resource in a layer, with the import that the file needs', () => {
  addProjectTextFile(store, 'content/main/ui/hero.ts', `export const HeroResource = defineResource('Hero', { hp: t.f32(3) });\n`);
  createUiLayer(store, LAYER);
  const [hero] = getProjectMetadata(store).vocabulary.resources;
  addUiPart(store, LAYER, at(), { type: 'Text' });
  setUiPart(store, LAYER, at(0), [[['text'], { source: uiSourceOf(FILE, hero!, 'hp') }]]);
  expect(textOf()).toContain(`import { HeroResource } from './hero.ts';`);
  expect(textOf()).toContain('{hero.hp}</Text>');
  expect(uiSourceOf(FILE, { place: { path: 'src/a.ts', line: 1, column: 1 } }, 'hp')).toBeNull();
});

it('finds the part that an element of the running game was made by, and the code of the others', () => {
  createUiLayer(store, LAYER);
  addUiPart(store, LAYER, at(), { type: 'Button' });
  const [line, column] = findUiPart(layer(), at(0))!.at.split(':').map(Number) as [number, number];
  const locate = (id: string | null, ...locations: { file: string; line: number; column: number }[]) =>
    locateElement(getProjectMetadata(store), { id, type: 'box', text: '', interactive: false, style: {}, ancestors: [], locations });
  const inFile = { file: FILE, line, column };
  const inCode = { file: 'src/hud.tsx', line: 3, column: 5 };
  expect(locate('hero-hud-button', inFile).part).toEqual({ layer: LAYER, path: at(0) });
  // The rest of a component stands for the part, unless the component names it.
  expect(locate(null, inCode, inFile).part).toEqual({ layer: LAYER, path: at(0) });
  expect(locate('own', inCode, inFile)).toMatchObject({ part: null, location: inCode });
});
