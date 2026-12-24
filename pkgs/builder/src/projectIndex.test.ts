import { describe, expect, it } from 'vitest';
import { ProjectIndex } from './projectIndex.ts';
import { formatMetadata } from './projectMetadata.ts';

const filesOf = (contents: Record<string, string>) =>
  Object.fromEntries(Object.entries(contents).map(([path, content]) => [path, { path, content }]));

const FILES = {
  'src/procs.ts': "export const open = defineProcedure({\n  name: 'door.open',\n  run() {},\n});\n",
  'src/health.ts': "export const Health = defineTable('Health', { hp: 1 });\n",
  'content/main/scenes/hall.scene.yaml': '# The hall\nid: hall\nentities: []\n',
  'content/main/prefabs/lamp.prefab.yaml': 'name: lamp\n',
};

describe('the index of a project', () => {
  it('finds procedures, scenes and prefabs with their places', () => {
    const index = new ProjectIndex();
    index.update(filesOf(FILES));
    const { procedures, scenes, prefabs } = index.metadata;
    expect(procedures).toEqual([{ name: 'door.open', path: 'src/procs.ts', line: 2, column: 9 }]);
    expect(scenes).toEqual([{ name: 'hall', path: 'content/main/scenes/hall.scene.yaml', line: 2, column: 5 }]);
    expect(prefabs.get('lamp')?.path).toBe('content/main/prefabs/lamp.prefab.yaml');
  });

  it('finds the text tags with their arguments, defaults and places', () => {
    const index = new ProjectIndex();
    const content = "const shake = defineTextTag({\n  name: 'shake',\n  args: { strength: 1.5, soft: false, side: 'left' },\n  move: () => ({}),\n});\ndefineTextTag({ name: 'plain', move });\n";
    index.update(filesOf({ 'src/tags.ts': content }));
    const { textTags } = index.metadata;
    expect(textTags.map(({ name, path, line, column }) => [name, path, line, column])).toEqual([
      ['shake', 'src/tags.ts', 2, 9],
      ['plain', 'src/tags.ts', 6, 23],
    ]);
    expect(textTags[0]!.args.map(({ key, defaultValue }) => [key, defaultValue])).toEqual([['strength', 1.5], ['soft', false], ['side', 'left']]);
    expect(JSON.parse(formatMetadata(index.metadata)).textTags).toEqual(textTags);
  });

  it('finds the components that a UI file can name, with what they take', () => {
    const index = new ProjectIndex();
    const content = `
interface PanelProps { id?: string; readonly title: string; tone?: 'calm' | 'loud'; children?: GuiChild; onOpen?: () => void }
export function Panel({ title, tone = 'loud', children }: PanelProps) { return <Box>{title}{children}</Box>; }
export const Clock = () => <Text>12</Text>;
export const Minimap = defineUiLayer({ size: t.range(80, 400, 176) }, ({ size }) => <Box style={{ width: size }} />);
export function QuestHud({ quest }: { quest: Quest }) { return <Text>{quest.name}</Text>; }
export function Untyped(props) { return <Text>{props.a}</Text>; }
export function Total(a: number) { return a; }
function Hidden() { return <Text />; }
`;
    index.update({ a: { path: 'src/hud.tsx', content } });
    expect(index.metadata.uiComponents.map(({ name, fields, required, takesChildren }) => [name, fields.map(({ key, kind, defaultValue }) => [key, kind, defaultValue]), required, takesChildren])).toEqual([
      ['Panel', [['title', 'string', ''], ['tone', 'string', 'loud']], ['title'], true],
      ['Clock', [], [], false],
      ['Minimap', [['size', 'number', 176]], [], false],
    ]);
    expect(index.metadata.uiComponents[0]!.fields[1]!.choices!.map(({ value }) => value)).toEqual(['calm', 'loud']);
  });

  it('finds the components that a script exports', () => {
    const index = new ProjectIndex();
    index.update(filesOf({ 'src/Hud.tsx': 'export function Hud() {}\nexport const Map = () => null;\nexport const size = 3;\nfunction Part() {}\n' }));
    expect(index.metadata.components.map(({ name, line, column }) => [name, line, column])).toEqual([['Hud', 1, 17], ['Map', 2, 14]]);
  });

  it('finds the UI layers that are kept in an object, and not plain data', () => {
    const index = new ProjectIndex();
    const content = 'const layers = {\n  Map: () => null,\n  Log: defineUiLayer({}, Log),\n  Hud,\n  Size: 3,\n  Menu() {},\n};\n';
    index.update(filesOf({ 'src/layers.tsx': content }));
    expect(index.metadata.components.map(({ name, line }) => [name, line])).toEqual([['Map', 2], ['Log', 3], ['Menu', 6]]);
  });

  it('finds where the code opens a scene, and not other strings that are alike', () => {
    const index = new ProjectIndex();
    index.update(filesOf({ 'src/doors.ts': "const title = 'hall';\napp.openScene('hall');\n" }));
    expect(index.metadata.openedScenes).toEqual([{ name: 'hall', path: 'src/doors.ts', line: 2, column: 15 }]);
  });

  it('finds the values that the type of a string field allows, across files, and where they are written', () => {
    const index = new ProjectIndex();
    index.update(
      filesOf({
        'src/stage/parts.ts': `import type { Ground as Area, Kind } from '../types.ts';
export const Box = defineTable('Box', {
  kind: t.str<Kind | ''>(''),
  ground: t.str<Area['kind']>('park'),
  label: t.str('box'),
  other: t.str<Unknown>('x'),
  size: t.f32(1),
});
`,
        'src/types.ts': `export type Kind =
  | 'ammo'
  | More;
type More = 'health' | 'ammo';
export interface Ground { kind: 'park' | 'road'; width: number }
`,
      }),
    );
    const [box] = index.metadata.vocabulary.tables;
    const choices = Object.fromEntries(box!.fields.map(({ key, choices }) => [key, choices?.map(({ value, place }) => [value, place.path, place.line])]));
    expect(choices).toEqual({
      kind: [['ammo', 'src/types.ts', 2], ['health', 'src/types.ts', 4], ['', 'src/stage/parts.ts', 3]],
      ground: [['park', 'src/types.ts', 5], ['road', 'src/types.ts', 5]],
      label: undefined,
      other: undefined,
      size: undefined,
    });
    expect(box!.fields[2]?.place).toEqual({ path: 'src/stage/parts.ts', line: 5, column: 10 });
  });

  it('finds where tables and behaviors are defined, not the table that holds the state of a behavior', () => {
    const index = new ProjectIndex();
    index.update(
      filesOf({
        'src/tables.ts': "export const Box = defineTable('Box', {});\nexport const Lift = defineTable('Lift', {});\n",
        'src/behaviors.ts': "import { Lift } from './tables.ts';\n\nconst Moving = defineBehavior({\n  state: Lift,\n});\n",
      }),
    );
    const { tables, behaviors } = index.metadata.vocabulary;
    expect(tables.map(({ name, place }) => [name, place])).toEqual([['Box', { path: 'src/tables.ts', line: 1, column: 20 }]]);
    expect(behaviors.map(({ name, place }) => [name, place])).toEqual([['Lift', { path: 'src/behaviors.ts', line: 3, column: 16 }]]);
  });

  it('gives no values for a type that names itself', () => {
    const index = new ProjectIndex();
    index.update(filesOf({ 'src/a.ts': "type A = 'x' | B;\ntype B = A;\ndefineTable('T', { a: t.str<A>('x') });\n" }));
    expect(index.metadata.vocabulary.tables[0]?.fields[0]).not.toHaveProperty('choices');
  });

  it('leaves out what tests define, since the game does not have it', () => {
    const index = new ProjectIndex();
    index.update(filesOf({ 'src/procs.test.ts': FILES['src/procs.ts'] }));
    expect(index.metadata.procedures).toEqual([]);
  });

  it('finds the scene that a dialogue script declares, and not the lines that only mention it', () => {
    const index = new ProjectIndex();
    index.update(filesOf({ 'content/main/scenarios/rain.pbtalk': '# rain\n@scene rain, title="Rain"\n@goto rain\n' }));
    expect(index.metadata.dialogueScenes).toEqual([{ name: 'rain', path: 'content/main/scenarios/rain.pbtalk', line: 2, column: 8 }]);
  });

  it('stays the same until a definition changes', () => {
    const index = new ProjectIndex();
    index.update(filesOf(FILES));
    const before = index.metadata;
    index.update(filesOf({ ...FILES, 'src/procs.ts': FILES['src/procs.ts'].replace('run() {}', 'run() { ring(); }') }));
    expect(index.metadata).toBe(before);

    index.update(filesOf({ ...FILES, 'src/health.ts': "defineTable('Life', { hp: 1 });" }));
    expect(index.metadata.vocabulary.tables.map(({ name }) => name)).toEqual(['Life']);
    index.update(filesOf({ 'src/procs.ts': FILES['src/procs.ts'] }));
    expect(index.metadata).toMatchObject({ vocabulary: { tables: [], prefabs: [] }, scenes: [] });
  });

  it('keeps what a file defined while someone is typing in it', () => {
    const index = new ProjectIndex();
    index.update(filesOf(FILES));
    const before = index.metadata;
    index.update(filesOf({ ...FILES, 'src/health.ts': 'export const Health = defineTable(', 'content/main/prefabs/lamp.prefab.yaml': 'name: [' }));
    expect(index.metadata).toBe(before);
  });
});
