import { configDefaults, defineConfig } from 'vitest/config';
import { ENGINE_ALIASES } from './pkgs/app/scripts/engineAliases.ts';

export default defineConfig({
  resolve: {
    alias: ENGINE_ALIASES,
  },
  test: {
    include: ['pkgs/**/*.test.{ts,tsx}', 'examples/**/*.test.{ts,tsx}'],
    // `.periberri/` holds generated copies of a project, such as the staged native build, whose tests are stale.
    exclude: [...configDefaults.exclude, '**/.periberri/**'],
    environment: 'node',
  },
});
