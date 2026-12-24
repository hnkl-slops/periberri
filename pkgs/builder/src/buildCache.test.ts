import path from 'node:path';
import { expect, it } from 'vitest';
import { resolveBuildCacheDir } from './buildCache.ts';
import { decodeProjectManifest } from './manifest.ts';

const projectDir = path.resolve('/games/demo');
const resolve = (cacheDir?: string) => resolveBuildCacheDir(projectDir, decodeProjectManifest({ build: { cacheDir } }));

it('keeps the build cache in .periberri/ unless the manifest names another place', () => {
  expect(resolve()).toBe(path.join(projectDir, '.periberri/cache'));
  expect(resolve('../cache')).toBe(path.resolve('/games/cache'));
});

it('refuses a build cache among the sources', () => {
  for (const cacheDir of ['cache', 'content/cache', '.']) expect(() => resolve(cacheDir)).toThrow('build.cacheDir');
});
