/**
 * Reads the UI layer of a `.ui.tsx` file as a tree of parts, and edits the text of the file. An edit changes only the
 * places it is about, so the code around them, their comments and their layout stay.
 */

import { parse, parseExpression } from '@babel/parser';
import type {
  ArrowFunctionExpression,
  File,
  FunctionDeclaration,
  FunctionExpression,
  ImportDeclaration,
  JSXAttribute,
  JSXElement,
  Node,
  ObjectExpression,
  ObjectProperty,
  Statement,
} from '@babel/types';
import {
  eachUiPart,
  isUiCode,
  UI_PARTS,
  type UiAction,
  type UiCode,
  type UiLayer,
  type UiPart,
  type UiPartType,
  type UiPartValues,
  type UiSource,
} from './uiParts.ts';

/** The position in each list of children, from the root. */
export type UiPartPath = readonly number[];

/** What an edit of a file leaves: its text, and the path the part has in it. */
export interface MovedUiPart {
  readonly text: string;
  readonly path: UiPartPath;
}

/** A part to add. `from` is the module of a `component`, or absent for one of the same file. */
export type NewUiPart = UiPartValues & { readonly from?: string };

const GUI = '@periberri/gui';
const TEXTS_HOOK = 'useUiTexts';
const CALL_HOOK = 'useProcedureByName';
const RESOURCE_HOOK = 'useResource';

type LayerFunction = FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;

interface Element {
  readonly node: JSXElement;
  readonly made?: UiPart['made'];
  readonly children: readonly Element[];
}

interface ParsedFile {
  readonly source: string;
  readonly body: readonly Statement[];
  readonly name: string;
  readonly fn: LayerFunction;
  readonly root: Element;
  /** What each imported name is called in its module. */
  readonly imports: ReadonlyMap<string, { readonly imported: string; readonly from: string }>;
  /** The variables that hold what the hooks give. */
  readonly texts: string | undefined;
  readonly call: string | undefined;
  readonly resources: readonly ResourceVariable[];
}

/** `const hero = useResource(HeroResource)` or, with `fields` by their variables, `const { hp } = useResource(HeroResource)`. */
interface ResourceVariable {
  readonly resource: string;
  readonly variable?: string;
  readonly fields: ReadonlyMap<string, string>;
}

const startOf = (node: Node): number => node.start!;
const endOf = (node: Node): number => node.end!;

const SKIPPED_KEYS = new Set(['loc', 'leadingComments', 'trailingComments', 'innerComments', 'extra']);

function childNodes(node: Node): Node[] {
  return Object.entries(node)
    .filter(([key]) => !SKIPPED_KEYS.has(key))
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .filter((item): item is Node => typeof item?.type === 'string');
}

/** The elements directly inside `node`, through the expressions between them. */
function findElements(node: Node, made?: UiPart['made']): Element[] {
  if (node.type === 'JSXElement') return [readElement(node, made)];
  const isChoice = node.type === 'LogicalExpression' || node.type === 'ConditionalExpression';
  const inner = isChoice ? 'condition' : node.type === 'CallExpression' ? 'loop' : made;
  return childNodes(node).flatMap((child) => findElements(child, inner));
}

const readElement = (node: JSXElement, made?: UiPart['made']): Element => ({
  node,
  made,
  children: node.children.flatMap((child) => findElements(child)),
});

function parseProgram(source: string): File | null {
  try {
    return parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  } catch {
    return null;
  }
}

const isFunction = (node: Node | null | undefined): node is LayerFunction =>
  node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';

/** The exported functions with a capital. `defineUiLayer(props, draw)` stands for its `draw`. */
function findComponents(body: readonly Statement[]): { name: string; fn: LayerFunction }[] {
  const exported = body.flatMap((statement): [string, Node | null | undefined][] => {
    if (statement.type !== 'ExportNamedDeclaration') return [];
    const { declaration } = statement;
    if (declaration?.type === 'FunctionDeclaration') return [[declaration.id?.name ?? '', declaration]];
    if (declaration?.type !== 'VariableDeclaration') return [];
    return declaration.declarations.map(({ id, init }) => [
      id.type === 'Identifier' ? id.name : '',
      init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'defineUiLayer' ? init.arguments[1] : init,
    ]);
  });
  return exported.flatMap(([name, fn]) => (/^\p{Lu}/u.test(name) && isFunction(fn) ? [{ name, fn }] : []));
}

function findReturned({ body }: LayerFunction): Node | null | undefined {
  if (body.type !== 'BlockStatement') return body;
  return body.body.findLast((statement) => statement.type === 'ReturnStatement')?.argument;
}

function readImports(body: readonly Statement[]): ParsedFile['imports'] {
  return new Map(
    body.flatMap((statement) =>
      statement.type === 'ImportDeclaration'
        ? statement.specifiers.flatMap((specifier): [string, { imported: string; from: string }][] =>
            specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier'
              ? [[specifier.local.name, { imported: specifier.imported.name, from: statement.source.value }]]
              : [],
          )
        : [],
    ),
  );
}

function readHooks({ body }: LayerFunction, imports: ParsedFile['imports']): Pick<ParsedFile, 'texts' | 'call' | 'resources'> {
  let texts: string | undefined;
  let call: string | undefined;
  const resources: ResourceVariable[] = [];
  const declarations = body.type === 'BlockStatement' ? body.body.flatMap((line) => (line.type === 'VariableDeclaration' ? line.declarations : [])) : [];
  for (const { id, init } of declarations) {
    if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier') continue;
    const hook = imports.get(init.callee.name)?.imported;
    const variable = id.type === 'Identifier' ? id.name : undefined;
    if (hook === TEXTS_HOOK) texts ??= variable;
    if (hook === CALL_HOOK) call ??= variable;
    const [argument] = init.arguments;
    if (hook !== RESOURCE_HOOK || argument?.type !== 'Identifier') continue;
    const fields = id.type === 'ObjectPattern' ? id.properties : [];
    resources.push({
      resource: imports.get(argument.name)?.imported ?? argument.name,
      variable,
      fields: new Map(
        fields.flatMap((field): [string, string][] =>
          field.type === 'ObjectProperty' && field.key.type === 'Identifier' && field.value.type === 'Identifier' ? [[field.value.name, field.key.name]] : [],
        ),
      ),
    });
  }
  return { texts, call, resources };
}

/** `null` for a text that does not parse, as while it is being typed, and for one without a component that returns an element. */
function parseFile(source: string): ParsedFile | null {
  const body = parseProgram(source)?.program.body;
  for (const { name, fn } of findComponents(body ?? [])) {
    const returned = findReturned(fn);
    if (returned?.type !== 'JSXElement') continue;
    const imports = readImports(body!);
    return { source, body: body!, name, fn, root: readElement(returned), imports, ...readHooks(fn, imports) };
  }
  return null;
}

/** Reads a text that an edit has just made or that was read before. */
function parseKnown(source: string): ParsedFile {
  const file = parseFile(source);
  if (!file) throw new Error('The file has no UI layer that can be read.');
  return file;
}

const keyOf = ({ key }: ObjectProperty): string => (key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : '');
const tagOf = ({ openingElement: { name } }: JSXElement): string => (name.type === 'JSXIdentifier' ? name.name : '');

function readCode({ source, resources }: ParsedFile, node: Node): UiCode {
  const code = source.slice(startOf(node), endOf(node));
  const isMember = node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.property.type === 'Identifier' && !node.computed;
  for (const { resource, variable, fields } of resources) {
    if (isMember && variable !== undefined && code === `${variable}.${(node.property as { name: string }).name}`) {
      return { code, reads: { identifier: resource, field: (node.property as { name: string }).name } };
    }
    if (node.type === 'Identifier' && fields.has(node.name)) return { code, reads: { identifier: resource, field: fields.get(node.name)! } };
  }
  return { code };
}

/** The value of a literal, or the code of anything else. */
function readValue(file: ParsedFile, node: Node): unknown {
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value;
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'NumericLiteral') return -node.argument.value;
      break;
    case 'ArrayExpression': {
      const items = node.elements.map((item) => (item ? readValue(file, item) : null));
      if (!items.some((item) => typeof item === 'object')) return items;
      break;
    }
    case 'ObjectExpression':
      return Object.fromEntries(node.properties.flatMap((property) => (property.type === 'ObjectProperty' ? [[keyOf(property), readValue(file, property.value)]] : [])));
  }
  return readCode(file, node);
}

/** `t('hud-hp', { hp: hero.hp })` as the message and its values. */
function readMessage(file: ParsedFile, node: Node): Pick<UiPartValues, 'message' | 'with'> | null {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== file.texts) return null;
  const [id, values, ...rest] = node.arguments;
  if (id?.type !== 'StringLiteral' || rest.length > 0 || (values && values.type !== 'ObjectExpression')) return null;
  return { message: id.value, ...(values && { with: readValue(file, values) as UiPartValues['with'] }) };
}

/** `() => call('menu.save', { slot: 1 })` as the procedure and its arguments. */
function readAction(file: ParsedFile, node: Node): UiAction | null {
  if (node.type !== 'ArrowFunctionExpression' || node.params.length > 0) return null;
  const { body } = node;
  if (body.type !== 'CallExpression' || body.callee.type !== 'Identifier' || body.callee.name !== file.call) return null;
  const [proc, args, ...rest] = body.arguments;
  if (proc?.type !== 'StringLiteral' || rest.length > 0 || (args && args.type !== 'ObjectExpression')) return null;
  return { proc: proc.value, ...(args && { args: readValue(file, args) as UiAction['args'] }) };
}

const valueNodeOf = ({ value }: JSXAttribute): Node | null | undefined => (value?.type === 'JSXExpressionContainer' ? value.expression : value);

function listAttributes({ openingElement }: JSXElement): JSXAttribute[] {
  return openingElement.attributes.filter((attribute) => attribute.type === 'JSXAttribute');
}

const findAttribute = (node: JSXElement, name: string): JSXAttribute | undefined => listAttributes(node).find((attribute) => attribute.name.name === name);

/** What a `Text` shows, without the white space that JSX leaves out. */
function listShownNodes({ children }: JSXElement): Node[] {
  return children.filter((child) => (child.type === 'JSXText' ? child.value.trim() !== '' : child.type !== 'JSXExpressionContainer' || child.expression.type !== 'JSXEmptyExpression'));
}

function readShownText(file: ParsedFile, element: JSXElement, type: UiPartType): Pick<UiPartValues, 'text' | 'message' | 'with'> {
  let shown: Node | null | undefined;
  if (type === 'Text') {
    const nodes = listShownNodes(element);
    if (nodes.length > 1) return { text: { code: file.source.slice(startOf(nodes[0]!), endOf(nodes.at(-1)!)).trim(), isMixed: true } };
    const [node] = nodes;
    if (node?.type === 'JSXText') return { text: node.value.trim() };
    shown = node?.type === 'JSXExpressionContainer' ? node.expression : node;
  } else {
    const label = findAttribute(element, 'label');
    shown = label && valueNodeOf(label);
  }
  if (!shown) return {};
  return readMessage(file, shown) ?? { text: readValue(file, shown) as UiPartValues['text'] };
}

/** What a tag stands for: a part of the engine that Studio knows, or a component. */
function readTag({ imports }: ParsedFile, node: JSXElement): { type: UiPartType } | { component: string } {
  const tag = tagOf(node);
  const { imported, from } = imports.get(tag) ?? { imported: tag, from: '' };
  return from === GUI && Object.hasOwn(UI_PARTS, imported) ? { type: imported as UiPartType } : { component: imported };
}

function toPart(file: ParsedFile, { node, made, children }: Element): UiPart {
  const tag = readTag(file, node);
  const { line, column } = node.loc!.start;
  const { id, style, label, onClick, ...values } = Object.fromEntries(
    listAttributes(node).map((attribute) => {
      const value = valueNodeOf(attribute);
      return [String(attribute.name.name), value ? ((attribute.name.name === 'onClick' && readAction(file, value)) || readValue(file, value)) : true];
    }),
  );
  const common = {
    ...(typeof id === 'string' && { id }),
    ...(style !== undefined && !isUiCode(style) && { style: style as UiPart['style'] }),
    ...(children.length > 0 && { children: children.map((child) => toPart(file, child)) }),
    at: `${line}:${column + 1}`,
    ...(made && { made }),
  };
  if ('component' in tag) {
    return { ...tag, props: { ...values, ...(label !== undefined && { label }), ...(onClick !== undefined && { onClick }) }, ...common };
  }
  // A look that a constant gives is no entry of its own.
  const own = Object.fromEntries(Object.entries(values).filter(([name, value]) => !(name.endsWith('Style') && isUiCode(value))));
  return {
    ...tag,
    ...own,
    ...(onClick !== undefined && { onClick: onClick as UiPart['onClick'] }),
    ...('text' in UI_PARTS[tag.type] && readShownText(file, node, tag.type)),
    ...common,
  };
}

/** Reads the first component of a file that returns an element. `null` when there is none, or while the text does not parse. */
export function readUiLayer(source: string): UiLayer | null {
  const file = parseFile(source);
  return file && { id: file.name, root: toPart(file, file.root) };
}

// ---------------------------------------------------------------------------
// Writing code
// ---------------------------------------------------------------------------

const splice = (source: string, start: number, end: number, text: string): string => source.slice(0, start) + text + source.slice(end);
/** Takes away what is between `start` and `end`, with the white space before it. */
const cut = (source: string, start: number, end: number): string => splice(source, source.slice(0, start).trimEnd().length, end, '');
const indentAt = (source: string, at: number): string => /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n', at - 1) + 1))![0];

const isName = (key: string): boolean => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(key);
const quote = (text: string): string => `'${JSON.stringify(text).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
const writeEntry = (key: string, value: unknown): string => `${isName(key) ? key : quote(key)}: ${writeValue(value)}`;

function writeValue(value: unknown): string {
  if (isUiCode(value)) return value.code;
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(writeValue).join(', ')}]`;
  if (typeof value !== 'object' || value === null) return String(value);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return entries.length === 0 ? '{}' : `{ ${entries.map(([key, item]) => writeEntry(key, item)).join(', ')} }`;
}

/** Text that JSX would read in another way goes into an expression. */
const writeAttribute = (name: string, value: unknown): string =>
  value === true ? name : typeof value === 'string' && !/["\n\\{}<>&]/.test(value) ? `${name}="${value}"` : `${name}={${writeValue(value)}}`;
const writeShown = (value: unknown): string =>
  typeof value === 'string' && value !== '' && value === value.trim() && !/[{}<>&\n]/.test(value) ? value : `{${writeValue(value)}}`;

const writeArguments = (first: string, values: object | undefined): string =>
  values && Object.keys(values).length > 0 ? `${quote(first)}, ${writeValue(values)}` : quote(first);

/** Whether `name` stands for something anywhere in the file. */
const isTaken = (body: readonly Statement[], name: string): boolean => {
  const search = (node: Node): boolean => ((node.type === 'Identifier' || node.type === 'JSXIdentifier') && node.name === name) || childNodes(node).some(search);
  return body.some(search);
};

/** Makes sure that `name` of the module `from` can be used, and returns what the file calls it. */
function addImport(source: string, name: string, from: string): { source: string; local: string } {
  const { body, imports } = parseKnown(source);
  for (const [local, known] of imports) if (known.imported === name && known.from === from) return { source, local };
  let local = name;
  for (let n = 2; isTaken(body, local); n += 1) local = `${name}${n}`;
  const specifier = local === name ? name : `${name} as ${local}`;
  const declarations = body.filter((statement): statement is ImportDeclaration => statement.type === 'ImportDeclaration');
  const last = declarations
    .find((declaration) => declaration.source.value === from && declaration.importKind !== 'type' && declaration.specifiers.some(({ type }) => type === 'ImportSpecifier'))
    ?.specifiers.at(-1);
  if (last) return { source: splice(source, endOf(last), endOf(last), `, ${specifier}`), local };
  const line = `import { ${specifier} } from ${quote(from)};\n`;
  const after = declarations.at(-1);
  return { source: after ? splice(source, endOf(after), endOf(after), `\n${line.trimEnd()}`) : `${line}\n${source}`, local };
}

/** Puts `const <name> = <call>;` at the start of the component, and returns the name that it got. */
function addVariable(source: string, name: string, call: string): { source: string; variable: string } {
  const { body: statements, fn } = parseKnown(source);
  let variable = name;
  for (let n = 2; isTaken(statements, variable); n += 1) variable = `${name}${n}`;
  const { body } = fn;
  const outer = indentAt(source, startOf(fn));
  const line = `\n${outer}  const ${variable} = ${call};`;
  if (body.type === 'BlockStatement') return { source: splice(source, startOf(body) + 1, startOf(body) + 1, line), variable };
  // `() => <Box />` gets a body. The brackets around the element are not part of its node.
  const start = source.lastIndexOf('=>', startOf(body)) + 2;
  const end = endOf(fn);
  return { source: splice(source, start, end, ` {${line}\n${outer}  return ${source.slice(start, end).trim()};\n${outer}}`), variable };
}

function addHook(source: string, hook: string, name: string, argument = ''): { source: string; variable: string } {
  const added = addImport(source, hook, GUI);
  return addVariable(added.source, name, `${added.local}(${argument})`);
}

function addSource(source: string, { identifier, from, field }: UiSource): { source: string; code: UiCode } {
  for (const { resource, variable, fields } of parseKnown(source).resources) {
    if (resource !== identifier) continue;
    if (variable !== undefined) return { source, code: { code: `${variable}.${field}` } };
    for (const [local, key] of fields) if (key === field) return { source, code: { code: local } };
  }
  const added = addImport(source, identifier, from);
  const name = identifier.replace(/Resource$/, '');
  const hooked = addHook(added.source, RESOURCE_HOOK, name.charAt(0).toLowerCase() + name.slice(1), added.local);
  return { source: hooked.source, code: { code: `${hooked.variable}.${field}` } };
}

/** Puts the code in place of each `{ source }` in `value`, with the imports and hooks that it needs. */
function resolveSources(source: string, value: unknown): { source: string; value: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || isUiCode(value)) return { source, value };
  const read = (value as { source?: UiSource }).source;
  if (typeof read === 'object') {
    const added = addSource(source, read);
    return { source: added.source, value: added.code };
  }
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) {
    const resolved = resolveSources(source, item);
    source = resolved.source;
    entries.push([key, resolved.value]);
  }
  return { source, value: Object.fromEntries(entries) };
}

type ShownText = Pick<UiPartValues, 'text' | 'message' | 'with'>;

/** The value that shows a text, with the hook that a message needs. `undefined` for none. */
function resolveText(source: string, { text, message, with: values }: ShownText): { source: string; value: unknown } {
  if (message === undefined) return resolveSources(source, text);
  const resolved = resolveSources(source, values);
  const texts = parseKnown(resolved.source).texts;
  const hooked = texts === undefined ? addHook(resolved.source, TEXTS_HOOK, 't') : { source: resolved.source, variable: texts };
  return { source: hooked.source, value: { code: `${hooked.variable}(${writeArguments(message, resolved.value as object | undefined)})` } satisfies UiCode };
}

function resolveAction(source: string, action: UiPartValues['onClick']): { source: string; value: unknown } {
  if (action === undefined || isUiCode(action)) return { source, value: action };
  const resolved = resolveSources(source, action.args);
  const call = parseKnown(resolved.source).call;
  const hooked = call === undefined ? addHook(resolved.source, CALL_HOOK, 'call') : { source: resolved.source, variable: call };
  return { source: hooked.source, value: { code: `() => ${hooked.variable}(${writeArguments(action.proc, resolved.value as object | undefined)})` } satisfies UiCode };
}

/** Takes the imports away that `before` used and `source` does not. */
function dropUnusedImports(source: string, before: string): string {
  const countUses = (text: string): Map<string, number> => {
    const uses = new Map<string, number>();
    const visit = (node: Node): void => {
      if (node.type === 'ImportDeclaration') return;
      if (node.type === 'Identifier' || node.type === 'JSXIdentifier') uses.set(node.name, (uses.get(node.name) ?? 0) + 1);
      childNodes(node).forEach(visit);
    };
    parseKnown(text).body.forEach(visit);
    return uses;
  };
  const [was, is] = [countUses(before), countUses(source)];
  const { body } = parseKnown(source);
  // From the end, so that the places before stay where they are.
  for (const declaration of body.filter((statement) => statement.type === 'ImportDeclaration').reverse()) {
    const kept = declaration.specifiers.filter(({ local }) => !was.has(local.name) || is.has(local.name));
    if (kept.length === declaration.specifiers.length) continue;
    if (kept.length === 0) {
      source = splice(source, startOf(declaration), endOf(declaration) + (source[endOf(declaration)] === '\n' ? 1 : 0), '');
      continue;
    }
    const [first, last] = [declaration.specifiers[0]!, declaration.specifiers.at(-1)!];
    source = splice(source, startOf(first), endOf(last), kept.map((specifier) => source.slice(startOf(specifier), endOf(specifier))).join(', '));
  }
  return source;
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

function findElement({ root }: ParsedFile, path: UiPartPath): Element {
  const element = path.reduce<Element | undefined>((at, index) => at?.children[index], root);
  if (!element) throw new Error('The file has no such part.');
  return element;
}

const elementAt = (source: string, path: UiPartPath): JSXElement => findElement(parseKnown(source), path).node;

function setAttribute(source: string, path: UiPartPath, name: string, value: unknown): string {
  const node = elementAt(source, path);
  const attribute = findAttribute(node, name);
  if (attribute) {
    return value === undefined ? cut(source, startOf(attribute), endOf(attribute)) : splice(source, startOf(attribute), endOf(attribute), writeAttribute(name, value));
  }
  if (value === undefined) return source;
  const { attributes, name: tag } = node.openingElement;
  const last = attributes.at(-1);
  const at = endOf(last ?? tag);
  // One attribute for each line stays so.
  const isTall = last !== undefined && source.slice(startOf(node), startOf(last)).includes('\n');
  return splice(source, at, at, `${isTall ? `\n${indentAt(source, startOf(last))}` : ' '}${writeAttribute(name, value)}`);
}

function setEntry(source: string, object: ObjectExpression, key: string, value: unknown): string {
  const property = object.properties.find((entry): entry is ObjectProperty => entry.type === 'ObjectProperty' && keyOf(entry) === key);
  if (property && value !== undefined) return splice(source, startOf(property.value), endOf(property.value), writeValue(value));
  if (property) {
    const [start, end] = [startOf(property), endOf(property)];
    const comma = /^\s*,/.exec(source.slice(end))?.[0].length ?? 0;
    // The last one takes the comma before it along.
    const before = source.slice(0, start).trimEnd();
    return cut(source, comma === 0 && before.endsWith(',') ? before.length - 1 : start, end + comma);
  }
  if (value === undefined) return source;
  const last = object.properties.at(-1);
  if (!last) return splice(source, startOf(object), endOf(object), `{ ${writeEntry(key, value)} }`);
  const isTall = source.slice(startOf(object), startOf(last)).includes('\n');
  return splice(source, endOf(last), endOf(last), `,${isTall ? `\n${indentAt(source, startOf(last))}` : ' '}${writeEntry(key, value)}`);
}

/** Sets one entry of a style. One that comes from a constant is spread, so that the constant stays as it is for the others. */
function setStyle(source: string, path: UiPartPath, name: string, key: string, value: unknown): string {
  const attribute = findAttribute(elementAt(source, path), name);
  const expression = attribute && valueNodeOf(attribute);
  if (!expression) return value === undefined ? source : setAttribute(source, path, name, { [key]: value });
  if (expression.type !== 'ObjectExpression') {
    if (value === undefined) return source;
    const [start, end] = [startOf(expression), endOf(expression)];
    return splice(source, start, end, `{ ...${source.slice(start, end)}, ${writeEntry(key, value)} }`);
  }
  const changed = setEntry(source, expression, key, value);
  const left = valueNodeOf(findAttribute(elementAt(changed, path), name)!) as ObjectExpression;
  return left.properties.length === 0 ? setAttribute(changed, path, name, undefined) : changed;
}

function setShown(source: string, path: UiPartPath, type: UiPartType, value: unknown): string {
  if (type !== 'Text') return setAttribute(source, path, 'label', value);
  const node = elementAt(source, path);
  const text = value === undefined ? '' : writeShown(value);
  const shown = listShownNodes(node);
  if (shown.length > 0) {
    const [start, end] = [startOf(shown[0]!), endOf(shown.at(-1)!)];
    const old = source.slice(start, end);
    return splice(source, start + (old.length - old.trimStart().length), end - (old.length - old.trimEnd().length), text);
  }
  if (value === undefined) return source;
  if (node.closingElement) return splice(source, endOf(node.openingElement), startOf(node.closingElement), text);
  return `${source.slice(0, endOf(node) - 2).trimEnd()}>${text}</${tagOf(node)}>${source.slice(endOf(node))}`;
}

/** `value` with `next` at `keys`. A mapping that is left empty goes too. */
function withValue(value: unknown, keys: readonly string[], next: unknown): unknown {
  const [key, ...inner] = keys;
  if (key === undefined) return next;
  const changed = { ...(value as Record<string, unknown>), [key]: withValue((value as Record<string, unknown> | undefined)?.[key], inner, next) };
  if (changed[key] === undefined) delete changed[key];
  return Object.keys(changed).length > 0 ? changed : undefined;
}

const TEXT_KEYS = ['text', 'message', 'with'];

/**
 * Sets values of the part at `path`, each by the keys that lead to it, such as `['style', 'gap']`. `undefined` removes one.
 * Adds the imports and hooks that the values need.
 */
export function setUiPartValues(source: string, path: UiPartPath, changes: readonly (readonly [keys: readonly string[], value: unknown])[]): string {
  let text = source;
  const file = parseKnown(source);
  const part = toPart(file, findElement(file, path));
  const isText = part.type !== undefined && 'text' in UI_PARTS[part.type];
  // These three are one place in the code, so they change at once.
  const textChanges = isText ? changes.filter(([keys]) => TEXT_KEYS.includes(keys[0]!)) : [];
  if (textChanges.length > 0) {
    const shown = textChanges.reduce<unknown>((value, [keys, next]) => withValue(value, keys, next), { text: part.text, message: part.message, with: part.with });
    const resolved = resolveText(text, (shown ?? {}) as ShownText);
    text = setShown(resolved.source, path, part.type!, resolved.value);
  }
  for (const [keys, next] of changes) {
    const [key, entry] = keys as [string, string | undefined];
    if (isText && TEXT_KEYS.includes(key)) continue;
    if (key === 'onClick' && part.type !== undefined) {
      const resolved = resolveAction(text, withValue(isUiCode(part.onClick) ? undefined : part.onClick, keys.slice(1), next) as UiPartValues['onClick']);
      text = setAttribute(resolved.source, path, key, resolved.value);
      continue;
    }
    const resolved = resolveSources(text, next);
    if (key !== 'props' && entry !== undefined) text = setStyle(resolved.source, path, key, entry, resolved.value);
    else text = setAttribute(resolved.source, path, key === 'props' ? entry! : key, resolved.value);
  }
  return dropUnusedImports(text, source);
}

/** Puts an element in front of the child at `index` of the element at `parent`, or after the last one. */
function insertElement(source: string, parent: UiPartPath, index: number, element: string): string {
  const { node, children } = findElement(parseKnown(source), parent);
  const next = children[index];
  if (next) {
    // What an expression makes is passed as a whole.
    const owner = node.children.find((child) => startOf(child) <= startOf(next.node) && endOf(child) >= endOf(next.node))!;
    return splice(source, startOf(owner), startOf(owner), `${element}\n${indentAt(source, startOf(owner))}`);
  }
  const outer = indentAt(source, startOf(node));
  const added = `\n${outer}  ${element}`;
  if (!node.closingElement) return `${source.slice(0, endOf(node) - 2).trimEnd()}>${added}\n${outer}</${tagOf(node)}>${source.slice(endOf(node))}`;
  const last = node.children.findLast((child) => child.type !== 'JSXText' || child.value.trim() !== '');
  const end = startOf(node.closingElement);
  const at = last ? endOf(last) : endOf(node.openingElement);
  return splice(source, at, end, source.slice(at, end).includes('\n') && last ? `${added}${source.slice(at, end)}` : `${added}\n${outer}`);
}

/** Adds a part into the container at `parent`, before the child that is at `index` now. */
export function insertUiPart(source: string, parent: UiPartPath, index: number, { type, component, from, props, text, message, with: values, onClick, ...rest }: NewUiPart): string {
  const module = type === undefined ? from : GUI;
  const name = type ?? component!;
  const added = module === undefined ? { source, local: name } : addImport(source, name, module);
  const shown = resolveText(added.source, { text, message, with: values });
  const action = resolveAction(shown.source, onClick);
  const { id, ...others } = rest;
  const attributes = Object.entries({ id, ...(type !== 'Text' && { label: shown.value }), ...props, ...others, onClick: action.value })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${writeAttribute(key, value)}`)
    .join('');
  const tag = `${added.local}${attributes}`;
  return insertElement(action.source, parent, index, type === 'Text' && shown.value !== undefined ? `<${tag}>${writeShown(shown.value)}</${added.local}>` : `<${tag} />`);
}

/** The element at `path`, which stands in the code by itself. */
function findPlain(source: string, path: UiPartPath): JSXElement {
  const { node, made } = findElement(parseKnown(source), path);
  if (made || path.length === 0) throw new Error('Only the code can take this part away.');
  return node;
}

export function removeUiPart(source: string, path: UiPartPath): string {
  const node = findPlain(source, path);
  return dropUnusedImports(cut(source, startOf(node), endOf(node)), source);
}

/** The text of the element `node`, as it is with the indent of another place. */
const copyText = (source: string, node: JSXElement, indent: string): string =>
  source.slice(startOf(node), endOf(node)).replaceAll(`\n${indentAt(source, startOf(node))}`, `\n${indent}`);

/** Copies the part right after itself. `renameId` gives the copies ids of their own. */
export function duplicateUiPart(source: string, path: UiPartPath, renameId: (id: string) => string): string {
  const node = findPlain(source, path);
  const ids: { start: number; end: number; id: string }[] = [];
  const visit = (at: Node): void => {
    if (at.type === 'JSXAttribute' && at.name.name === 'id' && at.value?.type === 'StringLiteral') ids.push({ start: startOf(at.value), end: endOf(at.value), id: at.value.value });
    childNodes(at).forEach(visit);
  };
  visit(node);
  const indent = indentAt(source, startOf(node));
  const renamed = ids.map(({ start, end, id }) => ({ start, end, text: `"${renameId(id)}"` }));
  const copy = renamed.reduceRight((text, { start, end, text: id }) => splice(text, start - startOf(node), end - startOf(node), id), source.slice(startOf(node), endOf(node)));
  return splice(source, endOf(node), endOf(node), `\n${indent}${copy}`);
}

/** Moves the part at `path` into the container at `parent`, before the child that is at `index` now, with the code in it. */
export function moveUiPart(source: string, path: UiPartPath, parent: UiPartPath, index: number): MovedUiPart {
  const node = findPlain(source, path);
  // It holds the place while the paths and positions around it change.
  const mark = '<PeriBerriMovedPart />';
  const marked = insertElement(source, parent, index, mark);
  const shift = marked.indexOf(mark) < startOf(node) ? marked.length - source.length : 0;
  const without = cut(marked, startOf(node) + shift, endOf(node) + shift);
  const at = without.indexOf(mark);
  const text = splice(without, at, at + mark.length, copyText(source, node, indentAt(without, at)));
  const search = (element: Element, here: UiPartPath): UiPartPath | null =>
    startOf(element.node) === at ? here : (element.children.map((child, i) => search(child, [...here, i])).find((found) => found !== null) ?? null);
  return { text, path: search(parseKnown(text).root, []) ?? path };
}

/** The text of the file for a new layer. */
export function createUiLayerFile(name: string, id: string): string {
  return `import { Col } from '${GUI}';

export function ${name}() {
  return <Col id="${id}" style={{ position: 'absolute', left: 24, top: 24, gap: 8 }} />;
}
`;
}

/** Whether `code` can stand where a value does. */
export function isExpression(code: string): boolean {
  try {
    parseExpression(code, { plugins: ['typescript', 'jsx'] });
    return true;
  } catch {
    return false;
  }
}

/** The names that one part gives, and that the project may not have. */
export interface MissingUiReference {
  readonly at: string;
  readonly kind: 'procedure' | 'message';
  readonly name: string;
  /** For a message, the languages without it. */
  readonly locales?: readonly string[];
}

/** Finds the texts and procedures that the parts name and the project does not have. */
export function findMissingUiReferences(
  layer: UiLayer,
  { procedures, messages }: { readonly procedures: ReadonlySet<string>; readonly messages: ReadonlyMap<string, ReadonlySet<string>> },
): MissingUiReference[] {
  const missing: MissingUiReference[] = [];
  eachUiPart(layer, ({ at, message, onClick }) => {
    if (onClick && 'proc' in onClick && !procedures.has(onClick.proc)) missing.push({ at, kind: 'procedure', name: onClick.proc });
    if (message === undefined) return;
    const locales = [...messages].filter(([, ids]) => !ids.has(message)).map(([locale]) => locale);
    if (locales.length > 0) missing.push({ at, kind: 'message', name: message, locales });
  });
  return missing;
}
