import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { decodeProjectManifest } from './manifest.ts';
import { resolvePerry } from './perryDir.ts';

const PROGRAM = process.platform === 'win32' ? 'perry.exe' : 'perry';

let dir: string;
const resolve = (perryDir?: string) => resolvePerry(path.join(dir, 'game'), decodeProjectManifest({ build: { perryDir } }));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), 'periberri-perry-'));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.writeFileSync(path.join(dir, 'tools', PROGRAM), '');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('leaves the choice to the Studio unless the manifest names a folder', () => {
  expect(resolve()).toBeNull();
  expect(resolve('')).toBeNull();
});

it('finds Perry from the project, from the home folder and by an absolute path', () => {
  const perry = path.join(dir, 'tools', PROGRAM);
  expect(resolve('../tools')).toBe(perry);
  expect(resolve(path.join(dir, 'tools'))).toBe(perry);
  expect(resolve(`~/${path.relative(homedir(), path.join(dir, 'tools'))}`)).toBe(perry);
});

it('refuses a folder without Perry', () => {
  expect(() => resolve('../elsewhere')).toThrow('build.perryDir');
});
