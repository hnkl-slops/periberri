import type { MonacoExtraLibEntry } from './setupMonacoTypeScript.ts';

const RAW_TYPES = import.meta.glob(
  [
    '../../node_modules/vitest/dist/{index,runners}.d.ts',
    '../../node_modules/vitest/dist/chunks/*.d.ts',
    '../../node_modules/@vitest/{expect,mocker,runner,spy,utils}/dist/*.d.ts',
    '../../node_modules/@types/chai/*.d.ts',
    '../../node_modules/expect-type/dist/*.d.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

/** The types that `import { expect, test } from 'vitest'` needs in the tests of a project. */
export const VITEST_TYPES: readonly MonacoExtraLibEntry[] = Object.entries(RAW_TYPES).map(([path, content]) => ({
  filePath: path.replace('../../', 'file:///'),
  content,
}));
