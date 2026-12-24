import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgsDir = fileURLToPath(new URL('../..', import.meta.url));

/** Where Vitest finds the sources of `@periberri/*`. */
export const ENGINE_ALIASES = [
  { find: '@periberri/dialogue/lsp', replacement: path.join(pkgsDir, 'dialogue/src/lsp/index.ts') },
  { find: '@periberri/gui/jsx-runtime', replacement: path.join(pkgsDir, 'gui/src/jsx-runtime.ts') },
  { find: '@periberri/gui/jsx-dev-runtime', replacement: path.join(pkgsDir, 'gui/src/jsx-runtime.ts') },
  { find: '@periberri/hal/web', replacement: path.join(pkgsDir, 'hal/src/web/index.ts') },
  { find: '@periberri/hal/native', replacement: path.join(pkgsDir, 'hal/src/native/index.ts') },
  { find: /^@periberri\/(core|builder)\/([a-zA-Z0-9-]+)$/, replacement: path.join(pkgsDir, '$1/src/$2.ts') },
  { find: /^@periberri\/([a-z0-9-]+)$/, replacement: path.join(pkgsDir, '$1/src/index.ts') },
];
