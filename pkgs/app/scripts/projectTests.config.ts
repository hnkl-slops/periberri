/**
 * The Vitest configuration the Studio runs the tests of a project with. The project itself needs neither
 * `node_modules/` nor a configuration of its own.
 *
 * Usage: node node_modules/vitest/vitest.mjs run --root <projectDir> --config pkgs/app/scripts/projectTests.config.ts
 *
 * `PERIBERRI_TEST_PATH` limits the run to one file or folder, given by its path in the project. The filters on the
 * command line of Vitest match any path that contains them, so they would run other folders too.
 *
 * With `PERIBERRI_TEST_REPORT` set, the result of each test file is written to that file, one line each, as
 * `passed src/drive.test.ts` or `failed src/drive.test.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import type { Reporter } from 'vitest/node';
import { decodeProjectManifest, MANIFEST_FILE, parseManifestYaml } from '../../builder/src/manifest.ts';
import { findUsedUiComponents, readProjectScenes, uiComponentStatements } from '../../builder/src/projectScenes.ts';
import { ENGINE_ALIASES } from './engineAliases.ts';

const TEST_FILES = '**/*.test.{ts,tsx}';

const testPath = process.env.PERIBERRI_TEST_PATH?.replace(/[()[\]{}!*?@+\\]/g, '\\$&');
const reportFile = process.env.PERIBERRI_TEST_REPORT;

const fileReporter: Reporter = {
  onTestRunEnd(modules) {
    const lines = modules.map((module) => `${module.state()} ${module.relativeModuleId}\n`);
    fs.writeFileSync(reportFile!, lines.join(''));
  },
};

const UI_COMPONENTS_ID = 'virtual:periberri-ui-components';

/** The components in JSX that the scenes of the project list, as its start code gives them to the GUI. */
function readUiComponents(projectDir: string): string {
  try {
    const manifest = decodeProjectManifest(parseManifestYaml(fs.readFileSync(path.join(projectDir, MANIFEST_FILE), 'utf8')));
    const used = findUsedUiComponents(projectDir, readProjectScenes(projectDir, manifest.entryScene));
    const { imports, apply } = uiComponentStatements(used, (file) => path.join(projectDir, file));
    return `${imports}${apply}`;
  } catch {
    // The tests that load the project tell what is wrong with it.
    return '';
  }
}

export default defineConfig(() => ({
  plugins: [
    {
      name: 'periberri-ui-components',
      resolveId: (id) => (id === UI_COMPONENTS_ID ? `\0${id}` : null),
      load(id) {
        return id === `\0${UI_COMPONENTS_ID}` ? readUiComponents(this.environment.config.root) : null;
      },
    },
  ],
  // Vite otherwise makes a `node_modules/` in the project for it.
  cacheDir: '.periberri/vitest',
  oxc: { jsx: { runtime: 'automatic', importSource: '@periberri/gui' } },
  resolve: { alias: ENGINE_ALIASES },
  test: {
    include: testPath ? [testPath, `${testPath}/${TEST_FILES}`] : [TEST_FILES],
    exclude: [...configDefaults.exclude, '**/dist/**', '**/.periberri/**'],
    environment: 'node',
    setupFiles: [fileURLToPath(new URL('./projectTestSetup.ts', import.meta.url))],
    reporters: reportFile ? ['default', fileReporter] : ['default'],
  },
}));
