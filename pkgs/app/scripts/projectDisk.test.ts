import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readProjectDisk, watchProjectDisk } from './projectDisk.ts';

let dir: string;
const write = (file: string, content: string | Uint8Array) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'periberri-disk-')));
  for (const file of ['periberri.yaml', 'src/main.ts', 'content/main/assets/audio/a.wav', 'dist/meta.json', '.periberri/assets.gen.ts', 'notes.txt']) {
    write(file, 'x');
  }
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the project folder a browser Studio reads', () => {
  it('has the text files and the stamps of the assets, without what builds write', () => {
    // The first two of the three bytes of a character, as in a file that is still being written.
    write('half.pbtalk', new Uint8Array([0xe3, 0x81]));
    write('LICENSE', 'x');
    write('level.bin', new Uint8Array([1, 0, 2]));
    write('hero.png', 'x');
    write('long.log', 'x'.repeat(1024 * 1024 + 1));
    const before = readProjectDisk(dir);
    expect(before.files.map((file) => file.path).toSorted()).toEqual(['LICENSE', 'notes.txt', 'periberri.yaml', 'src/main.ts']);
    expect(before.unreadable).toEqual(['half.pbtalk']);
    expect(Object.keys(before.assets)).toEqual(['content/main/assets/audio/a.wav']);
    write('content/main/assets/audio/a.wav', 'longer');
    expect(readProjectDisk(dir).assets).not.toEqual(before.assets);
  });

  it('tells a burst of changes once, and nothing about builds or after it stopped', async () => {
    const onChange = vi.fn();
    const stop = watchProjectDisk(dir, onChange);
    // The folder's own creation may still be reported.
    await sleep(700);
    onChange.mockClear();

    write('dist/boot.pak', 'pak');
    write('.periberri/assets.gen.ts', 'gen');
    await sleep(700);
    expect(onChange).not.toHaveBeenCalled();

    for (let index = 0; index < 50; index += 1) write(`src/file${index}.ts`, 'x');
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), 5000);
    await sleep(700);
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    write('src/late.ts', 'x');
    await sleep(700);
    expect(onChange).toHaveBeenCalledTimes(1);
  }, 15_000);
});
