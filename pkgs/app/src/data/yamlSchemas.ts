/**
 * JSON schemas of the YAML files of a project, for completion and type checks in the editor. They are made from the
 * types and defaults that the files are read with, and from the names that the open project has.
 */

import { decodeProjectManifest, MANIFEST_FILE, NATIVE_PACKAGING_MODES, PREFAB_FILE_SUFFIX, SCENE_FILE_SUFFIX, SCREEN_ORIENTATIONS, THEME_FILE, TITLE_BAR_MODES } from '@periberri/builder';
import {
  TRANSFORM_KEYS,
  type PrefabDef,
  type SceneDefinition,
  type SceneEntityDef,
} from '@periberri/core';
import type { JSONSchema } from 'monaco-yaml';
import { translateStatic, type LocalizeKeys } from '../locales/index.ts';
import type { PreviewUi } from '../state/studioStore.ts';
import { COMMON_ASPECT_RATIOS } from './aspectRatios.ts';
import { isRecord } from './isRecord.ts';
import { LANGUAGE_TAGS } from './languageTags.ts';
import { PROJECT_TEMPLATE_IDS } from './projectTemplates.ts';
import type { ProjectMetadata } from '@periberri/builder/projectIndex';
import type { SceneVocabulary, VocabularyField, VocabularyTable } from '@periberri/builder/sceneVocabulary';

/** What the YAML files of a project can refer to. */
export interface YamlContext {
  /** Every file of the project. Files that are not text are missing while `hasAssets` is false. */
  readonly paths: ReadonlySet<string>;
  readonly hasAssets: boolean;
  readonly vocabulary: SceneVocabulary;
  /** Whether the running game told `vocabulary`, so that it has every name, those of the engine included. */
  readonly isVocabularyComplete: boolean;
  readonly ui: PreviewUi;
  readonly prefabs: ProjectMetadata['prefabs'];
  readonly uiComponents: ProjectMetadata['uiComponents'];
  /** The IDs of the texts in each language. */
  readonly messages: ReadonlyMap<string, ReadonlySet<string>>;
  /** The procedures a scene can call. All of them are known when `isVocabularyComplete`. */
  readonly procedures: readonly string[];
  readonly locales: readonly string[];
}

const STRING: JSONSchema = { type: 'string' };
const NUMBER: JSONSchema = { type: 'number' };
const BOOLEAN: JSONSchema = { type: 'boolean' };
const STRINGS: JSONSchema = { type: 'array', items: STRING };
const ANY_RECORD: JSONSchema = { type: 'object' };

const describe = (schema: JSONSchema, key: LocalizeKeys): JSONSchema => ({ ...schema, description: translateStatic(key) });

/** A string that is offered as one of `values`. Others are no type error, since `findYamlProblems` looks for what they name. */
const suggest = (values: Iterable<string>): JSONSchema => {
  const options = [...new Set(values)].sort();
  return options.length === 0 ? STRING : { anyOf: [{ type: 'string', enum: options }, STRING] };
};

/** For completion. `checkDisplaySettings` finds what is wrong with the values. */
function createDisplaySchema(): JSONSchema {
  const offer = (values: readonly string[]): JSONSchema => ({ anyOf: [{ enum: [...values] }, {}] });
  const mobile = { orientation: describe(offer(SCREEN_ORIENTATIONS), 'yamlField.orientation') };
  const desktop = {
    aspectRatio: describe(offer(COMMON_ASPECT_RATIOS), 'yamlField.aspectRatio'),
    letterboxColor: describe({}, 'yamlField.letterboxColor'),
    titleBar: describe(offer(TITLE_BAR_MODES), 'yamlField.titleBar'),
  };
  return {
    type: 'object',
    properties: { mobile: { type: 'object', properties: mobile }, desktop: { type: 'object', properties: desktop } },
  };
}

const pathsEndingWith = ({ paths }: YamlContext, ending: RegExp): string[] => [...paths].filter((path) => ending.test(path));

/** The schema that accepts values of the types in `value`. */
function schemaLike(value: unknown): JSONSchema {
  if (Array.isArray(value)) return { type: 'array', items: value.length > 0 ? schemaLike(value[0]) : {} };
  if (isRecord(value)) {
    return { type: 'object', properties: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, schemaLike(item)])) };
  }
  return typeof value === 'number' ? NUMBER : typeof value === 'boolean' ? BOOLEAN : STRING;
}

function createManifestSchema(context: YamlContext): JSONSchema {
  const { properties } = schemaLike(decodeProjectManifest({ bundle: {} }));
  const { build, bundle, packaging } = properties as Record<string, JSONSchema>;
  return {
    type: 'object',
    properties: {
      ...properties,
      template: { enum: [...PROJECT_TEMPLATE_IDS] },
      entryScene: describe(suggest(pathsEndingWith(context, /\.scene\.yaml$/)), 'yamlField.entryScene'),
      entryScript: describe(suggest(pathsEndingWith(context, /^src\/.*(?<!\.test|\.d)\.tsx?$/)), 'yamlField.entryScript'),
      defaultLocale: suggest(context.locales),
      locales: { type: 'array', items: suggest(LANGUAGE_TAGS) },
      speakerAliases: describe({ type: 'object', additionalProperties: STRING }, 'yamlField.speakerAliases'),
      bundle: { ...bundle, properties: { ...bundle!.properties, icon: suggest(pathsEndingWith(context, /\.(?:png|icns)$/i)) } },
      build: { ...build, properties: { ...build!.properties, perryDir: describe(STRING, 'yamlField.perryDir') } },
      packaging: { ...packaging, properties: { ...packaging!.properties, nativeMode: { enum: [...NATIVE_PACKAGING_MODES] } } },
      display: createDisplaySchema(),
      pipeline: describe(
        {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              run: suggest(pathsEndingWith(context, /^tools\/.*\.ts$/)),
              inputs: STRINGS,
              outputs: STRINGS,
              dependsOn: STRINGS,
            },
            required: ['run', 'outputs'],
            additionalProperties: false,
          },
        },
        'yamlField.pipeline',
      ),
    },
  };
}

function schemaOfField({ kind, defaultValue, min, max, choices }: VocabularyField): JSONSchema {
  const type = kind === 'entity' ? 'number' : kind;
  return {
    type,
    default: defaultValue,
    ...(min !== undefined ? { minimum: min } : {}),
    ...(max !== undefined ? { maximum: max } : {}),
    ...(choices ? { enum: choices.map(({ value }) => value) } : {}),
  };
}

const schemaOfTables = (tables: readonly VocabularyTable[], isComplete: boolean): JSONSchema => ({
  type: 'object',
  properties: Object.fromEntries(
    tables.map(({ name, fields }) => [
      name,
      {
        type: 'object',
        properties: Object.fromEntries(fields.map((field) => [field.key, schemaOfField(field)])),
        additionalProperties: !isComplete,
      },
    ]),
  ),
  additionalProperties: ANY_RECORD,
});

function createEntityParts({ vocabulary, isVocabularyComplete, prefabs }: YamlContext) {
  return {
    transform: describe(
      { type: 'object', properties: Object.fromEntries(TRANSFORM_KEYS.map((key) => [key, NUMBER])), additionalProperties: false },
      'yamlField.transform',
    ),
    components: schemaOfTables(vocabulary.tables, isVocabularyComplete),
    behaviors: schemaOfTables(vocabulary.behaviors, isVocabularyComplete),
    entity: (parts: { transform: JSONSchema; components: JSONSchema; behaviors: JSONSchema }): JSONSchema => ({
      type: 'object',
      properties: {
        id: describe(STRING, 'yamlField.entityId'),
        name: STRING,
        parent: describe(STRING, 'yamlField.parent'),
        enabled: describe(BOOLEAN, 'yamlField.enabled'),
        prefab: suggest([...prefabs.keys(), ...vocabulary.prefabs.map(({ name }) => name)]),
        socket: { type: ['string', 'number'] },
        ...parts,
      } satisfies Record<keyof SceneEntityDef, JSONSchema>,
      additionalProperties: false,
    }),
  };
}

function createSceneSchema(context: YamlContext): JSONSchema {
  const { entity, ...parts } = createEntityParts(context);
  const layerIds = suggest(listLayerIds(context));
  return {
    type: 'object',
    properties: {
      id: STRING,
      ui: {
        type: 'array',
        items: {
          anyOf: [
            layerIds,
            {
              type: 'object',
              properties: { id: layerIds, zOrder: NUMBER, enabled: BOOLEAN, props: ANY_RECORD },
              required: ['id'],
              additionalProperties: false,
            },
          ],
        },
      },
      onEnter: { type: 'object', properties: { proc: suggest(context.procedures), args: ANY_RECORD }, required: ['proc'], additionalProperties: false },
      entities: { type: 'array', items: entity(parts) },
    } satisfies Record<keyof SceneDefinition, JSONSchema>,
    required: ['id', 'entities'],
    additionalProperties: false,
  };
}

function createPrefabSchema(context: YamlContext): JSONSchema {
  const { entity, ...parts } = createEntityParts(context);
  return {
    type: 'object',
    properties: { name: STRING, ...parts, children: { type: 'array', items: entity(parts) } } satisfies Record<keyof PrefabDef, JSONSchema>,
    required: ['name'],
    additionalProperties: false,
  };
}

/** The layers that the running game has, and the components in JSX. */
export function listLayerIds({ ui, uiComponents }: Pick<YamlContext, 'ui' | 'uiComponents'>): string[] {
  return [...new Set([...ui.layers.map(({ id }) => id), ...uiComponents.map(({ name }) => name)])];
}

/** The theme has no fixed form, because packages add their own parts. It is what the running game has asked for. */
function createThemeSchema(context: YamlContext): JSONSchema {
  const root: JSONSchema = { type: 'object', properties: { preset: suggest(context.ui.presets), elements: ANY_RECORD } };
  for (const { path, value, formats } of context.ui.theme) {
    const keys = path.split('.');
    let at = root;
    for (const key of keys.slice(0, -1)) {
      at.properties![key] ??= { type: 'object', properties: {} };
      at = at.properties![key] as JSONSchema;
      at.properties ??= {};
    }
    at.properties![keys.at(-1)!] = formats
      ? suggest([...context.paths].filter((file) => formats.some((format) => file.toLowerCase().endsWith(format))))
      : schemaLike(value);
  }
  return root;
}

/** The schema of one kind of YAML file. */
export interface YamlSchema {
  readonly name: string;
  /** Which files it is for, as `monaco-yaml` takes it. */
  readonly fileMatch: string;
  matches(path: string): boolean;
  readonly schema: JSONSchema;
}

export function createYamlSchemas(context: YamlContext): YamlSchema[] {
  const forFile = (file: string) => ({ fileMatch: `file:///${file}`, matches: (path: string) => path === file });
  const forSuffix = (suffix: string) => ({ fileMatch: `**/*${suffix}`, matches: (path: string) => path.endsWith(suffix) });
  return [
    { name: 'manifest', ...forFile(MANIFEST_FILE), schema: createManifestSchema(context) },
    { name: 'scene', ...forSuffix(SCENE_FILE_SUFFIX), schema: createSceneSchema(context) },
    { name: 'prefab', ...forSuffix(PREFAB_FILE_SUFFIX), schema: createPrefabSchema(context) },
    { name: 'theme', ...forFile(THEME_FILE), schema: createThemeSchema(context) },
  ];
}
