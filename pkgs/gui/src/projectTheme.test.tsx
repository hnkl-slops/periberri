import { enableInspection, getInspector, t, WorldStore, type SceneUiLayerDef } from '@periberri/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  Box,
  Button,
  Col,
  defineUiLayer,
  GuiRoot,
  parseColor,
  SceneUi,
  setProjectTheme,
  Text,
  type GuiInspector,
  type VNode,
} from './index.ts';

function open(element: VNode<any>): GuiRoot {
  const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 200, viewportHeight: 100, theme: { buttonBackgroundColor: '#010101' } });
  gui.mount(element);
  gui.render();
  return gui;
}

const fill = (gui: GuiRoot, id: string) => {
  const rect = gui.render().find((command) => command.kind === 'rect' && command.nodeId === id);
  return rect?.kind === 'rect' ? rect.color : undefined;
};

afterEach(() => setProjectTheme(null));

describe('the theme of a project', () => {
  it('wins over the theme of the code, and goes away again', () => {
    const gui = open(<Button id="ok" label="OK" />);
    expect(fill(gui, 'ok')).toEqual(parseColor('#010101'));
    setProjectTheme({ tokens: { buttonBackgroundColor: '#ff0000' } });
    expect(fill(gui, 'ok')).toEqual(parseColor('#ff0000'));
    setProjectTheme(null);
    expect(fill(gui, 'ok')).toEqual(parseColor('#010101'));
  });

  it('restyles an element by its id, also while it is hovered and pressed', () => {
    const gui = open(<Button id="ok" label="OK" style={{ width: 80, height: 40, backgroundColor: '#00ff00' }} />);
    setProjectTheme({
      elements: { ok: { backgroundColor: '#0000ff', hovered: { backgroundColor: '#ffff00' }, pressed: { backgroundColor: '#00ffff' } } },
    });
    expect(fill(gui, 'ok')).toEqual(parseColor('#0000ff'));
    gui.pointerMove(10, 10);
    expect(fill(gui, 'ok')).toEqual(parseColor('#ffff00'));
    gui.pointerDown(10, 10);
    expect(fill(gui, 'ok')).toEqual(parseColor('#00ffff'));
    gui.pointerUp(10, 10);
    expect(fill(gui, 'ok')).toEqual(parseColor('#ffff00'));
  });

  it('says what is wrong with a file', () => {
    expect(() => setProjectTheme([])).toThrow('the file must be a mapping');
    expect(() => setProjectTheme({ elements: { ok: 3 } })).toThrow('elements.ok must be a mapping');
    expect(() => setProjectTheme({ preset: 'nope' })).toThrow('no preset is called "nope"');
  });
});

describe('Button', () => {
  it('takes a style for each state', () => {
    const gui = open(
      <Button
        id="ok"
        style={{ width: 80, height: 40, backgroundColor: '#00ff00' }}
        hoveredStyle={{ backgroundColor: '#ffff00' }}
        pressedStyle={{ backgroundColor: '#00ffff' }}
      />,
    );
    gui.pointerMove(10, 10);
    expect(fill(gui, 'ok')).toEqual(parseColor('#ffff00'));
    gui.pointerDown(10, 10);
    expect(fill(gui, 'ok')).toEqual(parseColor('#00ffff'));
  });
});

describe('defineUiLayer', () => {
  it('gives the layer the props of the scene, with defaults for those missing or of another type', () => {
    const seen: unknown[] = [];
    const Log = defineUiLayer({ rows: t.i32(5), title: 'Log' }, (props) => {
      seen.push(props);
      return null;
    });
    const layers: SceneUiLayerDef[] = [{ id: 'Log', props: { rows: 3, title: 7, extra: 1 } }];
    open(<SceneUi layers={layers} components={{ Log }} />);
    expect(seen).toEqual([{ rows: 3, title: 'Log' }]);
  });
});

describe('the inspector of the GUI', () => {
  beforeAll(enableInspection);
  const inspector = () => getInspector('gui') as GuiInspector;

  it('lists the theme values that change something on the screen', () => {
    const gui = open(<Button id="inspected" label="OK" style={{ backgroundColor: '#123456' }} />);
    gui.unmount();
    const paths = inspector().listThemeReads().map(({ path }) => path);
    expect(paths).toContain('tokens.buttonTextColor');
    expect(paths).not.toContain('tokens.buttonBackgroundColor');
  });

  it('picks what is drawn at a point, with the element that can be restyled first, whether or not it takes the pointer', () => {
    const gui = open(
      <Col id="page" style={{ width: '100%', height: '100%', pointerEvents: 'none' }}>
        <Box id="moved" style={{ position: 'absolute', left: 0, top: 0, width: 50, height: 50, translateX: 100, backgroundColor: '#ff0000' }}>
          <Text>Hi</Text>
        </Box>
      </Col>,
    );
    const [box, text] = inspector().pick(0.505, 0.02);
    expect(text).toMatchObject({ id: null, type: 'text', text: 'Hi', ancestors: ['moved', 'page'] });
    expect(box).toMatchObject({ id: 'moved', style: { backgroundColor: '#ff0000' }, bounds: { left: 0.5, top: 0, width: 0.25, height: 0.5 } });
    expect(inspector().pick(0.1, 0.1)).toEqual([]);
    expect(inspector().find('moved')?.id).toBe('moved');
    gui.unmount();
    expect(inspector().find('moved')).toBeNull();
  });
});
