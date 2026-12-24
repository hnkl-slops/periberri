/**
 * Renames what a source file imports from `@periberri/fetch`, such as `Headers` to `FetchHeaders`, in the copy for Perry.
 *
 * Perry 0.5.1665 goes by the name of a type. It calls its own `Headers`, `Request` and `Response` for a parameter of a
 * type with that name, although the file imports other classes. Those return `null` or throw.
 */

const PACKAGE = '@periberri/fetch';

/**
 * Returns `source` with the names changed, and only the names: strings, comments and properties stay. `parseSync` is the
 * one of Vite.
 */
export function renameFetchImports(source, file, parseSync) {
  if (!source.includes(PACKAGE)) return source;
  const { program } = parseSync(file, source);
  const newNames = new Map();
  const edits = [];
  const replaceName = (identifier, text) =>
    edits.push({ start: identifier.start, end: identifier.start + identifier.name.length, text });

  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== PACKAGE) continue;
    for (const { type, imported, local } of statement.specifiers) {
      if (type !== 'ImportSpecifier' || imported.name !== local.name) continue;
      newNames.set(local.name, `Fetch${local.name}`);
      replaceName(local, `${local.name} as Fetch${local.name}`);
    }
  }
  if (newNames.size === 0) return source;

  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node?.type !== 'string' || node.type === 'ImportDeclaration') return;
    if (node.type === 'Identifier' && newNames.has(node.name)) replaceName(node, newNames.get(node.name));
    if (node.type === 'ExportSpecifier') {
      const newName = newNames.get(node.local.name);
      if (newName) replaceName(node.local, node.local.start === node.exported.start ? `${newName} as ${node.local.name}` : newName);
      return;
    }
    if (node.type === 'ExportNamedDeclaration' && node.source) return;
    if (node.type === 'Property' && node.shorthand) {
      const newName = newNames.get(node.key.name);
      if (newName) replaceName(node.key, `${node.key.name}: ${newName}`);
      // The value of `{ a = b }` in a pattern has the default next to the name.
      visit(node.value.right);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      const isPropertyName =
        ((key === 'key' || key === 'property') && !node.computed) || (node.type === 'TSQualifiedName' && key === 'right');
      if (!isPropertyName) visit(child);
    }
  };
  visit(program.body);

  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((text, { start, end, text: name }) => text.slice(0, start) + name + text.slice(end), source);
}
