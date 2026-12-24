import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const websiteDir = fileURLToPath(new URL('.', import.meta.url));
const pkgsDir = resolve(websiteDir, '..');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: '@periberri/app',
        replacement: resolve(pkgsDir, 'app/src/embed.tsx'),
      },
      {
        find: '@periberri/dialogue/lsp',
        replacement: resolve(pkgsDir, 'dialogue/src/lsp/index.ts'),
      },
      {
        find: '@periberri/hal/web',
        replacement: resolve(pkgsDir, 'hal/src/web/index.ts'),
      },
      {
        find: '@periberri/hal/native',
        replacement: resolve(pkgsDir, 'hal/src/native/index.ts'),
      },
      {
        find: /^@periberri\/core\/([a-z0-9-]+)$/,
        replacement: resolve(pkgsDir, 'core/src/$1.ts'),
      },
      {
        find: /^@periberri\/([a-z0-9-]+)$/,
        replacement: resolve(pkgsDir, '$1/src/index.ts'),
      },
    ],
  },
  optimizeDeps: {
    // The embedded Studio imports loro-crdt, which breaks when pre-bundled. See pkgs/app/vite.config.ts.
    exclude: ['loro-crdt'],
  },
  server: {
    port: 5174,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
