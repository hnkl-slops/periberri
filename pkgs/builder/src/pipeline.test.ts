import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parsePipeline, runPipeline } from './pipeline.ts';

let projectDir: string;
const write = (file: string, content: string): void => {
  const full = path.join(projectDir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};
const readText = (file: string): string => fs.readFileSync(path.join(projectDir, file), 'utf8');

/** Joins its inputs into its first output, and names itself in front. */
const joinModule = (name: string): string => `
import fs from 'node:fs';
import path from 'node:path';
export default ({ inputs, outputs }: { inputs: string[]; outputs: string[] }): void => {
  fs.mkdirSync(path.dirname(outputs[0]!), { recursive: true });
  fs.writeFileSync(outputs[0]!, '${name}:' + inputs.map((file) => fs.readFileSync(file, 'utf8')).join('+'));
};
`;

const PIPELINE = {
  second: { run: 'tools/second.ts', inputs: ['build/a.txt'], outputs: ['assets/b.txt'], dependsOn: ['first'] },
  first: { run: 'tools/first.ts', inputs: ['source/*.txt'], outputs: ['build/a.txt'] },
};
const run = (pipeline: unknown = PIPELINE): string[] => runPipeline(projectDir, pipeline, path.join(projectDir, 'cache'));

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'periberri-pipeline-'));
  write('tools/first.ts', joinModule('first'));
  write('tools/second.ts', joinModule('second'));
  write('source/x.txt', 'x');
  write('source/y.txt', 'y');
});
afterEach(() => fs.rmSync(projectDir, { recursive: true }));

describe('runPipeline', () => {
  it('runs a step after the ones it depends on, and nothing twice', () => {
    expect(run()).toEqual(['first', 'second']);
    expect(readText('assets/b.txt')).toBe('second:first:x+y');
    expect(run()).toEqual([]);
  });

  it('runs again what a change reaches', () => {
    run();
    write('tools/second.ts', joinModule('third'));
    expect(run()).toEqual(['second']);
    write('source/z.txt', 'z');
    expect(run()).toEqual(['first', 'second']);
    expect(readText('assets/b.txt')).toBe('third:first:x+y+z');
  });

  it('restores outputs from the cache in a checkout that has none, and keeps nothing older there', () => {
    run();
    write('source/x.txt', 'changed');
    run();
    expect(fs.readdirSync(path.join(projectDir, 'cache'))).toHaveLength(2);
    for (const file of ['build', 'assets', 'periberri.lock.yaml']) fs.rmSync(path.join(projectDir, file), { recursive: true });
    expect(run()).toEqual([]);
    expect(readText('assets/b.txt')).toBe('second:first:changed+y');
  });

  it('lets a step outside the repository import the packages of the engine', () => {
    write(
      'tools/first.ts',
      `import fs from 'node:fs';
import { MANIFEST_FILE } from '@periberri/builder';
export default ({ outputs }: { outputs: string[] }): void => fs.writeFileSync(outputs[0]!, MANIFEST_FILE);`,
    );
    run({ first: { ...PIPELINE.first, outputs: ['a.txt'] } });
    expect(readText('a.txt')).toBe('periberri.yaml');
  });

  it('stops at a step that fails, and runs it again the next time', () => {
    write('tools/first.ts', 'export default () => process.exit(3);');
    expect(() => run()).toThrow('"first" failed');
    expect(fs.existsSync(path.join(projectDir, 'assets/b.txt'))).toBe(false);
    write('tools/first.ts', joinModule('first'));
    expect(run()).toEqual(['first', 'second']);
  });

  it('reports a step that does not write its outputs or has no inputs to read', () => {
    write('tools/first.ts', 'export default () => {};');
    expect(() => run()).toThrow('did not write build/a.txt');
    expect(() => run({ first: { ...PIPELINE.first, inputs: ['none/*'] } })).toThrow('nothing matches none/*');
  });
});

describe('parsePipeline', () => {
  it('rejects steps that cannot run', () => {
    const step = { run: 'a.ts', outputs: ['a'] };
    expect(() => parsePipeline({ a: { ...step, dependsOn: ['b'] } })).toThrow('"b", which is not a step');
    expect(() => parsePipeline({ a: { ...step, dependsOn: ['b'] }, b: { ...step, dependsOn: ['a'] } })).toThrow('a -> b -> a');
    expect(() => parsePipeline({ a: { ...step, input: ['x'] } })).toThrow('no field "input"');
    expect(() => parsePipeline({ a: { run: 'a.ts' } })).toThrow('outputs');
  });
});
