/** Reads the imports of a module, for tools that link it in another way. */

import { parse } from '@babel/parser';

export interface ModuleImport {
  readonly start: number;
  readonly end: number;
  readonly from: string;
  /** Whether it names only types, so that nothing is left of it when the module runs. */
  readonly isType: boolean;
  /** The variable that holds the whole module, as in `import * as sizes`. */
  readonly namespace: string | undefined;
  /** What is taken from the module, by the variable that holds it. */
  readonly names: readonly { readonly imported: string; readonly local: string }[];
}

/** Lists the imports at the top of a TypeScript or JavaScript module. Throws for a text that does not parse. */
export function listModuleImports(source: string): ModuleImport[] {
  return parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program.body.flatMap((statement) => {
    if (statement.type !== 'ImportDeclaration') return [];
    const { specifiers } = statement;
    return [
      {
        start: statement.start!,
        end: statement.end!,
        from: statement.source.value,
        isType: statement.importKind === 'type',
        namespace: specifiers.find(({ type }) => type === 'ImportNamespaceSpecifier')?.local.name,
        names: specifiers.flatMap((specifier) => {
          if (specifier.type === 'ImportNamespaceSpecifier') return [];
          if (specifier.type === 'ImportDefaultSpecifier') return [{ imported: 'default', local: specifier.local.name }];
          const { imported, local } = specifier;
          return [{ imported: imported.type === 'Identifier' ? imported.name : imported.value, local: local.name }];
        }),
      },
    ];
  });
}
