import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildProjectDir } from './buildProjectDir.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');

let projectDir: string;
beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'periberri-scenes-'));
});
afterEach(() => fs.rmSync(projectDir, { recursive: true, force: true }));

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
  fs.writeFileSync(path.join(projectDir, file), content);
}

/** The lines of `src/main.ts` that `tsc` refuses after a build. */
function findRefusedLines(): string[] {
  expect(buildProjectDir({ projectDir }).ok).toBe(true);
  const { stdout } = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', projectDir], { encoding: 'utf8' });
  return stdout.split('\n').filter((line) => line.includes('error'));
}

it('lets code start only the scenes that the scripts have', { timeout: 30_000 }, () => {
  write('periberri.yaml', 'name: demo\nentryScript: src/main.ts\n');
  write('tsconfig.json', JSON.stringify({ extends: path.join(ROOT, 'tsconfig.json'), include: ['src', '.periberri/*.d.ts'], exclude: [] }));
  write(
    'src/main.ts',
    `import type { DialogueRunner } from '@periberri/dialogue';
import type { NovelController } from '@periberri/novel';
export function play(runner: DialogueRunner, novel: NovelController, saved: string) {
  runner.startScene('main', 'intro');
  novel.startScene('ending-2', { channelId: 'main' });
  novel.startScene(saved);
  runner.startScene('main', 'intor');
  novel.startScene('intor');
}
`,
  );
  expect(findRefusedLines()).toEqual([]);

  write('content/main/scenarios/a.pbtalk', '@scene intro\n\n@scene ending-2\n');
  const refused = findRefusedLines();
  expect(refused.map((line) => /main\.ts\((\d+)/.exec(line)?.[1])).toEqual(['7', '8']);
  expect(refused[0]).toContain(`'"intor"' is not assignable to parameter of type`);
});
