import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Overlay = { path: string; content: string }[];
const { bundleProjectPreview } = (await import(new URL('../scripts/bundleProjectPreview.mjs', import.meta.url).href)) as {
  bundleProjectPreview: (req: {
    projectDir: string;
    overlayFiles?: Overlay;
    packAssets: boolean;
    minify?: boolean;
  }) => Promise<{ html: string }>;
};

const FILES = {
  'periberri.yaml': 'entryScript: src/main.ts\nentryScene: content/main/scenes/start.scene.yaml\n',
  'content/main/scenes/start.scene.yaml': 'id: start\nentities: []\n',
  'src/main.ts': `import { defineGame } from '@periberri/core';
import { speed } from './speed.ts';
import Sum from './sum.worker.ts?worker&inline';
new Sum();
console.log(speed);
export default defineGame({ setup() {} });`,
  'src/speed.ts': "export const speed = 'SPEED_ONE';",
  'src/sum.worker.ts': "import { marker } from './marker.ts';\npostMessage(marker);",
  'src/marker.ts': "export const marker = 'WORKER_ONE';",
};

describe('incremental preview', () => {
  let projectDir: string;
  let cacheDir: string;
  let written: Map<string, number>;

  beforeEach(() => {
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'periberri-incremental-')));
    cacheDir = join(projectDir, '.periberri/cache/bundles/preview');
    written = new Map();
    for (const [file, text] of Object.entries(FILES)) write(file, text);
  });
  afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

  function write(file: string, text: string): void {
    mkdirSync(dirname(join(projectDir, file)), { recursive: true });
    writeFileSync(join(projectDir, file), text);
  }

  /** Bundles the project and tells which parts were made anew. */
  async function bundle(overlayFiles: Overlay = []): Promise<{ html: string; made: string[] }> {
    const { html } = await bundleProjectPreview({ projectDir, overlayFiles, packAssets: false });
    // Each part is written into a new file, so its inode tells more than its time.
    const now = new Map(readdirSync(cacheDir).map((file) => [file, statSync(join(cacheDir, file)).ino]));
    const made = [...now].filter(([file, ino]) => written.get(file) !== ino).map(([file]) => file.replace(/(-\w+)?\.json$/, ''));
    written = now;
    return { html, made: made.sort() };
  }

  it('bundles only the parts whose files changed', async () => {
    const first = await bundle();
    expect(first.made).toEqual(['boot', 'engine', 'game', 'worker']);
    expect(await bundle()).toEqual({ html: first.html, made: [] });

    write('src/speed.ts', "export const speed = 'SPEED_TWO';");
    const game = await bundle();
    expect(game.made).toEqual(['game']);
    expect(game.html).toContain('SPEED_TWO');
    expect(game.html).not.toContain('SPEED_ONE');

    write('src/marker.ts', "export const marker = 'WORKER_TWO';");
    const worker = await bundle();
    expect(worker.made).toEqual(['game', 'worker']);
    expect(worker.html).toContain('WORKER_TWO');
    expect(worker.html).not.toContain('WORKER_ONE');

    write('content/main/scenes/start.scene.yaml', 'id: start\nentities:\n  - name: SCENE_TWO\n');
    const scene = await bundle();
    expect(scene.made).toEqual(['boot']);
    expect(scene.html).toContain('SCENE_TWO');
  });

  it('follows edits that are not saved, and goes back when they are discarded', async () => {
    const saved = await bundle();
    const edited = await bundle([{ path: 'src/speed.ts', content: "export const speed = 'SPEED_UNSAVED';" }]);
    expect(edited.html).toContain('SPEED_UNSAVED');
    expect((await bundle()).html).toBe(saved.html);
  });

  it('keeps the engine in a script of its own, once', async () => {
    const { html } = await bundle();
    const worldStore = /class WorldStore\b/g;
    expect(html.match(worldStore)).toHaveLength(1);
    const engine = JSON.parse(readFileSync(join(cacheDir, 'engine.json'), 'utf8')) as { result: { code: string } };
    expect(engine.result.code).toMatch(worldStore);
  });

  it('names an import that the engine does not have', async () => {
    write('src/speed.ts', "import { nothing } from '@periberri/core';\nexport const speed = nothing;");
    await expect(bundle()).rejects.toThrow('"nothing" is not exported');
  });

  it('reports a global that not every platform has again on each build', async () => {
    write('src/speed.ts', 'export const speed = document.title;');
    await expect(bundle()).rejects.toThrow('src/speed.ts:1 uses document');
    await expect(bundle()).rejects.toThrow('src/speed.ts:1 uses document');
  });

  it('puts a minified page into one script', async () => {
    const { html } = await bundleProjectPreview({ projectDir, packAssets: false, minify: true });
    expect(html.match(/<script type="module">/g)).toHaveLength(1);
    expect(html).not.toContain('__PERIBERRI_PARTS__');
    expect(html).toContain('SPEED_ONE');
  });
});
