import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineGame, defineProcedure, defineResource, ProcedureRegistry, t, WorldStore } from '@periberri/core';
import { Button, Col, GameUi, GuiRoot, Meter, SceneUi, setUiComponents, Text, useProcedureByName, useResource, useState, useUiTexts, type UiTexts } from './index.ts';
import { replaceUiComponent } from './uiComponents.ts';

const Hero = defineResource('Hero', { hp: t.f32(30), maxHp: t.f32(60) });
const heal = defineProcedure({
  name: 'hero.heal',
  run({ store }, { by }: { by: number }) {
    store.resource(Hero).set({ hp: store.resource(Hero).get().hp + by });
  },
});
const mountedNever = false;
const TEXTS: UiTexts = { get: (id, vars) => `${id} ${vars!['hp']}` };

function Vitals() {
  const { hp, maxHp } = useResource(Hero);
  const text = useUiTexts();
  const call = useProcedureByName();
  return (
    <Col id="vitals">
      <Text id="hp">{text('hud-hp', { hp })}</Text>
      <Meter id="bar" value={hp} max={maxHp} width={200} />
      <Button id="heal" label="Heal" onClick={() => call('hero.heal', { by: 10 })} />
    </Col>
  );
}

function openHud(texts?: UiTexts) {
  const store = new WorldStore();
  const procedures = new ProcedureRegistry();
  procedures.register(heal);
  const root = new GuiRoot({ store, procedures });
  root.mount(<SceneUi layers={['Vitals']} texts={texts} />);
  const textOf = (id: string) => {
    root.render();
    return root.findNodeById(id)?.props.text;
  };
  return { root, textOf };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setUiComponents({ Vitals });
});
afterEach(() => {
  setUiComponents({});
  vi.restoreAllMocks();
});

it('gives a layer the texts, resources and procedures of the game', () => {
  const { root, textOf } = openHud(TEXTS);
  expect(textOf('hp')).toBe('hud-hp 30');
  expect(root.findNodeById('bar-fill')!.rect.width).toBe(100);
  const { x, y } = root.findNodeById('heal')!.rect;
  root.pointerDown(x + 2, y + 2);
  root.pointerUp(x + 2, y + 2);
  expect(textOf('hp')).toBe('hud-hp 40');
  expect(console.error).not.toHaveBeenCalled();
});

it('shows the ID of a text that is missing and tells it once, and nothing while the texts are loaded', () => {
  const { textOf, root } = openHud();
  expect(textOf('hp')).toBe('hud-hp');
  root.markDirty();
  expect(textOf('hp')).toBe('hud-hp');
  expect(vi.mocked(console.error).mock.calls).toHaveLength(1);
  expect(openHud({ ...TEXTS, ready: false }).textOf('hp')).toBe('');
});

it('draws an edited layer in the next frame, and keeps the state of the others', () => {
  let mounts = 0;
  const Clock = () => {
    const [count] = useState(() => (mounts += 1));
    return <Text id="clock">{String(count)}</Text>;
  };
  setUiComponents({ Vitals, Clock });
  const root = new GuiRoot({ store: new WorldStore() });
  root.mount(<SceneUi layers={['Vitals', 'Clock']} texts={TEXTS} />);
  root.render();
  replaceUiComponent('Vitals', () => <Text id="hp">edited</Text>);
  root.render();
  expect(root.findNodeById('hp')!.props.text).toBe('edited');
  expect(root.findNodeById('bar')).toBeNull();
  expect(root.findNodeById('clock')!.props.text).toBe('1');
});

it('describes the elements that conditions and loops have made, with the place of each in the code', () => {
  const List = () => (
    <Col id="list">
      {[1, 2].map((n) => (
        <Text key={n}>{n}</Text>
      ))}
      {mountedNever && <Text>never</Text>}
    </Col>
  );
  const root = new GuiRoot({ store: new WorldStore() });
  root.mount(<List />);
  root.render();
  const [list] = root.describeElements();
  const [col] = list!.children;
  expect([list!.name, col!.name, col!.id]).toEqual(['List', 'Col', 'list']);
  const texts = col!.children.flatMap(({ children }) => children);
  expect(texts.map(({ name }) => name)).toEqual(['Text', 'Text']);
  expect(texts[0]!.source.fileName).toBe(import.meta.filename);
  expect(texts[1]!.source).toEqual(texts[0]!.source);
});

it('needs a running game for GameUi', () => {
  expect(() => new GameUi(defineGame({}))).toThrow('onInit');
});
