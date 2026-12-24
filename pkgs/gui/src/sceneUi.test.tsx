import { describe, expect, it } from 'vitest';
import { WorldStore, type SceneUiLayerDef } from '@periberri/core';
import { Box, Button, Dialog, GuiRoot, SceneUi, Text, useState } from './index.ts';

const VIEWPORT = { viewportWidth: 800, viewportHeight: 600 };

function Panel({ label = 'plain' }: { readonly label?: string }) {
  return <Text>{label}</Text>;
}

function mountLayers(
  layers: readonly SceneUiLayerDef[],
  components: Parameters<typeof SceneUi>[0]['components'],
): GuiRoot {
  const root = new GuiRoot({ store: new WorldStore(), ...VIEWPORT });
  root.mount(<SceneUi layers={layers} components={components} />);
  root.render();
  return root;
}

function drawnTexts(root: GuiRoot): string[] {
  return root.getCommands().flatMap((command) => (command.kind === 'text' ? [command.text] : []));
}

describe('SceneUi', () => {
  it('draws layers by zOrder, and later ones in front when it is equal', () => {
    const root = mountLayers(
      [{ id: 'top', zOrder: 5 }, 'first', { id: 'back', zOrder: -1 }, { id: 'second', zOrder: 0 }],
      {
        top: () => <Panel label="top" />,
        first: () => <Panel label="first" />,
        back: () => <Panel label="back" />,
        second: () => <Panel label="second" />,
      },
    );
    expect(drawnTexts(root)).toEqual(['back', 'first', 'second', 'top']);
  });

  it('passes the props of a layer to its component, and none for a layer that is only a name', () => {
    const received: unknown[] = [];
    const Probe = (props: Record<string, unknown>) => {
      received.push(props);
      return null;
    };
    mountLayers([{ id: 'a', props: { label: 'hi', size: 3 } }, 'b'], { a: Probe, b: Probe });
    expect(received).toEqual([{ label: 'hi', size: 3 }, {}]);
  });

  it('leaves out layers with enabled: false, even when they have no component', () => {
    const root = mountLayers([{ id: 'hidden', enabled: false }, 'shown'], { shown: () => <Panel label="shown" /> });
    expect(drawnTexts(root)).toEqual(['shown']);
  });

  it('names the unknown layer and the registered components', () => {
    expect(() => mountLayers(['Minimpa'], { Minimap: Panel, Vitals: Panel })).toThrow(
      /"Minimpa".*Minimap, Vitals/,
    );
    expect(() => mountLayers(['toString'], { Minimap: Panel })).toThrow(/"toString"/);
  });

  it('refuses two layers with the same id', () => {
    expect(() => mountLayers(['hud', { id: 'hud', zOrder: 1 }], { hud: Panel })).toThrow(/"hud" twice/);
  });

  it('keeps the state of the other layers when one is taken out and put back', () => {
    const Counter = ({ id }: { readonly id: string }) => {
      const [count, setCount] = useState(0);
      return <Button id={id} label={`${id}:${count}`} onClick={() => setCount(count + 1)} />;
    };
    const components = { a: Counter, b: Counter };
    const a = { id: 'a', props: { id: 'a' } };
    const b = { id: 'b', props: { id: 'b' }, zOrder: 1 };
    const root = mountLayers([a, b], components);
    const show = (layers: readonly SceneUiLayerDef[]) => {
      root.mount(<SceneUi layers={layers} components={components} />);
      root.render();
      return drawnTexts(root);
    };

    for (const id of ['a', 'b']) {
      root.focus(id);
      root.activateFocused();
    }
    root.render();
    expect(drawnTexts(root)).toEqual(['a:1', 'b:1']);
    expect(show([b])).toEqual(['b:1']);
    expect(show([a, b])).toEqual(['a:0', 'b:1']);
  });

  it('covers the viewport and lets the pointer through to layers behind', () => {
    let clicks = 0;
    const root = mountLayers(['menu', { id: 'overlay', zOrder: 10 }], {
      menu: () => (
        <Box
          id="target"
          interactive
          onClick={() => {
            clicks += 1;
          }}
          style={{ position: 'absolute', left: 0, top: 0, width: '50%', height: '50%' }}
        />
      ),
      overlay: () => <Box id="cover" style={{ width: '100%', height: '100%' }} />,
    });
    expect(root.findNodeById('cover')!.rect).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(root.findNodeById('target')!.rect).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    root.pointerClick(10, 10);
    expect(clicks).toBe(1);
  });

  it('shows a dialog of a back layer in front of every layer', () => {
    const root = mountLayers([{ id: 'menu', zOrder: 0 }, { id: 'hud', zOrder: 100 }], {
      menu: () => (
        <Dialog open title="Quit?">
          <Panel label="dialog" />
        </Dialog>
      ),
      hud: () => <Panel label="hud" />,
    });
    expect(drawnTexts(root).at(-1)).toBe('dialog');
  });
});
