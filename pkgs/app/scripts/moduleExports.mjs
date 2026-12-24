/** Lists what a module exports, for code that stands in for it in another bundle. */

import { eachDeclaredName } from './checkGameGlobals.mjs';

/** Declarations that are gone when the code runs. */
const TYPE_DECLARATIONS = new Set(['TSInterfaceDeclaration', 'TSTypeAliasDeclaration']);

const nameOf = (node) => node.name ?? node.value;

/**
 * The names that the module at `file` exports besides types, with those it passes on with `export *`. `resolve` returns
 * the path of a module that `file` names, and `readFile` the text of a path.
 */
export function listModuleExports(file, { parseSync, resolve, readFile }, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const names = new Set();
  for (const node of parseSync(file, readFile(file)).program.body) {
    if (node.exportKind === 'type') continue;
    if (node.type === 'ExportDefaultDeclaration') names.add('default');
    if (node.type === 'ExportAllDeclaration') {
      if (node.exported) names.add(nameOf(node.exported));
      else {
        const passedOn = listModuleExports(resolve(node.source.value, file), { parseSync, resolve, readFile }, seen);
        for (const name of passedOn) if (name !== 'default') names.add(name);
      }
    }
    if (node.type !== 'ExportNamedDeclaration') continue;
    for (const { exported, exportKind } of node.specifiers) if (exportKind !== 'type') names.add(nameOf(exported));
    const { declaration } = node;
    if (!declaration || declaration.declare || TYPE_DECLARATIONS.has(declaration.type)) continue;
    if (declaration.type === 'VariableDeclaration') declaration.declarations.forEach(({ id }) => eachDeclaredName(id, (name) => names.add(name)));
    else names.add(declaration.id.name);
  }
  return [...names].sort();
}
