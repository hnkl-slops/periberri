import { describe, expect, it } from 'vitest';
import { checkPipelineOutputs, checkProjectLayout, defaultLocaleFile, isAssetPath, localeFilesOf } from './projectLayout.ts';

const MANIFEST = { entryScene: 'content/main/scenes/title.scene.yaml', entryScript: 'src/main.ts', locales: ['ja', 'en'] };

/** What the check says about a project with these files, as `severity code file`. */
function check(files: Record<string, string>, assets?: readonly string[]): string[] {
  const listed = Object.entries(files).map(([path, content]) => ({ path, content }));
  return checkProjectLayout(listed, MANIFEST, assets).map(({ severity, code, file }) => `${severity} ${code} ${file}`);
}

describe('@periberri/builder: project layout', () => {
  it('says nothing about a project in the standard folders', () => {
    const files = {
      'periberri.yaml': '',
      'content/main/scenes/city/title.scene.yaml': '',
      'content/main/scenes/title.scene.yaml': 'image: content/main/assets/images/car.png',
      'content/main/prefabs/car.prefab.yaml': '',
      'content/main/levels/town.sketch.yaml': '',
      'content/main/locales/ja/menu.ftl': '',
      'content/main/locales/en.ftl': '',
      'content/main/ui/theme.yaml': '',
      'content/chapter2/scenarios/ch02.pbtalk': '@background content/main/assets/images/car.png',
      'src/main.ts': "import './car/view/draw.ts';\nconst file = `content/main/assets/images/${name}.png`;",
      'src/car/view/draw.ts': '',
      'tools/art/render.ts': '',
    };
    expect(check(files, ['content/main/assets/images/car.png'])).toEqual([]);
  });

  it('rejects files that would be missing from the game', () => {
    expect(
      check({ 'locales/ja.ftl': '', 'ui/theme.yaml': '', 'prefabs/a.prefab.json': '', 'src/scenes/a.scene.ts': '' }, ['assets/a.png']),
    ).toEqual([
      'error unread-file locales/ja.ftl',
      'error unread-file ui/theme.yaml',
      'error unread-file prefabs/a.prefab.json',
      'error unread-file src/scenes/a.scene.ts',
      'error unread-file assets/a.png',
    ]);
  });

  it('warns about files in the wrong folder', () => {
    expect(
      check({ 'levels/a.scene.yaml': '', 'src/utils/a.ts': '', 'src/index.ts': '' }, ['content/main/assets/sfx/a.wav']),
    ).toEqual([
      'warning misplaced-file levels/a.scene.yaml',
      'warning misplaced-file src/utils/a.ts',
      'warning misplaced-file src/index.ts',
      'warning misplaced-file content/main/assets/sfx/a.wav',
    ]);
  });

  it('rejects a language that is in a file and in a folder', () => {
    expect(check({ 'content/main/locales/ja.ftl': '', 'content/main/locales/ja/menu.ftl': '' })).toEqual([
      'error two-locale-places content/main/locales/ja.ftl',
    ]);
    // Another group may hold its own in the other way.
    expect(check({ 'content/main/locales/ja.ftl': '', 'content/chapter2/locales/ja/menu.ftl': '' })).toEqual([]);
  });

  it('rejects paths that lead nowhere or to another group', () => {
    const files = {
      'content/chapter2/scenes/a.scene.yaml': '{ image: content/chapter3/assets/images/b.png }',
      'src/main.ts': "load('content/main/assets/images/gone.png');",
    };
    const assets = ['content/chapter3/assets/images/b.png'];
    expect(check(files, assets)).toEqual([
      'error bad-reference content/chapter2/scenes/a.scene.yaml',
      'error bad-reference src/main.ts',
    ]);
    expect(check(files)).toEqual([]);
  });

  it('checks what the code imports', () => {
    expect(
      check({
        'src/main.ts': "import { a } from '../sandbox/a.ts';\nimport b from '../tools/b.ts';",
        'src/car/drive.ts': "import { draw } from './view/draw.ts';",
        'src/car/view/draw.ts': "import { paint } from './paint.ts';",
        'src/car/drive.test.ts': "import '../../tools/b.ts';",
        'sandbox/a.ts': "import '../tools/b.ts';",
      }),
    ).toEqual(['error bad-import src/main.ts', 'warning bad-import src/main.ts', 'warning bad-import src/car/drive.ts']);
  });

  it('warns about pipeline steps that write outside the assets', () => {
    const steps = [{ name: 'sfx', outputs: ['content/main/assets/audio/sfx', 'src/generated'] }];
    expect(checkPipelineOutputs(steps).map(({ message }) => message)).toEqual([
      'pipeline.sfx writes src/generated. Outputs belong in content/<group>/assets/.',
    ]);
  });

  it('finds assets and the files of a language in every group', () => {
    const paths = ['content/main/locales/ja/menu.ftl', 'content/chapter2/locales/ja.ftl', 'content/main/locales/en.ftl'];
    expect(localeFilesOf(paths, 'ja')).toEqual(['content/chapter2/locales/ja.ftl', 'content/main/locales/ja/menu.ftl']);
    expect(defaultLocaleFile(paths, 'ja')).toBe('content/main/locales/ja/dialogue.ftl');
    expect(defaultLocaleFile(paths, 'fr')).toBe('content/main/locales/fr.ftl');
    expect(isAssetPath('content/main/assets/images/a.png')).toBe(true);
    expect(isAssetPath('assets/images/a.png')).toBe(false);
  });
});
