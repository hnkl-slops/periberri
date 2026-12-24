import { describe, expect, it } from 'vitest';
import {
  createUiLayerFile,
  duplicateUiPart,
  findMissingUiReferences,
  insertUiPart,
  isExpression,
  moveUiPart,
  readUiLayer,
  removeUiPart,
  setUiPartValues,
  type UiPartPath,
} from './uiLayerFile.ts';
import type { UiPart } from './uiParts.ts';

const HUD = `import { Button, Col, Meter, Row, Text, useProcedureByName, useResource, useUiTexts } from '@periberri/gui';
import { Hero } from '../../../src/hero.ts';
import { Panel } from '../../../src/panel.tsx';

const PLAIN = { width: 200 };

export function Hud() {
  const { mode } = useResource(Hero);
  const hero = useResource(Hero);
  const t = useUiTexts();
  const call = useProcedureByName();
  if (mode === 'menu') return null;
  return (
    <Col id="hud" style={{ gap: 8, left: hero.x * 2 }}>
      {/* Points of life. */}
      <Text id="hp">{t('hud-hp', { hp: hero.hp })}</Text>
      <Meter value={hero.hp} max={hero.maxHp} />
      {hero.hp < 3 && <Text>low</Text>}
      {hero.items.map((item) => (
        <Row key={item}>
          <Text>{item}</Text>
        </Row>
      ))}
      <Panel title="Menu">
        <Button id="save" label="Save" style={PLAIN} onClick={() => call('menu.save', { slot: 1 })} />
      </Panel>
    </Col>
  );
}
`;

const set = (source: string, path: UiPartPath, keys: string, value: unknown): string => setUiPartValues(source, path, [[keys.split('.'), value]]);

/** The lines that `after` has and `before` has not, and the other way round. */
function diff(before: string, after: string): string[] {
  const [old, now] = [before.split('\n'), after.split('\n')];
  return [...old.filter((line) => !now.includes(line)).map((line) => `- ${line.trim()}`), ...now.filter((line) => !old.includes(line)).map((line) => `+ ${line.trim()}`)];
}

const outline = (source: string): string => {
  const describePart = ({ type, component, id, children }: UiPart): string => `${id ?? type ?? component}${children ? `(${children.map(describePart).join(' ')})` : ''}`;
  return describePart(readUiLayer(source)!.root);
};

describe('reading a layer', () => {
  it('tells what is written out from what the code works out', () => {
    const { id, root } = readUiLayer(HUD)!;
    expect(id).toBe('Hud');
    expect(outline(HUD)).toBe('hud(hp Meter Text Row(Text) Panel(save))');
    expect(root.style).toEqual({ gap: 8, left: { code: 'hero.x * 2' } });
    const [hp, meter, low, row, panel] = root.children!;
    expect(hp).toMatchObject({ message: 'hud-hp', with: { hp: { code: 'hero.hp', reads: { identifier: 'Hero', field: 'hp' } } }, at: '16:7' });
    expect(meter).toMatchObject({ value: { reads: { field: 'hp' } }, max: { reads: { field: 'maxHp' } } });
    expect(low).toMatchObject({ made: 'condition', text: 'low' });
    expect(row).toMatchObject({ made: 'loop', children: [{ text: { code: 'item' } }] });
    expect(panel).toMatchObject({ component: 'Panel', props: { title: 'Menu' } });
    expect(panel!.children![0]).toMatchObject({ text: 'Save', onClick: { proc: 'menu.save', args: { slot: 1 } } });
    expect(panel!.children![0]!.style).toBeUndefined();
  });

  it('finds the component in each way to write one, and none in a text that does not parse', () => {
    const element = `import { Text } from '@periberri/gui';\n`;
    expect(readUiLayer(`${element}export const Clock = () => <Text>12</Text>;`)?.id).toBe('Clock');
    expect(readUiLayer(`${element}export const Clock = defineUiLayer({}, () => (<Text>12</Text>));`)?.id).toBe('Clock');
    expect(readUiLayer(`${element}export function clock() { return <Text />; }`)).toBeNull();
    expect(readUiLayer(HUD.slice(0, -20))).toBeNull();
  });
});

describe('editing a layer', () => {
  it('changes only the place of the value', () => {
    expect(diff(HUD, set(HUD, [], 'style.gap', 12))).toEqual([
      '- <Col id="hud" style={{ gap: 8, left: hero.x * 2 }}>',
      '+ <Col id="hud" style={{ gap: 12, left: hero.x * 2 }}>',
    ]);
    expect(set(HUD, [], 'style.left', undefined)).toContain('<Col id="hud" style={{ gap: 8 }}>');
    expect(set(HUD, [1], 'style.height', 12)).toContain('<Meter value={hero.hp} max={hero.maxHp} style={{ height: 12 }} />');
    expect(set(set(HUD, [1], 'style.height', 12), [1], 'style.height', undefined)).toBe(HUD);
    expect(set(HUD, [2], 'text', 'a < b')).toContain(`{hero.hp < 3 && <Text>{'a < b'}</Text>}`);
    expect(set(HUD, [4], 'props.title', "it's")).toContain(`<Panel title="it's">`);
  });

  it('leaves a constant that others may use as it is', () => {
    expect(diff(HUD, set(HUD, [4, 0], 'style.opacity', 0.5))[1]).toContain('style={{ ...PLAIN, opacity: 0.5 }}');
  });

  it('takes a text of the translations in place of one that is written out, and back', () => {
    const translated = setUiPartValues(HUD, [4, 0], [[['text'], undefined], [['message'], 'menu-save']]);
    expect(translated).toContain(`label={t('menu-save')}`);
    expect(setUiPartValues(translated, [4, 0], [[['message'], undefined], [['text'], 'Save']])).toBe(HUD);
    expect(set(HUD, [0], 'with.max', 9)).toContain(`{t('hud-hp', { hp: hero.hp, max: 9 })}`);
  });

  it('adds the imports and hooks that a value needs, once', () => {
    let source = createUiLayerFile('Bar', 'bar');
    source = insertUiPart(source, [], 0, { type: 'Text', id: 'hp', text: { source: { identifier: 'HeroResource', from: '../hero.ts', field: 'hp' } } });
    source = insertUiPart(source, [], 1, { type: 'Button', message: 'menu-save', onClick: { proc: 'menu.save' } });
    source = set(source, [1], 'onClick.args.slot', { source: { identifier: 'HeroResource', from: '../hero.ts', field: 'slot' } });
    source = insertUiPart(source, [], 2, { component: 'Panel', from: '../panel.tsx', props: { title: '' } });
    expect(source).toBe(`import { Col, Text, useResource, Button, useUiTexts, useProcedureByName } from '@periberri/gui';
import { HeroResource } from '../hero.ts';
import { Panel } from '../panel.tsx';

export function Bar() {
  const call = useProcedureByName();
  const t = useUiTexts();
  const hero = useResource(HeroResource);
  return <Col id="bar" style={{ position: 'absolute', left: 24, top: 24, gap: 8 }}>
    <Text id="hp">{hero.hp}</Text>
    <Button label={t('menu-save')} onClick={() => call('menu.save', { slot: hero.slot })} />
    <Panel title="" />
  </Col>;
}
`);
  });

  it('gives an arrow function a body for a hook, and another name where one is taken', () => {
    const source = `import { Text } from './own.tsx';\nimport { Col } from '@periberri/gui';\n\nexport const Bar = () => (\n  <Col />\n);\n`;
    const changed = insertUiPart(source, [], 0, { type: 'Text', message: 'title' });
    expect(changed).toContain(`import { Col, Text as Text2, useUiTexts } from '@periberri/gui';`);
    expect(changed).toContain(`export const Bar = () => {\n  const t = useUiTexts();\n  return (`);
    expect(readUiLayer(changed)!.root.children).toMatchObject([{ type: 'Text', message: 'title' }]);
  });

  it('adds, copies, moves and removes parts with the code in them', () => {
    const added = insertUiPart(HUD, [], 3, { type: 'Text', text: 'New' });
    expect(outline(added)).toBe('hud(hp Meter Text Text Row(Text) Panel(save))');
    expect(removeUiPart(added, [3])).toBe(HUD);
    expect(outline(duplicateUiPart(HUD, [4], (id) => `${id}-2`))).toBe('hud(hp Meter Text Row(Text) Panel(save) Panel(save-2))');

    const moved = moveUiPart(HUD, [4, 0], [], 0);
    expect(moved.path).toEqual([0]);
    expect(outline(moved.text)).toBe('hud(save hp Meter Text Row(Text) Panel)');
    expect(moved.text).toContain(`<Button id="save" label="Save" style={PLAIN} onClick={() => call('menu.save', { slot: 1 })} />`);
    const inside = moveUiPart(HUD, [0], [4], 1);
    expect(inside.path).toEqual([3, 1]);
    expect(outline(inside.text)).toBe('hud(Meter Text Row(Text) Panel(save hp))');
  });

  it('takes the import of a part along that nothing else uses', () => {
    expect(removeUiPart(HUD, [4])).not.toContain('panel.tsx');
    expect(removeUiPart(HUD, [1])).toContain('import { Button, Col, Row, Text,');
  });

  it('leaves to the code what the code makes', () => {
    expect(() => removeUiPart(HUD, [2])).toThrow('Only the code');
    expect(() => moveUiPart(HUD, [3], [4], 0)).toThrow('Only the code');
    expect(() => removeUiPart(HUD, [])).toThrow('Only the code');
  });
});

it('tells expressions from other code', () => {
  expect(['hero.hp / 2', '() => call()', '{ a: 1 }'].map(isExpression)).toEqual([true, true, true]);
  expect(['', 'const a = 1', 'a; b', 'a) + (b', 'hero.'].map(isExpression)).toEqual([false, false, false, false, false]);
});

it('finds the texts and procedures that the project does not have', () => {
  const messages = new Map([
    ['en', new Set(['hud-hp'])],
    ['ja', new Set<string>()],
  ]);
  expect(findMissingUiReferences(readUiLayer(HUD)!, { procedures: new Set(), messages })).toEqual([
    { at: '16:7', kind: 'message', name: 'hud-hp', locales: ['ja'] },
    { at: '25:9', kind: 'procedure', name: 'menu.save' },
  ]);
});
