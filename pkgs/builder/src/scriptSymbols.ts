/** Reads what a script of a project defines. Names and fields that are computed when the game runs are not found. */

import { parse } from '@babel/parser';
import type {
  CallExpression,
  Expression,
  Node,
  ObjectExpression,
  ObjectProperty,
  SpreadElement,
  ArgumentPlaceholder,
  TSType,
} from '@babel/types';
import type { VocabularyField, VocabularyFieldKind } from './sceneVocabulary.ts';

const FIELD_KINDS: Record<string, VocabularyFieldKind> = {
  f32: 'number',
  f64: 'number',
  i32: 'number',
  u32: 'number',
  range: 'number',
  bool: 'boolean',
  str: 'string',
  entity: 'entity',
};

const FIELD_DEFAULTS: Record<VocabularyFieldKind, number | boolean | string> = {
  number: 0,
  boolean: false,
  string: '',
  entity: 0,
};

type CallArgument = Expression | SpreadElement | ArgumentPlaceholder;

function children(node: Node): Node[] {
  const out: Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments' || key === 'extra') continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item && typeof item === 'object' && typeof item.type === 'string') out.push(item as Node);
    }
  }
  return out;
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const child of children(node)) walk(child, visit);
}

function calleeName(call: CallExpression): string | undefined {
  const { callee } = call;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') return callee.property.name;
  return undefined;
}

function stringValue(node: CallArgument | Node | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

function literalValue(node: CallArgument | undefined): number | boolean | string | undefined {
  if (!node) return undefined;
  if (node.type === 'NumericLiteral' || node.type === 'BooleanLiteral') return node.value;
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'NumericLiteral') {
    return -node.argument.value;
  }
  return stringValue(node);
}

function propertyKey(prop: ObjectProperty): string | undefined {
  if (prop.key.type === 'Identifier') return prop.key.name;
  return stringValue(prop.key);
}

function objectProperties(obj: ObjectExpression): Map<string, Node> {
  const out = new Map<string, Node>();
  for (const prop of obj.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const key = propertyKey(prop);
    if (key !== undefined) out.set(key, prop.value);
  }
  return out;
}

/** Reads `{ hp: t.f32(100), speed: 5, alive: true }`. Entries that are neither a `t.*()` call nor a plain value are skipped. */
function readSchema(node: Node | undefined): ScriptField[] {
  if (node?.type !== 'ObjectExpression') return [];
  const fields: ScriptField[] = [];
  for (const [key, value] of objectProperties(node)) {
    if (value.type !== 'CallExpression') {
      const plain = literalValue(value as CallArgument);
      if (plain !== undefined) fields.push({ key, kind: typeof plain as 'number' | 'boolean' | 'string', defaultValue: plain });
      continue;
    }
    const fieldType = calleeName(value);
    const kind = fieldType === undefined ? undefined : FIELD_KINDS[fieldType];
    if (!kind) continue;
    const args = value.arguments.map(literalValue);
    if (fieldType === 'range') {
      const [min, max, def] = args;
      fields.push({
        key,
        kind,
        defaultValue: typeof def === 'number' ? def : typeof min === 'number' ? min : 0,
        ...(typeof min === 'number' ? { min } : {}),
        ...(typeof max === 'number' ? { max } : {}),
      });
      continue;
    }
    const [def] = args;
    const fallback = FIELD_DEFAULTS[kind];
    const field = { key, kind, defaultValue: def !== undefined && typeof def === typeof fallback ? def : fallback };
    const [typeArgument] = value.typeParameters?.type === 'TSTypeParameterInstantiation' ? value.typeParameters.params : [];
    const type = typeArgument && readTextType(typeArgument);
    fields.push(kind === 'string' ? { ...field, at: startOf(value), ...(type ? { type } : {}) } : field);
  }
  return fields;
}

function startOf({ loc }: Node): TextPosition {
  return { line: loc!.start.line, column: loc!.start.column + 1 };
}

/** Reads a type that only strings have, or nothing for any other. */
function readTextType(node: TSType): TextType | undefined {
  if (node.type === 'TSParenthesizedType') return readTextType(node.typeAnnotation);
  if (node.type === 'TSLiteralType') {
    const value = stringValue(node.literal);
    return value === undefined ? undefined : { kind: 'text', value, at: startOf(node) };
  }
  if (node.type === 'TSUnionType') {
    const members = node.types.map(readTextType);
    return members.every((member) => member !== undefined) ? { kind: 'union', members } : undefined;
  }
  if (node.type === 'TSTypeReference' && node.typeName.type === 'Identifier' && !node.typeParameters) {
    return { kind: 'name', name: node.typeName.name };
  }
  if (node.type === 'TSIndexedAccessType' && node.indexType.type === 'TSLiteralType') {
    const object = readTextType(node.objectType);
    const member = stringValue(node.indexType.literal);
    return object?.kind === 'name' && member !== undefined ? { kind: 'name', name: `${object.name}.${member}` } : undefined;
  }
  return undefined;
}

/** A place in a text file. */
export interface CodePlace {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

type TextPosition = Pick<CodePlace, 'line' | 'column'>;

/** A type of strings as a script writes it. A `name` is that of another type, or `Type.member` for `Type['member']`. */
export type TextType =
  | { readonly kind: 'text'; readonly value: string; readonly at: TextPosition }
  | { readonly kind: 'union'; readonly members: readonly TextType[] }
  | { readonly kind: 'name'; readonly name: string };

/** A field with what `linkVocabulary` needs for the values that it may have. */
export interface ScriptField extends VocabularyField {
  /** Where a string is declared. */
  readonly at?: TextPosition;
  /** The `T` of `t.str<T>()`. */
  readonly type?: TextType;
}

/** A name that a script gives, and where. */
export interface ScriptName {
  readonly name: string;
  readonly line: number;
  readonly column: number;
}

/** A table or a resource, which have the same kind of fields. */
export interface ScriptTable {
  readonly name: string;
  /** The variable that holds it, when it is defined as one. */
  readonly identifier?: string;
  readonly fields: readonly ScriptField[];
  readonly at: TextPosition;
}

/** What one script defines, before the names that it takes from other files are resolved. */
export interface ScriptSymbols {
  readonly tables: readonly ScriptTable[];
  readonly resources: readonly ScriptTable[];
  readonly behaviors: readonly ScriptBehavior[];
  /** Names of the prefabs that the code registers. */
  readonly prefabs: readonly string[];
  readonly procedures: readonly ScriptName[];
  readonly textTags: readonly ScriptTextTag[];
  /** The scenes that it opens with `app.openScene`. */
  readonly openedScenes: readonly ScriptName[];
  /**
   * What it exports under a name with a capital, and the functions that it keeps under one in an object, as the
   * `components` of `SceneUi` are.
   */
  readonly components: readonly ScriptName[];
  readonly uiComponents: readonly ScriptUiComponent[];
  /** Variable name to the name of its table, such as `DoorSensor` to `'DoorSensor'`. */
  readonly tableByIdentifier: readonly (readonly [identifier: string, table: string])[];
  /** `import { DoorSensor as Sensor }` gives `['Sensor', 'DoorSensor']`. */
  readonly importAliases: readonly (readonly [local: string, imported: string])[];
  /** The types of strings that it declares, with the members of interfaces as `Type.member`. */
  readonly textTypes: readonly (readonly [name: string, type: TextType])[];
  /** Where the types that its string fields and `textTypes` name may come from. */
  readonly typeImports: readonly { readonly local: string; readonly imported: string; readonly from: string }[];
}

/** A tag that dialogue scripts may write as `[~name]`. */
export interface ScriptTextTag extends ScriptName {
  readonly args: readonly ScriptField[];
}

/** A component in JSX that a scene can list and Studio can put into a UI layer: one that is exported and needs plain values only. */
export interface ScriptUiComponent extends ScriptName {
  readonly fields: readonly ScriptField[];
  /** The fields that it cannot do without. */
  readonly required: readonly string[];
  /** Whether it shows other parts inside. */
  readonly takesChildren: boolean;
  /** Whether an `id` and a `style` can be given to it. */
  readonly takesId: boolean;
  readonly takesStyle: boolean;
}

export interface ScriptBehavior {
  /** Undefined for a behavior that is called like the table of its state. */
  readonly name: string | undefined;
  readonly at: TextPosition;
  readonly stateIdentifier: string | undefined;
  readonly fields: readonly ScriptField[];
  /** Variables named in `use`. */
  readonly useIdentifiers: readonly string[];
}

function containsJsx(node: Node): boolean {
  return node.type === 'JSXElement' || node.type === 'JSXFragment' || children(node).some(containsJsx);
}

/** The types that a script declares and that the parameters of its components may name. */
interface DeclaredTypes {
  /** The members of the types of objects. */
  readonly objects: ReadonlyMap<string, readonly Node[]>;
  /** The names of the types of strings. */
  readonly texts: ReadonlySet<string>;
}

type UiProps = Omit<ScriptUiComponent, keyof ScriptName>;

const NO_PROPS: UiProps = { fields: [], required: [], takesChildren: false, takesId: false, takesStyle: false };

/** What a function component takes, or nothing when it needs what a file cannot give, such as an object of the game. */
function readUiProps(param: Node | undefined, types: DeclaredTypes): UiProps | undefined {
  if (!param) return NO_PROPS;
  if (param.type !== 'ObjectPattern' && param.type !== 'Identifier') return undefined;
  const annotation = param.typeAnnotation?.type === 'TSTypeAnnotation' ? param.typeAnnotation.typeAnnotation : undefined;
  const members =
    annotation?.type === 'TSTypeLiteral'
      ? annotation.members
      : annotation?.type === 'TSTypeReference' && annotation.typeName.type === 'Identifier'
        ? types.objects.get(annotation.typeName.name)
        : undefined;
  if (!members) return undefined;

  const isKnown = (type: TextType): boolean => type.kind === 'text' || (type.kind === 'union' ? type.members.every(isKnown) : types.texts.has(type.name));
  const defaults = new Map<string, number | boolean | string | undefined>();
  for (const prop of param.type === 'ObjectPattern' ? param.properties : []) {
    if (prop.type !== 'ObjectProperty' || prop.value.type !== 'AssignmentPattern') continue;
    const key = propertyKey(prop);
    if (key !== undefined) defaults.set(key, literalValue(prop.value.right));
  }
  const fields: ScriptField[] = [];
  const required: string[] = [];
  const taken = new Set<string>();
  for (const member of members) {
    if (member.type !== 'TSPropertySignature' || member.key.type !== 'Identifier' || member.typeAnnotation?.type !== 'TSTypeAnnotation') return undefined;
    const key = member.key.name;
    const type = member.typeAnnotation.typeAnnotation;
    // Studio edits these like those of a part of the engine.
    if (key === 'id' || key === 'style' || key === 'children') {
      taken.add(key);
      continue;
    }
    const named = readTextType(type);
    // Another name may stand for anything, such as an object of the game.
    const text = named && isKnown(named) ? named : undefined;
    const kind = text ? 'string' : type.type === 'TSNumberKeyword' ? 'number' : type.type === 'TSBooleanKeyword' ? 'boolean' : type.type === 'TSStringKeyword' ? 'string' : undefined;
    if (!kind) {
      if (member.optional) continue;
      return undefined;
    }
    const given = defaults.get(key);
    const first = text?.kind === 'union' ? text.members[0] : text;
    const fallback = first?.kind === 'text' ? first.value : FIELD_DEFAULTS[kind];
    fields.push({
      key,
      kind,
      defaultValue: typeof given === typeof fallback ? given! : fallback,
      ...(kind === 'string' ? { at: startOf(member) } : {}),
      ...(text ? { type: text } : {}),
    });
    if (!member.optional) required.push(key);
  }
  return { fields, required, takesChildren: taken.has('children'), takesId: taken.has('id'), takesStyle: taken.has('style') };
}

/** Reads a component that is exported as `id`, or nothing for another value. */
function readUiComponent(id: Node | null | undefined, value: Node | null | undefined, types: DeclaredTypes): ScriptUiComponent[] {
  if (id?.type !== 'Identifier' || !/^\p{Lu}/u.test(id.name) || !value) return [];
  const place = { name: id.name, ...startOf(id) };
  if (value.type === 'CallExpression' && calleeName(value) === 'defineUiLayer') {
    const [props, draw] = value.arguments;
    const param = draw && 'params' in draw ? draw.params[0] : undefined;
    const takesChildren = param?.type === 'ObjectPattern' && param.properties.some((prop) => prop.type === 'ObjectProperty' && propertyKey(prop) === 'children');
    return [{ ...place, ...NO_PROPS, fields: readSchema(props), takesChildren }];
  }
  if (!['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression'].includes(value.type) || !containsJsx(value)) return [];
  const props = readUiProps((value as { params: Node[] }).params[0], types);
  return props ? [{ ...place, ...props }] : [];
}

/** The name that `node` writes out, or nothing when it is computed. */
function readName(node: Node | undefined): ScriptName[] {
  const name = stringValue(node);
  const at = node?.loc?.start;
  return name === undefined || !at ? [] : [{ name, line: at.line, column: at.column + 1 }];
}

/** Whether the value may be a component. `{ Hud }` and `{ Hud: Hud }` name one that is defined elsewhere. */
function holdsComponent({ key, value }: ObjectProperty): boolean {
  if (value.type === 'Identifier') return !(key.type === 'Identifier' && key.name === value.name);
  return ['ArrowFunctionExpression', 'FunctionExpression', 'CallExpression'].includes(value.type);
}

/** Reads what a `.ts` or `.tsx` file defines without running it, or returns `null` while the file does not parse. */
export function readScript(content: string): ScriptSymbols | null {
  let program: Node;
  try {
    program = parse(content, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program;
  } catch {
    return null;
  }
  const tables: ScriptTable[] = [];
  const resources: ScriptTable[] = [];
  const behaviors: ScriptBehavior[] = [];
  const prefabs: string[] = [];
  const procedures: ScriptName[] = [];
  const textTags: ScriptTextTag[] = [];
  const components: ScriptName[] = [];
  const objectTypes = new Map<string, readonly Node[]>();
  const exported: [id: Node | null | undefined, value: Node | null | undefined][] = [];
  const addComponent = (id: Node | null | undefined) => {
    if (id?.type !== 'Identifier' || !/^\p{Lu}/u.test(id.name) || !id.loc) return;
    components.push({ name: id.name, line: id.loc.start.line, column: id.loc.start.column + 1 });
  };
  const openedScenes: ScriptName[] = [];
  const tableByIdentifier: [identifier: string, table: string][] = [];
  const identifierByCall = new Map<Node, string>();
  const importAliases: [local: string, imported: string][] = [];
  const textTypes: [name: string, type: TextType][] = [];
  const imports: { local: string; imported: string; from: string }[] = [];

  walk(program, (node) => {
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        if (specifier.type !== 'ImportSpecifier' || specifier.imported.type !== 'Identifier' || !node.source.value.startsWith('.')) continue;
        imports.push({ local: specifier.local.name, imported: specifier.imported.name, from: node.source.value });
      }
      return;
    }
    if (node.type === 'TSTypeAliasDeclaration') {
      if (node.typeAnnotation.type === 'TSTypeLiteral') objectTypes.set(node.id.name, node.typeAnnotation.members);
      const type = readTextType(node.typeAnnotation);
      if (type) textTypes.push([node.id.name, type]);
      return;
    }
    if (node.type === 'TSInterfaceDeclaration') {
      if (!node.extends?.length) objectTypes.set(node.id.name, node.body.body);
      for (const member of node.body.body) {
        if (member.type !== 'TSPropertySignature' || member.key.type !== 'Identifier' || !member.typeAnnotation) continue;
        const type = member.typeAnnotation.type === 'TSTypeAnnotation' ? readTextType(member.typeAnnotation.typeAnnotation) : undefined;
        if (type) textTypes.push([`${node.id.name}.${member.key.name}`, type]);
      }
      return;
    }
    if (node.type === 'ImportSpecifier') {
      if (node.imported.type === 'Identifier' && node.imported.name !== node.local.name) {
        importAliases.push([node.local.name, node.imported.name]);
      }
      return;
    }
    if (node.type === 'ExportNamedDeclaration') {
      const { declaration } = node;
      const ids =
        declaration?.type === 'VariableDeclaration'
          ? declaration.declarations.map(({ id }) => id)
          : declaration?.type === 'FunctionDeclaration'
            ? [declaration.id]
            : [];
      ids.forEach(addComponent);
      if (declaration?.type === 'FunctionDeclaration') exported.push([declaration.id, declaration]);
      if (declaration?.type === 'VariableDeclaration') exported.push(...declaration.declarations.map(({ id, init }) => [id, init] as [Node, typeof init]));
      return;
    }
    if (node.type === 'ObjectExpression') {
      for (const prop of node.properties) {
        if (prop.type === 'ObjectMethod' || (prop.type === 'ObjectProperty' && holdsComponent(prop))) addComponent(prop.key);
      }
      return;
    }
    if (node.type === 'VariableDeclarator') {
      const { id, init } = node;
      if (id.type !== 'Identifier' || init?.type !== 'CallExpression') return;
      identifierByCall.set(init, id.name);
      const [first] = init.arguments;
      const kind = calleeName(init);
      const name =
        kind === 'defineTable'
          ? stringValue(first)
          : kind === 'defineBehavior' && first?.type === 'ObjectExpression'
            ? stringValue(objectProperties(first).get('name'))
            : undefined;
      if (name !== undefined) tableByIdentifier.push([id.name, name]);
      return;
    }
    if (node.type !== 'CallExpression') return;

    const kind = calleeName(node);
    const [first, second] = node.arguments;
    if (kind === 'defineTable' || kind === 'defineResource') {
      const name = stringValue(first);
      const identifier = identifierByCall.get(node);
      if (name !== undefined) {
        (kind === 'defineTable' ? tables : resources).push({ name, ...(identifier !== undefined && { identifier }), fields: readSchema(second), at: startOf(node) });
      }
      return;
    }
    if (kind === 'openScene') {
      openedScenes.push(...readName(first));
      return;
    }
    if (first?.type !== 'ObjectExpression') return;
    const props = objectProperties(first);
    const name = stringValue(props.get('name'));
    if (kind === 'register') {
      if (name !== undefined) prefabs.push(name);
    } else if (kind === 'defineProcedure') {
      procedures.push(...readName(props.get('name')));
    } else if (kind === 'defineTextTag') {
      textTags.push(...readName(props.get('name')).map((place) => ({ ...place, args: readSchema(props.get('args')) })));
    } else if (kind === 'defineBehavior') {
      const state = props.get('state');
      const stateIdentifier = state?.type === 'Identifier' ? state.name : undefined;
      if (name === undefined && stateIdentifier === undefined) return;
      const use = props.get('use');
      const useIdentifiers =
        use?.type === 'ObjectExpression'
          ? [...objectProperties(use).values()].flatMap((value) => (value.type === 'Identifier' ? [value.name] : []))
          : [];
      behaviors.push({ name, at: startOf(node), stateIdentifier, fields: readSchema(state), useIdentifiers });
    }
  });
  const types = { objects: objectTypes, texts: new Set(textTypes.map(([name]) => name)) };
  const uiComponents = exported.flatMap(([id, value]) => readUiComponent(id, value, types));
  const named = new Set<string>();
  const addNames = (type: TextType | undefined): void => {
    if (type?.kind === 'union') type.members.forEach(addNames);
    else if (type?.kind === 'name') named.add(type.name.split('.')[0]!);
  };
  for (const { fields } of [...tables, ...resources, ...behaviors, ...uiComponents]) for (const { type } of fields) addNames(type);
  for (const [, type] of textTypes) addNames(type);
  const typeImports = imports.filter(({ local }) => named.has(local));
  return { tables, resources, behaviors, prefabs, procedures, textTags, openedScenes, components, uiComponents, tableByIdentifier, importAliases, textTypes, typeImports };
}
