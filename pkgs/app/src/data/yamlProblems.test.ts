import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTranslations, setStudioLanguage, studioStore, NO_PREVIEW_UI } from '../state/studioStore.ts';
import { EXAMPLE_FOLDERS, readBundledExample } from './exampleProjects.ts';
import { ProjectIndex } from '@periberri/builder/projectIndex';
import { buildProjectFromEntries } from './studioProject.ts';
import { findYamlProblems, listParentNames } from './yamlProblems.ts';
import { createYamlSchemas, type YamlContext } from './yamlSchemas.ts';

const LANTERN = { name: 'lantern', children: [{ name: 'flame', prefab: 'spark' }] };
const SPARK = { name: 'spark', children: [{ name: 'glow' }] };
const NUMBER_FIELD = { key: 'speed', kind: 'number' as const, defaultValue: 1, min: 0 };

const context: YamlContext = {
  paths: new Set(['content/main/scenes/town.scene.yaml', 'src/main.ts', 'content/main/assets/images/frame.png']),
  hasAssets: true,
  vocabulary: {
    tables: [{ name: 'Lamp', fields: [NUMBER_FIELD] }],
    behaviors: [{ name: 'Flicker', fields: [], requires: ['Lamp', 'Transform'], unresolvedRequires: [] }],
    resources: [],
    prefabs: [],
  },
  isVocabularyComplete: true,
  ui: NO_PREVIEW_UI,
  prefabs: new Map([LANTERN, SPARK].map((prefab) => [prefab.name, { path: `content/main/prefabs/${prefab.name}.prefab.yaml`, prefab }])),
  uiComponents: [],
  messages: new Map([['ja', new Set(['title'])]]),
  procedures: [],
  locales: ['ja'],
};

/** What is underlined, with the message. */
const check = (path: string, text: string, changes: Partial<YamlContext> = {}) =>
  findYamlProblems(path, text, { ...context, ...changes }).map(({ start, end, message }) => [text.slice(start, end), message]);
const SCENE = 'content/main/scenes/new.scene.yaml';

const languageBefore = studioStore.language;
beforeAll(() => setStudioLanguage(studioStore, 'en'));
afterAll(() => setStudioLanguage(studioStore, languageBefore));

describe('links in YAML files', () => {
  it('points at the prefabs and parents that a scene does not have', () => {
    const text = `id: new
entities:
  - name: post
    prefab: lantern
  - name: moth
    parent: post/flame/glow
  - name: rope
    parent: poost
    prefab: 'lantren'
  - name: loop
    parent: loop
  - name: post
`;
    expect(check(SCENE, text)).toEqual([
      ['post', 'Another entity is named "post" too.'],
      ["'lantren'", 'There is no prefab "lantren".'],
      ['poost', 'There is no entity "poost" to be the parent.'],
      ['loop', 'The entity is its own ancestor.'],
    ]);
    expect(listParentNames(text, context)).toEqual(expect.arrayContaining(['post', 'post/flame', 'post/flame/glow', 'moth']));
  });

  it('knows components and behaviors only once the game has told them', () => {
    const text = `id: new
entities:
  - name: a
    components:
      Lmap: { speed: 1 }
    behaviors:
      Flicker: {}
      Fly: {}
`;
    expect(check(SCENE, text)).toEqual([
      ['Lmap', 'The game has no component "Lmap".'],
      ['Flicker', 'Flicker needs Lamp on the same entity.'],
      ['Fly', 'The game has no behavior "Fly".'],
    ]);
    expect(check(SCENE, text, { isVocabularyComplete: false })).toEqual([]);
  });

  it('points at a procedure that the game has not registered', () => {
    const text = 'id: new\nonEnter:\n  proc: door.open\nentities: []\n';
    expect(check(SCENE, text)).toEqual([['door.open', 'The game has not registered "door.open".']]);
    expect(check(SCENE, text, { procedures: ['door.open'] })).toEqual([]);
    expect(check(SCENE, text, { isVocabularyComplete: false })).toEqual([]);
  });

  it('points at a UI layer that the game does not draw, once it has told its layers', () => {
    const text = 'id: new\nui: [Map, { id: Mapp }]\nentities: []\n';
    const ui = { ...NO_PREVIEW_UI, layers: [{ id: 'Map', fields: [] }] };
    expect(check(SCENE, text, { ui })).toEqual([['Mapp', 'The game has no UI layer "Mapp".']]);
    expect(check(SCENE, text)).toEqual([]);
  });

  it('points at files that are not there, and leaves assets alone while they are not known', () => {
    const manifest = 'entryScene: content/main/scenes/twon.scene.yaml\nentryScript: src/main.ts\ndefaultLocale: en\nlocales: [ja]\nbundle:\n  icon: icon.png\n';
    expect(check('periberri.yaml', manifest)).toEqual([
      ['content/main/scenes/twon.scene.yaml', 'content/main/scenes/twon.scene.yaml does not exist.'],
      ['icon.png', 'icon.png does not exist.'],
      ['en', 'en is not in locales.'],
    ]);
    expect(check('periberri.yaml', manifest, { hasAssets: false }).map(([part]) => part)).toEqual(['content/main/scenes/twon.scene.yaml', 'en']);
    const theme = 'novel:\n  window:\n    frameTexture: content/main/assets/images/farme.png\n';
    expect(check('content/main/ui/theme.yaml', theme)).toHaveLength(1);
  });

  it('finds a prefab that contains itself, and one whose name is taken', () => {
    const prefabs = new Map(context.prefabs).set('spark', {
      path: 'content/main/prefabs/spark.prefab.yaml',
      prefab: { name: 'spark', children: [{ name: 'again', prefab: 'lantern' }] },
    });
    expect(check('content/main/prefabs/spark.prefab.yaml', 'name: spark\n', { prefabs })).toEqual([['spark', 'This prefab contains itself.']]);
    expect(check('content/main/prefabs/other.prefab.yaml', 'name: spark\n')).toEqual([
      ['spark', 'The prefab "spark" is also in content/main/prefabs/spark.prefab.yaml.'],
    ]);
  });

  it.each(EXAMPLE_FOLDERS)('finds nothing wrong in %s', async (folder) => {
    const entries = (await readBundledExample(`examples/${folder}`))!;
    const { files, manifest } = buildProjectFromEntries(`examples/${folder}`, entries, true);
    const index = new ProjectIndex();
    index.update(files);
    const { vocabulary, prefabs, uiComponents, procedures } = index.metadata;
    const example: YamlContext = {
      paths: new Set(entries.map(({ path }) => path)),
      hasAssets: false,
      vocabulary,
      isVocabularyComplete: false,
      ui: NO_PREVIEW_UI,
      prefabs,
      uiComponents,
      messages: new Map(manifest.locales.map((locale) => [locale, new Set(readTranslations(files, locale).keys())])),
      procedures: procedures.map(({ name }) => name),
      locales: manifest.locales,
    };
    const yaml = entries.filter(({ path }) => path.endsWith('.yaml'));
    expect(yaml.flatMap(({ path, content }) => findYamlProblems(path, content, example).map(({ message }) => `${path}: ${message}`))).toEqual([]);
  });
});

describe('types in YAML files', () => {
  it('points at values of the wrong type and at fields that do not exist', () => {
    const text = `ui:
  - 3
  - zOrder: 1
entities:
  - name: 12
    enabeld: true
    transform: { y: up }
    components:
      Lamp: { speed: -1, sped: 2 }
      Empty:
`;
    expect(check(SCENE, text, { isVocabularyComplete: true }).filter(([, message]) => !message!.includes('component'))).toEqual([
      ['ui:', '"id" is required.'],
      ['3', 'Expected a string / a mapping.'],
      ['zOrder: 1', '"id" is required.'],
      ['12', 'Expected a string.'],
      ['enabeld', 'There is no field "enabeld".'],
      ['up', 'Expected a number.'],
      ['-1', 'Expected 0 or more.'],
      ['sped', 'There is no field "sped".'],
      ['Empty', 'Expected a mapping.'],
    ]);
    expect(check('periberri.yaml', 'packaging:\n  nativeMode: inside\nbundle:\n')).toEqual([
      ['inside', 'Expected one of: embedded, external-mmap'],
    ]);
  });

  it('points once at each value of display that has no effect', () => {
    const display = (mobile: string, desktop: string) => `display:\n  mobile: { ${mobile} }\n  desktop:\n    ${desktop}\n`;
    const orientation = 'Expected one of any, portrait, landscape.';
    const ratio = 'Expected a width and a height such as "16:9".';
    const color = 'Expected a color such as "#101820".';
    expect(check('periberri.yaml', display('orientation: sideways', 'aspectRatio: wide'))).toEqual([['sideways', orientation], ['wide', ratio]]);
    expect(check('periberri.yaml', display('orientation: 3', 'aspectRatio: 1.5'))).toEqual([['3', orientation], ['1.5', ratio]]);
    expect(check('periberri.yaml', display('orientation: any', "letterboxColor: '#101820'"))).toEqual([
      ["'#101820'", 'There are no bars to color without an aspectRatio.'],
    ]);
    expect(check('periberri.yaml', display('orientation: any', 'letterboxColor: #101820'))).toEqual([['letterboxColor', color]]);
    expect(check('periberri.yaml', display('orientation: landscape', 'aspectRatio: 3:2'))).toEqual([]);
  });

  it('points at the place where the text stops being YAML', () => {
    const [problem] = check(SCENE, 'id: new\nentities: [\n');
    expect(problem![1]).toContain('This is not valid YAML.');
    expect(check(SCENE, '')).toEqual([]);
  });
});

describe('the schemas of YAML files', () => {
  it('have the fields and names of the project', () => {
    const [manifest, scene, prefab, theme] = createYamlSchemas({
      ...context,
      ui: { ...NO_PREVIEW_UI, theme: [{ path: 'novel.window.height', value: 200 }] },
    }).map(({ schema }) => schema);
    expect(manifest!.properties).toMatchObject({
      name: { type: 'string' },
      targets: { properties: { macos: { type: 'boolean' } } },
      display: {
        properties: {
          mobile: { properties: { orientation: { anyOf: [{ enum: ['any', 'portrait', 'landscape'] }, {}] } } },
          desktop: { properties: { aspectRatio: { anyOf: [{ enum: ['16:9', '16:10', '4:3', '21:9', '9:16'] }, {}] } } },
        },
      },
      entryScene: { anyOf: [{ enum: ['content/main/scenes/town.scene.yaml'] }, { type: 'string' }] },
    });
    expect(scene).toMatchObject({
      properties: {
        entities: {
          items: {
            properties: {
              prefab: { anyOf: [{ enum: ['lantern', 'spark'] }, {}] },
              components: { properties: { Lamp: { properties: { speed: { type: 'number', minimum: 0 } }, additionalProperties: false } } },
            },
          },
        },
      },
    });
    expect(prefab!.properties).toHaveProperty('children');
    expect(theme!.properties).toMatchObject({ novel: { properties: { window: { properties: { height: { type: 'number' } } } } } });
  });
});
