import {
  createManifestYaml,
  createSceneYaml,
  DEFAULT_ENTRY_SCENE,
  DEFAULT_ENTRY_SCRIPT,
  DEFAULT_SCENARIO_FILE,
  defaultLocaleFile,
  MANIFEST_FILE,
  slugifyProjectName,
} from '@periberri/builder';
import type { ProjectTemplateId } from '../types/project.ts';
import {
  buildProjectFromEntries,
  createEmptyScene,
  type OpenedProject,
  type ProjectEntry,
} from './studioProject.ts';

export const PROJECT_TEMPLATE_IDS: readonly ProjectTemplateId[] = ['blank', 'novel-adv', '2d-action', '3d-arena'];

const NOVEL_ENTRY_SCRIPT = `${DEFAULT_ENTRY_SCRIPT}x`;

/** Creates a starter project in memory. Writing it to disk is the caller's job. */
export function createProjectFromTemplate(
  template: ProjectTemplateId,
  projectName: string,
  projectsRoot = '.periberri-studio/projects',
): OpenedProject {
  const name = projectName.trim() || 'Untitled';
  const slug = slugifyProjectName(name);
  const isNovel = template === 'novel-adv';
  const entryScript = isNovel ? NOVEL_ENTRY_SCRIPT : DEFAULT_ENTRY_SCRIPT;

  const manifest = {
    name,
    version: '0.1.0',
    template,
    entryScene: DEFAULT_ENTRY_SCENE,
    entryScript,
    defaultLocale: 'ja',
    locales: ['ja', 'en'],
    bundle: {
      identifier: `com.periberri.${slug}`,
      icon: '',
      macosSignIdentity: '-',
    },
  };

  const scene = createEmptyScene(DEFAULT_ENTRY_SCENE).definition;
  if (template === '3d-arena') scene.entities = THREE_D_ENTITIES;

  const entries: ProjectEntry[] = [
    { path: MANIFEST_FILE, content: createManifestYaml(manifest) },
    { path: entryScript, content: createMainScript(template, name) },
    { path: DEFAULT_ENTRY_SCENE, content: createSceneYaml(scene) },
    ...(isNovel
      ? [
          { path: DEFAULT_SCENARIO_FILE, content: NOVEL_PBTALK },
          { path: defaultLocaleFile([], 'ja'), content: NOVEL_JA_FTL },
          { path: defaultLocaleFile([], 'en'), content: NOVEL_EN_FTL },
          { path: 'src/env.d.ts', content: PBTALK_TYPES },
        ]
      : []),
  ];

  return buildProjectFromEntries(
    `${projectsRoot.replace(/\/$/, '')}/${slug}`,
    entries,
    false,
  );
}

const NOVEL_PBTALK = `@scene start, title="はじまり"

ここに物語の最初の一文を書きます。 #id:start_001

> 続ける #id:start_002
  @goto next
> 終わる #id:start_003
  @goto ending

@scene next, title="続き"

選択肢を選んだ後の文章です。 #id:next_001

@scene ending, title="おわり"

ここで終わります。 #id:ending_001
`;

const NOVEL_JA_FTL = `start_001 = ここに物語の最初の一文を書きます。
start_002 = 続ける
start_003 = 終わる
next_001 = 選択肢を選んだ後の文章です。
ending_001 = ここで終わります。
`;

const NOVEL_EN_FTL = `start_001 = Write the first line of your story here.
start_002 = Continue
start_003 = End
next_001 = This line follows the choice.
ending_001 = The story ends here.
`;

function createMainScript(template: ProjectTemplateId, name: string): string {
  if (template === '3d-arena') return createThreeDMain(name);
  if (template === '2d-action') return createCanvasMain(name);
  if (template === 'novel-adv') return createNovelMain(name);
  return createBlankMain(name);
}

const PBTALK_TYPES = `declare module '*.pbtalk?raw' {
  const source: string;
  export default source;
}
`;

function createNovelMain(name: string): string {
  return `import { defineGame } from '@periberri/core';
import { DialogueRunner, LocaleTexts, compilePbtalk } from '@periberri/dialogue';
import { Button, GameUi, Row } from '@periberri/gui';
import { ChoiceOverlayView, DialogueConfig, DialoguePresenterView, NovelController } from '@periberri/novel';
import script from '../${DEFAULT_SCENARIO_FILE}?raw';

interface Novel {
  readonly texts: LocaleTexts<string>;
  readonly controller: NovelController;
  readonly ui: GameUi;
}

let novel: Novel | undefined;

/** Puts the game into a language of \`periberri.yaml\`, and the line that is being read as well. */
function showLocale(locale: string): void {
  if (!novel?.texts.supports(locale)) return;
  novel.texts.locale = locale;
  novel.controller.reloadTexts();
  novel.ui.root.markDirty();
}

function LanguageButtons({ texts, locales }: { readonly texts: LocaleTexts<string>; readonly locales: readonly string[] }) {
  return (
    <Row style={{ position: 'absolute', top: 16, right: 16, gap: 8, zIndex: 40 }}>
      {locales.map((locale) => (
        <Button
          key={locale}
          id={\`language-\${locale}\`}
          label={locale.toUpperCase()}
          disabled={locale === texts.locale}
          onClick={() => showLocale(locale)}
        />
      ))}
    </Row>
  );
}

export default defineGame({
  title: ${JSON.stringify(name)},
  onInit(app) {
    const { hal, store, locales } = app;
    if (!hal) return;
    const { bytecode, stringTable } = compilePbtalk(script);
    const texts = new LocaleTexts(locales);
    // The script's own words stand in until the translations are loaded.
    const runner = new DialogueRunner({ pbc: bytecode, fallbackStrings: stringTable, localeResolver: (id) => texts.find(id) });
    const controller = new NovelController({ store, runner });
    controller.startScene('start');
    const config = store.resource(DialogueConfig);

    const ui = new GameUi(app, {
      texts,
      viewSize: { width: 1280, height: 720 },
      children: (
        <>
          <DialoguePresenterView
            onAdvance={() => controller.advance()}
            onToggleAuto={() => controller.setAutoMode(!config.get().autoMode)}
          />
          <ChoiceOverlayView onSelectChoice={(index) => controller.selectChoice(index)} />
          <LanguageButtons texts={texts} locales={locales} />
        </>
      ),
    });
    novel = { texts, controller, ui };
    texts
      .open(hal.storage)
      .then(() => showLocale(texts.locale))
      .catch((error: unknown) => console.error('The translations could not be loaded.', error));
  },
  onLocaleChange(_app, locale) {
    showLocale(locale);
  },
  onFixedTick(_app, dt) {
    novel?.controller.step(dt);
  },
  onRender(_app, _alpha, frameDt) {
    novel?.ui.render(frameDt, { clear: { r: 0.2, g: 0.25, b: 0.33, a: 1 } });
  },
});
`;
}

function createBlankMain(name: string): string {
  return `import { defineGame } from '@periberri/core';
import { GameUi, GpuCanvas } from '@periberri/gui';

let canvas: GpuCanvas | undefined;
/** Draws the UI layers that the scene lists. */
let ui: GameUi | undefined;

export default defineGame({
  title: ${JSON.stringify(name)},
  onInit(app) {
    if (!app.hal) return;
    canvas = new GpuCanvas(app.hal);
    ui = new GameUi(app);
  },
  onRender({ title }, _alpha, frameDt) {
    canvas?.draw((ctx, width, height) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 16px sans-serif';
      ctx.fillText(title, 24, 40);
    });
    ui?.render(frameDt);
  },
});
`;
}

function createThreeDMain(name: string): string {
  return `import { defineBehavior, defineGame, t } from '@periberri/core';
import { GameUi } from '@periberri/gui';
import { Scene3DRenderer, SceneView3D, sceneTables3D } from '@periberri/render';

/** Turns its entity around the vertical axis. */
const Spin = defineBehavior({
  name: 'Spin',
  state: { speed: t.f32(1) },
  onEach(self, dt) {
    self.transform.ry += self.speed * dt;
  },
});

const renderer = new Scene3DRenderer();
let view: SceneView3D | undefined;
/** Draws the UI layers that the scene lists. */
let ui: GameUi | undefined;

export default defineGame({
  title: ${JSON.stringify(name)},
  tables: sceneTables3D,
  behaviors: [Spin],
  onInit(app) {
    const { hal } = app;
    view = new SceneView3D(app.store);
    if (!hal) return;
    ui = new GameUi(app);
    renderer.attachGpu(hal.gpu);
    hal.window.onResize(({ width, height, dpr }) => {
      renderer.setSize(width * dpr, height * dpr);
    });
  },
  onRender(_app, _alpha, frameDt) {
    if (!view) return;
    view.sync();
    renderer.render(view.scene, view.camera);
    ui?.render(frameDt);
  },
});
`;
}

const THREE_D_ENTITIES: NonNullable<OpenedProject['scene']>['definition']['entities'] = [
  { name: 'Sky', components: { Environment3D: { background: '#ebf2fa' } } },
  { name: 'Camera', transform: { y: 3.5, z: 7, rx: -0.37 }, components: { Camera3DLens: { fov: 60 } } },
  {
    name: 'Floor',
    transform: { y: -0.125, sx: 16, sy: 0.25, sz: 16 },
    components: { Mesh3D: { color: '#a9b5c3' } },
  },
  {
    name: 'Cube',
    transform: { y: 1, sx: 2, sy: 2, sz: 2 },
    components: { Mesh3D: { color: '#f04a12' } },
    behaviors: { Spin: { speed: 1 } },
  },
];

function createCanvasMain(name: string): string {
  return `import { defineGame } from '@periberri/core';
import { GameUi, GpuCanvas } from '@periberri/gui';

let time = 0;
let canvas: GpuCanvas | undefined;
/** Draws the UI layers that the scene lists. */
let ui: GameUi | undefined;

export default defineGame({
  title: ${JSON.stringify(name)},
  onInit(app) {
    if (!app.hal) return;
    canvas = new GpuCanvas(app.hal);
    ui = new GameUi(app);
  },
  onFixedTick(_app, dt) {
    time += dt;
  },
  onRender({ title }, _alpha, frameDt) {
    canvas?.draw((ctx, width, height) => {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(title, width * 0.5, height * 0.42);
      ctx.fillStyle = '#f04a12';
      ctx.beginPath();
      ctx.arc(width * 0.5 + Math.cos(time * 2) * 64, height * 0.56, 14, 0, Math.PI * 2);
      ctx.fill();
    });
    ui?.render(frameDt);
  },
});
`;
}
