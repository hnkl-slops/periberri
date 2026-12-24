import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const { stageNativeProject } = (await import(new URL('./stageNativeProject.mjs', import.meta.url).href)) as {
  stageNativeProject: (projectDir: string, target: string, pakSource: string) => Promise<{ entry: string; perry: string | null }>;
};

let dir: string;
const stageWith = async (settings: string, target = 'macos') => {
  fs.writeFileSync(path.join(dir, 'periberri.yaml'), `name: shape\nentryScript: src/main.ts\n${settings}`);
  return fs.readFileSync((await stageNativeProject(dir, target, 'beside')).entry, 'utf8');
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), 'periberri-stage-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/main.ts'), "import { defineGame } from '@periberri/core';\nexport default defineGame({});\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('opens the window in the shape that periberri.yaml names, and fills it without one', async () => {
  const fixed = await stageWith('display:\n  desktop:\n    aspectRatio: "9:16"\n    letterboxColor: "#101820"\n');
  expect(fixed).toContain('  aspectRatio: 0.5625,\n  letterboxColor: 0x101820,\n');
  expect(await stageWith('')).toContain('  aspectRatio: 0,\n  letterboxColor: 0x000000,\n');
});

it('saves a Linux game where the XDG Base Directory Specification says', async () => {
  const main = await stageWith('bundle:\n  identifier: com.example.demo\n', 'linux');
  const saveDir = /saveDir: (.*),/.exec(main)![1];
  const resolve = (env: Record<string, string>) =>
    new Function('path', 'os', 'process', `return ${saveDir}`)(path, { homedir }, { env }) as string;
  expect(resolve({ XDG_DATA_HOME: '/data' })).toBe('/data/com.example.demo/saves');
  expect(resolve({ XDG_DATA_HOME: '' })).toBe(path.join(homedir(), '.local/share/com.example.demo/saves'));
  expect(resolve({})).toBe(path.join(homedir(), '.local/share/com.example.demo/saves'));
});

it('refuses a target that no crate is linked for', async () => {
  await expect(stageWith('', 'android')).rejects.toThrow('not "android"');
});

it('keeps the names of the types that a component file exports', async () => {
  fs.writeFileSync(path.join(dir, 'src/Panel.tsx'), 'export interface PanelProps {\n  title: string;\n}\nexport const Panel = (props: PanelProps) => <group>{props.title}</group>;\n');
  await stageWith('');
  expect(fs.readFileSync(path.join(dir, '.periberri/native-build/project/src/Panel.tsx'), 'utf8')).toContain('export type PanelProps = any;');
});

it('names the compiler of the project, and none without a setting', async () => {
  const perry = path.join(dir, process.platform === 'win32' ? 'perry.exe' : 'perry');
  fs.writeFileSync(perry, '');
  await stageWith('');
  expect((await stageNativeProject(dir, 'macos', 'beside')).perry).toBeNull();
  await stageWith('build:\n  perryDir: .\n');
  expect((await stageNativeProject(dir, 'macos', 'beside')).perry).toBe(perry);
});
