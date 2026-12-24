/** Finds what is wrong in the YAML files of a project: values of the wrong type, and links to what is not there. */

import {
  checkDisplaySettings,
  locateYaml,
  MANIFEST_FILE,
  PREFAB_FILE_SUFFIX,
  SCENE_FILE_SUFFIX,
  THEME_FILE,
  type YamlPath,
} from '@periberri/builder';
import type { SceneEntityDef } from '@periberri/core';
import type { JSONSchema } from 'monaco-yaml';
import { translateStatic, type LocalizeKeys } from '../locales/index.ts';
import type { TranslationParams } from '../utils/i18n.ts';
import { isRecord } from './isRecord.ts';
import { createYamlSchemas, listLayerIds, type YamlContext } from './yamlSchemas.ts';

export interface YamlProblem {
  /** Offsets in the text. */
  readonly start: number;
  readonly end: number;
  readonly message: string;
}

type Report = (path: YamlPath, part: 'key' | 'value' | 'firstLine', key: LocalizeKeys, params?: TranslationParams) => void;

/** An asset or another file under `content/`, as `checkProjectLayout` finds them in the build. */
const CONTENT_PATH = /^content\/\S+\.[A-Za-z0-9]+$/;

/** Every entity has it, and no game defines it. */
const TRANSFORM = 'Transform';

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const keysOf = (value: unknown): string[] => (isRecord(value) ? Object.keys(value) : []);

/** Reports every string that is the path of a file which the project does not have. */
function checkFiles(value: unknown, path: YamlPath, context: YamlContext, report: Report): void {
  if (Array.isArray(value)) value.forEach((item, index) => checkFiles(item, [...path, index], context, report));
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) checkFiles(item, [...path, key], context, report);
  else if (typeof value === 'string' && CONTENT_PATH.test(value)) checkFile(value, path, context, report);
}

function checkFile(file: unknown, path: YamlPath, { paths, hasAssets }: YamlContext, report: Report): void {
  if (typeof file !== 'string' || file === '' || paths.has(file)) return;
  if (!hasAssets && !/\.(?:yaml|tsx?|pbtalk|ftl|json)$/.test(file)) return;
  report(path, 'value', 'yamlProblem.missingFile', { path: file });
}

/** The names under `prefix` that the children of the prefab called `name` get in a scene. */
function listPrefabNames(
  name: unknown,
  prefix: string,
  prefabs: YamlContext['prefabs'],
  open: readonly unknown[] = [],
): string[] {
  const children = open.includes(name) ? [] : listOf(prefabs.get(String(name))?.prefab.children);
  return children.flatMap((child) => {
    if (!isRecord(child) || typeof child['name'] !== 'string') return [];
    const full = `${prefix}/${child['name']}`;
    return [full, ...listPrefabNames(child['prefab'], full, prefabs, [...open, name])];
  });
}

function checkNames(
  part: Partial<Pick<SceneEntityDef, 'components' | 'behaviors' | 'prefab'>>,
  path: YamlPath,
  { vocabulary, isVocabularyComplete, prefabs }: YamlContext,
  report: Report,
): void {
  if (!isVocabularyComplete) return;
  // The state of a behavior is a table too, which a scene may give as a component.
  const tables = new Set([TRANSFORM, ...vocabulary.tables, ...vocabulary.behaviors].map((known) => (typeof known === 'string' ? known : known.name)));
  for (const name of keysOf(part.components)) {
    if (!tables.has(name)) {
      report([...path, 'components', name], 'key', 'yamlProblem.unknownComponent', { name });
    }
  }
  const prefab = typeof part.prefab === 'string' ? prefabs.get(part.prefab)?.prefab : undefined;
  const components = new Set([...keysOf(part.components), ...keysOf(prefab?.components)]);
  for (const name of keysOf(part.behaviors)) {
    const behavior = vocabulary.behaviors.find((candidate) => candidate.name === name);
    if (!behavior) {
      report([...path, 'behaviors', name], 'key', 'yamlProblem.unknownBehavior', { name });
      continue;
    }
    for (const component of behavior.requires) {
      if (component !== TRANSFORM && !components.has(component)) {
        report([...path, 'behaviors', name], 'key', 'yamlProblem.missingComponent', { name, component });
      }
    }
  }
}

function checkEntities(value: unknown, path: YamlPath, context: YamlContext, report: Report): void {
  const entities = listOf(value).map((entity) => (isRecord(entity) ? entity : {}));
  const parentByName = new Map<string, unknown>();
  const known = new Set<string>();
  entities.forEach(({ name, parent, prefab }, index) => {
    if (typeof name !== 'string') return;
    if (parentByName.has(name)) report([...path, index, 'name'], 'value', 'yamlProblem.duplicateName', { name });
    parentByName.set(name, parent);
    for (const full of [name, ...listPrefabNames(prefab, name, context.prefabs)]) known.add(full);
  });

  entities.forEach((entity, index) => {
    const at = [...path, index];
    const { name, parent, prefab } = entity;
    if (typeof prefab === 'string' && !context.prefabs.has(prefab) && !context.vocabulary.prefabs.some((known) => known.name === prefab)) {
      report([...at, 'prefab'], 'value', 'yamlProblem.missingPrefab', { name: prefab });
    }
    if (typeof parent === 'string') {
      const above = new Set<unknown>();
      for (let cursor: unknown = parent; typeof cursor === 'string' && !above.has(cursor); cursor = parentByName.get(cursor)) above.add(cursor);
      if (!known.has(parent)) report([...at, 'parent'], 'value', 'yamlProblem.missingParent', { name: parent });
      else if (above.has(name)) report([...at, 'parent'], 'value', 'yamlProblem.ownAncestor');
    }
    checkNames(entity, at, context, report);
  });
}

function checkManifest(manifest: Record<string, unknown>, context: YamlContext, report: Report): void {
  for (const key of ['entryScene', 'entryScript']) checkFile(manifest[key], [key], context, report);
  const { bundle, display, pipeline, locales, defaultLocale } = manifest;
  if (isRecord(bundle)) checkFile(bundle['icon'], ['bundle', 'icon'], context, report);
  for (const { path, message } of checkDisplaySettings(display)) report(path, 'value', 'yamlProblem.display', { message });
  if (Array.isArray(locales) && typeof defaultLocale === 'string' && !locales.includes(defaultLocale)) {
    report(['defaultLocale'], 'value', 'yamlProblem.localeNotListed', { locale: defaultLocale });
  }
  for (const [name, step] of Object.entries(isRecord(pipeline) ? pipeline : {})) {
    if (!isRecord(step)) continue;
    checkFile(step['run'], ['pipeline', name, 'run'], context, report);
    listOf(step['dependsOn']).forEach((other, index) => {
      if (!keysOf(pipeline).includes(String(other))) {
        report(['pipeline', name, 'dependsOn', index], 'value', 'yamlProblem.missingStep', { name: String(other) });
      }
    });
  }
}

const TYPE_NAMES = {
  object: 'yamlType.object',
  array: 'yamlType.array',
  string: 'yamlType.string',
  number: 'yamlType.number',
  boolean: 'yamlType.boolean',
} as const satisfies Record<string, LocalizeKeys>;

const typeOf = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);
const typesOf = ({ type, anyOf = [] }: JSONSchema): string[] =>
  type === undefined ? anyOf.flatMap((option) => (typeof option === 'object' ? typesOf(option) : [])) : [type].flat();

/** Checks `value` against the parts of JSON Schema that `createYamlSchemas` uses. */
function checkType(value: unknown, schema: JSONSchema, path: YamlPath, ignoresEmpty: boolean, report: Report): void {
  if (value === null && ignoresEmpty) return;
  const types = typesOf(schema);
  if (types.length > 0 && !types.includes(typeOf(value))) {
    const expected = [...new Set(types)].map((type) => translateStatic(TYPE_NAMES[type as keyof typeof TYPE_NAMES])).join(' / ');
    report(path, value === null ? 'key' : 'value', 'yamlProblem.wrongType', { expected });
    return;
  }
  if (schema.anyOf) {
    const option = schema.anyOf.findLast((candidate) => typeof candidate === 'object' && typesOf(candidate).includes(typeOf(value)));
    if (typeof option === 'object') checkType(value, option, path, ignoresEmpty, report);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    report(path, 'value', 'yamlProblem.notAnOption', { options: schema.enum.join(', ') });
  }
  if (typeof value === 'number') {
    const { minimum = -Infinity, maximum = Infinity } = schema;
    if (value < minimum) report(path, 'value', 'yamlProblem.tooSmall', { limit: minimum });
    if (value > maximum) report(path, 'value', 'yamlProblem.tooLarge', { limit: maximum });
  }
  if (Array.isArray(value) && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    for (const [index, item] of value.entries()) checkType(item, schema.items, [...path, index], ignoresEmpty, report);
  }
  if (!isRecord(value)) return;
  for (const name of schema.required ?? []) if (!(name in value)) report(path, 'firstLine', 'yamlProblem.missingField', { name });
  for (const [name, item] of Object.entries(value)) {
    const field = schema.properties?.[name] ?? schema.additionalProperties;
    if (field === false) report([...path, name], 'key', 'yamlProblem.unknownField', { name });
    else if (typeof field === 'object') checkType(item, field, [...path, name], ignoresEmpty, report);
  }
}

/** What is wrong with the YAML file at `path`. */
export function findYamlProblems(path: string, text: string, context: YamlContext): YamlProblem[] {
  const yaml = locateYaml(text);
  if (yaml.errors.length > 0) {
    return yaml.errors.map(({ start, end, message }) => ({ start, end, message: translateStatic('yamlProblem.syntax', { message }) }));
  }
  const { value } = yaml;
  const problems: YamlProblem[] = [];
  const report: Report = (at, part, key, params) => {
    const value = part === 'key' ? null : yaml.rangeOf(at, 'value');
    // A value that was left out has no text to underline.
    const range = value && value[0] < value[1] ? value : yaml.rangeOf(at, 'key');
    if (!range) return;
    const [start, end] = range;
    const lineEnd = part === 'firstLine' ? text.indexOf('\n', start) : -1;
    problems.push({ start, end: lineEnd === -1 ? end : Math.min(end, lineEnd), message: translateStatic(key, params) });
  };

  const schema = createYamlSchemas(context).find(({ matches }) => matches(path))?.schema;
  // An empty file is one that is being started.
  if (schema && value !== null) checkType(value, schema, [], path === MANIFEST_FILE || path === THEME_FILE, report);
  if (!isRecord(value)) return problems;

  if (path === MANIFEST_FILE) {
    checkManifest(value, context, report);
    return problems;
  }
  if (!path.startsWith('content/')) return problems;
  checkFiles(value, [], context, report);
  if (path.endsWith(SCENE_FILE_SUFFIX)) {
    checkEntities(value['entities'], ['entities'], context, report);
    const layers = context.ui.layers.length === 0 ? [] : listLayerIds(context);
    listOf(value['ui']).forEach((layer, index) => {
      const id = isRecord(layer) ? layer['id'] : layer;
      if (layers.length === 0 || typeof id !== 'string' || layers.includes(id)) return;
      report(isRecord(layer) ? ['ui', index, 'id'] : ['ui', index], 'value', 'yamlProblem.unknownLayer', { name: id });
    });
    const name = isRecord(value['onEnter']) ? value['onEnter']['proc'] : undefined;
    if (context.isVocabularyComplete && typeof name === 'string' && !context.procedures.includes(name)) {
      report(['onEnter', 'proc'], 'value', 'yamlProblem.unregisteredProcedure', { name });
    }
  }
  if (path.endsWith(PREFAB_FILE_SUFFIX)) {
    const { name, children } = value;
    const other = context.prefabs.get(String(name));
    if (other && other.path !== path) report(['name'], 'value', 'yamlProblem.prefabNameTaken', { name: String(name), path: other.path });
    checkNames(value, [], context, report);
    checkEntities(children, ['children'], context, report);
    if (containsPrefab(name, name, context)) report(['name'], 'value', 'yamlProblem.containsItself');
  }
  return problems;
}

/** Whether the prefab called `within` has an instance of the prefab called `name` somewhere under it. */
function containsPrefab(within: unknown, name: unknown, context: YamlContext, seen = new Set<unknown>()): boolean {
  if (seen.has(within)) return false;
  seen.add(within);
  return listOf(context.prefabs.get(String(within))?.prefab.children).some(
    (child) => isRecord(child) && child['prefab'] !== undefined && (child['prefab'] === name || containsPrefab(child['prefab'], name, context, seen)),
  );
}

/** The names that entities of a scene or prefab file can have as their parent. */
export function listParentNames(text: string, context: YamlContext): string[] {
  const { value } = locateYaml(text);
  const entities = isRecord(value) ? listOf(value['entities'] ?? value['children']) : [];
  return entities.flatMap((entity) =>
    isRecord(entity) && typeof entity['name'] === 'string'
      ? [entity['name'], ...listPrefabNames(entity['prefab'], entity['name'], context.prefabs)]
      : [],
  );
}
