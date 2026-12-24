import { buildProjectFromEntries, createEmptyScene, type OpenedProject } from './studioProject.ts';

const ENTRY_SCENE = 'content/main/scenes/first.scene.yaml';

const PBTALK = `@scene first, title="One"

花子(smile):
「こんにちは[!nod]」 #id:t_001
  !nod
    @face hanako, smile

地の文です。 #id:t_002

> はい #id:t_003
  @goto second
> いいえ #id:t_004
  @goto third

@scene second, title="Two"

二つ目です。 #id:t_005

@scene third, title="Three"

三つ目です。 #id:t_006
`;

/** Small dialogue project used by the Studio tests. Every call returns a fresh copy. */
export function createFixtureProject(): OpenedProject {
  return buildProjectFromEntries(
    'projects/fixture',
    [
      {
        path: 'periberri.yaml',
        content: JSON.stringify({
          name: 'Fixture',
          version: '1.2.3',
          entryScene: ENTRY_SCENE,
          entryScript: 'src/main.ts',
          defaultLocale: 'ja',
          locales: ['ja', 'en'],
          speakerAliases: { 花子: 'hanako' },
          encryption: { enabled: true, keyHex: 'fixture-key' },
          customField: { kept: true },
        }),
      },
      {
        path: ENTRY_SCENE,
        content: JSON.stringify({
          ...createEmptyScene(ENTRY_SCENE).definition,
          ui: [{ id: 'window', zOrder: 10 }],
        }),
      },
      { path: 'content/main/scenarios/first.pbtalk', content: PBTALK },
      {
        path: 'content/main/locales/ja.ftl',
        content: 't_001 = こんにちは[!nod]\nt_002 = 地の文です。\n',
      },
      {
        path: 'content/main/locales/en.ftl',
        content: 't_001 = Hello[!nod]\nt_002 = Narration.\n',
      },
      {
        path: 'content/main/ui/theme.yaml',
        content: 'tokens:\n  accentColor: "#f04a12"\n',
      },
      {
        path: 'src/main.ts',
        content: "import { defineGame } from '@periberri/core';\n\nexport default defineGame({ title: 'Fixture' });\n",
      },
      { path: 'src/helper.ts', content: 'export const helper = 1;\n' },
      { path: 'src/ui/Hud.tsx', content: 'export const Hud = () => null;\n' },
    ],
    true,
  );
}
