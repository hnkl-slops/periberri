import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AssetKind, buildPak, deriveBuildKey } from '@periberri/asset';
import { afterEach, beforeEach, expect, it } from 'vitest';

const { pakKeyStatements } = (await import(new URL('./pakKey.mjs', import.meta.url).href)) as {
  pakKeyStatements: (projectDir: string) => { imports: string; apply: string };
};

let dir: string;
const pack = (key?: Uint8Array) =>
  fs.writeFileSync(path.join(dir, 'dist/boot.pak'), buildPak([{ logicalPath: 'a', kind: AssetKind.Raw, data: new Uint8Array([1]) }], { key }));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), 'periberri-key-'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'periberri.yaml'), 'encryption:\n  enabled: true\n  keyHex: secret\n');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('gives a release the key of its packs, and nothing when they are not encrypted', () => {
  pack(deriveBuildKey('secret'));
  expect(pakKeyStatements(dir).apply).toContain(JSON.stringify([...deriveBuildKey('secret')]));
  pack();
  expect(pakKeyStatements(dir)).toEqual({ imports: '', apply: '' });
});

it('refuses packs that the game could not open', () => {
  pack(deriveBuildKey('an older key'));
  expect(() => pakKeyStatements(dir)).toThrow('another key');
});
