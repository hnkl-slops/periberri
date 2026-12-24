/** The component tables, behaviors and prefabs that the scripts of a project define, which its scenes name. */

import type { CodePlace, ScriptField, ScriptSymbols, TextType } from './scriptSymbols.ts';

export type VocabularyFieldKind = 'number' | 'boolean' | 'string' | 'entity';

export interface VocabularyField {
  readonly key: string;
  readonly kind: VocabularyFieldKind;
  readonly defaultValue: number | boolean | string;
  readonly min?: number;
  readonly max?: number;
  /** Where the code declares it. Only strings have it. */
  readonly place?: CodePlace;
  /** The only values that a string may have, by its type in the code. Absent for a string that may be anything. */
  readonly choices?: readonly VocabularyChoice[];
}

/** A value of a string field, and where its type names it. */
export interface VocabularyChoice {
  readonly value: string;
  readonly place: CodePlace;
}

export interface VocabularyTable {
  readonly name: string;
  /** The variable that holds it in the module at `place`. */
  readonly identifier?: string;
  readonly fields: readonly VocabularyField[];
  /** Where the source text defines it. Absent for one only the running game knows, such as a table of the engine. */
  readonly place?: CodePlace;
}

export interface VocabularyBehavior {
  readonly name: string;
  readonly fields: readonly VocabularyField[];
  /** Component tables named in `use`. A scene entity needs them for the behavior to attach. */
  readonly requires: readonly string[];
  /** `use` entries whose table the analysis could not find. */
  readonly unresolvedRequires: readonly string[];
  readonly place?: CodePlace;
}

export interface VocabularyPrefab {
  readonly name: string;
  readonly file: string;
}

export interface SceneVocabulary {
  readonly tables: readonly VocabularyTable[];
  /** What UI layers can read. */
  readonly resources: readonly VocabularyTable[];
  readonly behaviors: readonly VocabularyBehavior[];
  readonly prefabs: readonly VocabularyPrefab[];
}

/** The path that a script at `file` means by the relative path `from`. */
function resolveImport(file: string, from: string): string {
  const parts = file.split('/').slice(0, -1);
  for (const part of from.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** Adds what the types in the scripts say about the fields of the script at `file`. */
export function linkFields(file: string, fields: readonly ScriptField[], scripts: ReadonlyMap<string, ScriptSymbols>): VocabularyField[] {
  /** Nothing when a part of the type is not made of strings that are written out. */
  const listChoices = (path: string, type: TextType, seen: readonly TextType[] = []): VocabularyChoice[] | undefined => {
    if (seen.includes(type)) return undefined;
    if (type.kind === 'text') return [{ value: type.value, place: { path, ...type.at } }];
    if (type.kind === 'union') {
      const members = type.members.map((member) => listChoices(path, member, [...seen, type]));
      return members.every((member) => member !== undefined) ? members.flat() : undefined;
    }
    const script = scripts.get(path);
    const own = script?.textTypes.find(([name]) => name === type.name);
    if (own) return listChoices(path, own[1], [...seen, type]);
    const [local, member] = type.name.split('.');
    const source = script?.typeImports.find((entry) => entry.local === local);
    if (!source) return undefined;
    const target = resolveImport(path, source.from);
    const targetPath = [target, `${target}.ts`, `${target}.tsx`].find((candidate) => scripts.has(candidate));
    const name = member === undefined ? source.imported : `${source.imported}.${member}`;
    const found = targetPath === undefined ? undefined : scripts.get(targetPath)!.textTypes.find((entry) => entry[0] === name);
    return found && listChoices(targetPath!, found[1], [...seen, type]);
  };
  return fields.map(({ at, type, ...field }) => {
    const choices = type && listChoices(file, type);
    return {
      ...field,
      ...(at ? { place: { path: file, ...at } } : {}),
      ...(choices ? { choices: choices.filter(({ value }, i) => choices.findIndex((other) => other.value === value) === i) } : {}),
    };
  });
}

/** Resolves what the scripts at the paths take from each other. */
export function linkVocabulary(scripts: readonly (readonly [path: string, symbols: ScriptSymbols])[]): SceneVocabulary {
  const tableByIdentifier = new Map(scripts.flatMap(([, symbols]) => [...symbols.tableByIdentifier]));
  for (const [local, imported] of scripts.flatMap(([, symbols]) => symbols.importAliases)) {
    const name = tableByIdentifier.get(imported);
    if (name !== undefined && !tableByIdentifier.has(local)) tableByIdentifier.set(local, name);
  }
  const scriptByPath = new Map(scripts);
  const linkTables = (key: 'tables' | 'resources') =>
    scripts.flatMap(([file, symbols]) =>
      symbols[key].map(({ name, identifier, fields, at }): VocabularyTable => ({
        name,
        ...(identifier !== undefined && { identifier }),
        fields: linkFields(file, fields, scriptByPath),
        place: { path: file, ...at },
      })),
    );
  const tables = linkTables('tables');

  /** Tables that hold the state of a behavior, which scenes name as the behavior. */
  const stateTables = new Set<string>();
  const behaviors = scripts.flatMap(([file, symbols]) =>
    symbols.behaviors.flatMap((behavior): VocabularyBehavior[] => {
      const stateTable = behavior.stateIdentifier === undefined ? undefined : tableByIdentifier.get(behavior.stateIdentifier);
      const name = behavior.name ?? stateTable;
      if (name === undefined) return [];
      if (stateTable !== undefined) stateTables.add(stateTable);
      const fields = tables.find((table) => table.name === stateTable)?.fields ?? linkFields(file, behavior.fields, scriptByPath);
      const requires: string[] = [];
      const unresolvedRequires: string[] = [];
      for (const identifier of behavior.useIdentifiers) {
        const table = tableByIdentifier.get(identifier);
        if (table === undefined) unresolvedRequires.push(identifier);
        else requires.push(table);
      }
      return [{ name, fields, requires, unresolvedRequires, place: { path: file, ...behavior.at } }];
    }),
  );
  return {
    tables: tables.filter((table) => !stateTables.has(table.name)),
    resources: linkTables('resources'),
    behaviors,
    prefabs: scripts.flatMap(([file, symbols]) => symbols.prefabs.map((name) => ({ name, file }))),
  };
}
