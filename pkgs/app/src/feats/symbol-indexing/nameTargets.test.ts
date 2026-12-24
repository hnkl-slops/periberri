import { describe, expect, it } from 'vitest';
import type { ProjectAsset } from '../../bridge/tauriBridge.ts';
import { buildProjectFromEntries } from '../../data/studioProject.ts';
import { findNameTargets } from './nameTargets.ts';
import { NameIndex } from './nameIndex.ts';

const ASSETS: ProjectAsset[] = [
  'content/main/assets/images/faces/hanako_smile-0.png',
  'content/main/assets/images/faces/taro_smile-0.png',
  'content/main/assets/images/hanako/angry.png',
  'content/main/assets/audio/sfx/se-knock.wav',
  'content/main/assets/audio/sfx/se-knocking.wav',
].map((path) => ({ path, url: `/${path}` }));

const project = buildProjectFromEntries(
  'projects/names',
  [
    { path: 'periberri.yaml', content: JSON.stringify({ name: 'Names', entryScene: 'a.scene.yaml', speakerAliases: { 花子: 'hanako' } }) },
    {
      path: 'a.scene.yaml',
      content: JSON.stringify({ id: 'a', entities: [{ id: 'ent_room', name: 'Room', components: { Backdrop: { background: 'evening' } } }] }),
    },
    { path: 'b.scene.yaml', content: 'id: b\nbackground: evening # late\nsounds: [rain, "wind"]\nnote: evening rain\n' },
    { path: 'src/sounds.ts', content: "// knock\nexport const SE = ['knock', 'knocking'];\nconst faces = { hanako: ['smile'] };\n" },
    { path: 'story.pbtalk', content: '@se knock\n' },
  ],
  true,
);

const index = new NameIndex();

const targetsOf = (name: string, actor?: string) => {
  const { assets, places } = findNameTargets(project, index, ASSETS, actor === undefined ? { name } : { name, actor });
  return {
    assets: assets.map(({ path }) => path),
    places: places.map((place) => (place.kind === 'line' ? `${place.path}:${place.line}:${place.column}` : place.entityId)),
  };
};

describe('what a name in a script stands for', () => {
  it('finds whole names in strings of the code and in the paths of assets', () => {
    expect(targetsOf('knock')).toEqual({ assets: ['content/main/assets/audio/sfx/se-knock.wav'], places: ['src/sounds.ts:2:21'] });
  });

  it('finds a value in the open scene and in the other scene files', () => {
    expect(targetsOf('evening')).toEqual({ assets: [], places: ['ent_room', 'b.scene.yaml:2:13'] });
    expect(targetsOf('rain').places).toEqual(['b.scene.yaml:3:10']);
    expect(targetsOf('wind').places).toEqual(['b.scene.yaml:3:17']);
  });

  it('follows the alias of a speaker, to keys of objects too', () => {
    expect(targetsOf('花子')).toEqual({
      assets: ['content/main/assets/images/faces/hanako_smile-0.png', 'content/main/assets/images/hanako/angry.png'],
      places: ['src/sounds.ts:3:17'],
    });
  });

  it('prefers the assets of the actor a face belongs to', () => {
    expect(targetsOf('smile', '花子').assets).toEqual(['content/main/assets/images/faces/hanako_smile-0.png']);
    expect(targetsOf('smile', 'jiro').assets).toEqual(['content/main/assets/images/faces/hanako_smile-0.png', 'content/main/assets/images/faces/taro_smile-0.png']);
  });

  it('takes the characters of a name literally', () => {
    expect(targetsOf('kn.ck')).toEqual({ assets: [], places: [] });
  });
});
