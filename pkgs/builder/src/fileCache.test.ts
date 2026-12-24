import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileCache } from './fileCache.ts';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'periberri-file-cache-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('FileCache', () => {
  const run = (contents: Record<string, string>) => {
    const read = vi.fn((content: string) => content.length);
    const cache = new FileCache<number>(path.join(tmp, 'cache/lengths.json'), [path.join(tmp, 'code.ts')]);
    const results = Object.entries(contents).map(([key, content]) => cache.get(key, content, () => read(content)));
    cache.save();
    return { results, readCount: read.mock.calls.length };
  };

  it('reads only the files that changed since the last run', () => {
    expect(run({ a: 'one', b: 'three' })).toEqual({ results: [3, 5], readCount: 2 });
    expect(run({ a: 'one', b: 'three' })).toEqual({ results: [3, 5], readCount: 0 });
    expect(run({ a: 'one', b: 'four' })).toEqual({ results: [3, 4], readCount: 1 });
  });

  it('reads everything again after the code that reads has changed, or when its file is damaged', () => {
    run({ a: 'one' });
    fs.writeFileSync(path.join(tmp, 'code.ts'), 'new');
    expect(run({ a: 'one' }).readCount).toBe(1);
    fs.writeFileSync(path.join(tmp, 'cache/lengths.json'), '{');
    expect(run({ a: 'one' }).readCount).toBe(1);
  });

  it('forgets files that are gone', () => {
    run({ a: 'one', b: 'two' });
    run({ a: 'one' });
    expect(run({ a: 'one', b: 'two' }).readCount).toBe(1);
  });
});
