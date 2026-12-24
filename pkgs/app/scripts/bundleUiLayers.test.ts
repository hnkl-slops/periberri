import { expect, it } from 'vitest';

interface Layer {
  readonly path: string;
  readonly name: string | null;
  readonly code: string;
}
const { bundleUiLayers } = (await import(new URL('./bundleUiLayers.mjs', import.meta.url).href)) as {
  bundleUiLayers: (input: { projectDir: string; files: { path: string; source: string }[]; changed: string[] }) => Promise<Layer[]>;
};

const DIR = 'content/main/ui';
const HUD = {
  path: `${DIR}/hud.ui.tsx`,
  source: `import { Col, type GuiStyle } from '@periberri/gui';
import theme, { colors as palette } from '../../../src/theme.ts';
import * as sizes from '../../../src/sizes.ts';
import type { Hero } from '../../../src/hero.ts';
import { Clock } from './clock.ui.tsx';

const STYLE: GuiStyle = { gap: sizes.gap, color: palette.ink };

export function Hud() {
  return (
    <Col style={STYLE}>
      <Clock name={theme} />
    </Col>
  );
}
`,
};
const CLOCK = { path: `${DIR}/clock.ui.tsx`, source: `import { Text } from '@periberri/gui';\nexport const Clock = () => <Text>12</Text>;\n` };
const bundle = (changed: string[], files = [HUD, CLOCK]) => bundleUiLayers({ projectDir: '/game', files, changed });

let runs = 0;

/** Runs the modules as the page does, with an engine that gives back what elements are made of. */
async function run(layers: Layer[]) {
  const modules: Record<string, unknown> = {
    'src/theme.ts': { default: 'dark', colors: { ink: '#111' } },
    'src/sizes.ts': { gap: 4 },
    [CLOCK.path]: { Clock: 'old clock' },
  };
  const jsxDEV = (type: unknown, props: object, _key: unknown, _isStatic: boolean, source: object) => ({ type, props, source });
  const engine = { promise: Promise.resolve({ '@periberri/gui': { Col: 'Col', Text: 'Text' }, '@periberri/gui/jsx-dev-runtime': { jsxDEV } }) };
  Object.assign(globalThis, { __PERIBERRI_PARTS__: { engine, modules } });
  const shown: Record<string, () => unknown> = {};
  runs += 1;
  for (const { path, name, code } of layers) {
    // The same text would be the same module.
    modules[path] = await import(`data:text/javascript,${encodeURIComponent(`${code}\n// ${runs}`)}`);
    if (name !== null) shown[name] = (modules[path] as Record<string, () => unknown>)[name]!;
  }
  return shown;
}

it('makes a layer that takes its imports from the page and knows its places in the code', async () => {
  const layers = await bundle([HUD.path]);
  expect(layers.map(({ path, name }) => [path, name])).toEqual([[HUD.path, 'Hud']]);
  const { Hud } = await run(layers);
  expect(Hud!()).toMatchObject({
    type: 'Col',
    props: { style: { gap: 4, color: '#111' }, children: { type: 'old clock', props: { name: 'dark' } } },
    source: { fileName: `/game/${HUD.path}`, lineNumber: 11, columnNumber: 5 },
  });
});

it('makes the layers that import an edited one too, after it', async () => {
  const layers = await bundle([CLOCK.path]);
  expect(layers.map(({ name }) => name)).toEqual(['Clock', 'Hud']);
  const { Hud, Clock } = await run(layers);
  expect((Hud!() as { props: { children: { type: unknown } } }).props.children.type).toBe(Clock);
});

it('refuses a text that does not parse', async () => {
  await expect(bundle([CLOCK.path], [HUD, { ...CLOCK, source: 'export const Clock = () => <Text>' }])).rejects.toThrow();
});
