import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { buildDevPaks } = (await import(new URL('../scripts/devPaks.mjs', import.meta.url).href)) as {
  buildDevPaks: (projectDir: string, outDir: string) => Promise<void>;
};

const SOUND = 'content/main/assets/audio/a.wav';

describe('buildDevPaks', () => {
  let root: string;
  let projectDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'periberri-dev-paks-'));
    projectDir = join(root, 'game');
    write('periberri.yaml', 'name: demo\nentryScript: src/main.ts\n');
    write('src/main.ts', 'export {};\n');
    write(SOUND, 'one');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function write(file: string, text: string): void {
    mkdirSync(dirname(join(projectDir, file)), { recursive: true });
    writeFileSync(join(projectDir, file), text);
  }
  const pack = () => join(projectDir, '.periberri/preview/boot.pak');
  /** Packs the project and tells whether a build ran, which always writes the metadata. */
  async function build(): Promise<boolean> {
    const metadata = join(projectDir, '.periberri/metadata.json');
    const before = existsSync(metadata) ? statSync(metadata).ino : null;
    await buildDevPaks(projectDir, dirname(pack()));
    return statSync(metadata).ino !== before;
  }

  it('builds only when a file was written since the last time', async () => {
    expect(await build()).toBe(true);
    expect(await build()).toBe(false);

    // The same size and the same time, as an editor or a copy can leave it.
    const { atime, mtime } = statSync(join(projectDir, SOUND));
    write(SOUND, 'two');
    utimesSync(join(projectDir, SOUND), atime, mtime);
    expect(await build()).toBe(true);
    expect(readFileSync(pack()).includes('two')).toBe(true);
    expect(await build()).toBe(false);

    write('content/main/assets/audio/b.wav', 'three');
    expect(await build()).toBe(true);
    rmSync(join(projectDir, SOUND));
    expect(await build()).toBe(true);
    expect(readFileSync(pack()).includes('two')).toBe(false);
  });

  it('packs again when the packs are gone', async () => {
    await build();
    rmSync(pack());
    await build();
    expect(existsSync(pack())).toBe(true);
  });

  it('follows what the pipeline reads outside the project', async () => {
    writeFileSync(join(root, 'shared.txt'), 'shared one');
    write('tools/copy.ts', "import fs from 'node:fs';\nexport default ({ inputs, outputs }) => fs.copyFileSync(inputs[0], outputs[0]);\n");
    write('periberri.yaml', `name: demo
entryScript: src/main.ts
pipeline:
  copy:
    run: tools/copy.ts
    inputs: [ ../shared.txt ]
    outputs: [ content/main/assets/shared.txt ]
`);
    await build();
    writeFileSync(join(root, 'shared.txt'), 'shared two');
    await build();
    expect(readFileSync(pack()).includes('shared two')).toBe(true);
  });

  it('fails each time while the project cannot be built', async () => {
    write('periberri.yaml', 'name: demo\npipeline:\n  gone:\n    run: tools/gone.ts\n    outputs: [ content/main/assets/x ]\n');
    await expect(build()).rejects.toThrow('does not exist');
    await expect(build()).rejects.toThrow('does not exist');
  });
});
