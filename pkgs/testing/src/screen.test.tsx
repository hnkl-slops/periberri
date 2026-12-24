import { describe, expect, it } from 'vitest';
import { defineGame } from '@periberri/core';
import { Box, Button, GuiRoot, ScrollView, Slider, Text, useState, type VNode } from '@periberri/gui';
import { createHeadlessHal, startGame } from './index.ts';

/** Starts a game that shows `element` at half its size, in a window of 400 by 200, and passes it the pointer. */
function startGui(element: VNode<any>) {
  let gui: GuiRoot | undefined;
  const game = defineGame({
    onInit: ({ store }) => {
      gui = new GuiRoot({ store, viewportWidth: 800, viewportHeight: 400 });
      gui.mount(element);
    },
    onRender: ({ hal }) => {
      const { input } = hal!;
      gui!.pointerMove(input.mouseX * 2, input.mouseY * 2);
      for (const event of input.getFrameEvents()) {
        if (event.type === 'mouseDown') gui!.pointerDown(event.x * 2, event.y * 2, event.button);
        if (event.type === 'mouseUp') gui!.pointerUp(event.x * 2, event.y * 2, event.button);
      }
      if (input.wheelDeltaY !== 0) gui!.pointerWheel(input.mouseX * 2, input.mouseY * 2, input.wheelDeltaY);
      gui!.render();
    },
  });
  return startGame(game, { hal: createHeadlessHal({ width: 400, height: 200 }) });
}

const at = (left: number, top: number, width: number, height: number) => ({ position: 'absolute', left, top, width, height }) as const;

function Counter({ id = 'counter', disabled = false }: { readonly id?: string; readonly disabled?: boolean }) {
  const [count, setCount] = useState(0);
  return <Button id={id} disabled={disabled} label={`count ${count}`} onClick={() => setCount(count + 1)} style={at(200, 100, 200, 80)} />;
}

describe('screen', () => {
  it('finds elements by text and id, at their place in the window', () => {
    const { screen } = startGui(<Counter />);
    expect(screen.getById('counter')).toMatchObject({ x: 150, y: 70, width: 100, height: 40, disabled: false });
    expect(screen.getByText('count 0')).toMatchObject({ type: 'text', text: 'count 0' });
    expect(screen.getByText(/^count/).text).toBe('count 0');
    expect(screen.queryByText('count')).toBeNull();
    expect(screen.queryById('nothing')).toBeNull();
  });

  it('tells what is on the screen when it finds nothing, or too much', () => {
    const { screen } = startGui(<Box><Text>yes</Text><Text>no</Text><Text>no</Text></Box>);
    expect(() => screen.getByText('maybe')).toThrow('No element with the text "maybe" on the screen. Its texts: "yes", "no", "no"');
    expect(() => screen.getById('x')).toThrow('No element with the id "x"');
    expect(() => screen.queryByText('no')).toThrow('2 elements with the text "no"');
    expect(screen.getAllByText('no')).toHaveLength(2);
    expect(() => screen.getAllByText('maybe')).toThrow('No element');
  });

  it('leaves out what the player cannot see', () => {
    const { screen } = startGui(
      <Box style={{ width: 800, height: 400 }}>
        <Box style={{ opacity: 0 }}><Text>transparent</Text></Box>
        <Box style={at(900, 0, 100, 50)}><Text>outside</Text></Box>
        <Box style={{ ...at(0, 0, 100, 50), overflow: 'hidden' }}><Box style={at(0, 60, 100, 50)}><Text>cut off</Text></Box></Box>
        <Text>seen</Text>
      </Box>,
    );
    expect(screen.listTexts()).toEqual(['seen']);
  });

  it('shows only the game of its own driver', () => {
    const first = startGui(<Text>first</Text>);
    const second = startGui(<Text>second</Text>);
    expect(second.screen.listTexts()).toEqual(['second']);
    first.frame();
    expect(first.screen.listTexts()).toEqual(['first']);
  });

  it('is empty for a game without a GUI', () => {
    const { screen } = startGame(defineGame({}));
    expect(() => screen.getByText('hello')).toThrow('Its texts: none');
  });
});

describe('the pointer', () => {
  it('clicks a button, by the button or by its label', () => {
    const { screen, click } = startGui(<Counter />);
    click(screen.getById('counter'));
    click(screen.getByText('count 1'));
    expect(screen.listTexts()).toEqual(['count 2']);
  });

  it('refuses to click what another element covers', () => {
    const { screen, click } = startGui(
      <Box style={{ width: 800, height: 400 }}>
        <Counter />
        <Box id="shade" interactive style={{ ...at(0, 0, 800, 400), backgroundColor: '#000000' }} />
      </Box>,
    );
    expect(() => click(screen.getByText('count 0'))).toThrow('"count 0" cannot be clicked, because "shade" lies in front of it');
  });

  it('clicks through what does not take the pointer', () => {
    const { screen, click } = startGui(
      <Box style={{ width: 800, height: 400 }}>
        <Counter />
        <Box style={{ ...at(0, 0, 800, 400), backgroundColor: '#00000080', pointerEvents: 'none' }} />
      </Box>,
    );
    click(screen.getById('counter'));
    expect(screen.listTexts()).toEqual(['count 1']);
  });

  it('lets a disabled button in front of another element ignore the click', () => {
    const { screen, click } = startGui(
      <Box style={{ width: 800, height: 400 }}>
        <Box id="behind" interactive style={at(0, 0, 800, 400)} />
        <Counter disabled />
      </Box>,
    );
    expect(screen.getByText('count 0').disabled).toBe(true);
    click(screen.getByText('count 0'));
    expect(screen.listTexts()).toEqual(['count 0']);
  });

  it('hovers, drags and scrolls', () => {
    const Panel = () => {
      const [hovered, setHovered] = useState(false);
      const [volume, setVolume] = useState(0);
      return (
        <Box style={{ width: 800, height: 400 }}>
          <Box id="tip" onHover={setHovered} style={{ ...at(0, 0, 100, 50), backgroundColor: '#ffffff' }} />
          <Text>{hovered ? 'hovered' : 'idle'}</Text>
          <Box style={at(0, 100, 200, 40)}><Slider id="volume" value={volume} min={0} max={100} onChange={setVolume} style={{ width: 200 }} /></Box>
          <Text>{`volume ${Math.round(volume)}`}</Text>
          <Box style={at(400, 0, 200, 100)}>
            <ScrollView id="list" style={{ width: 200, height: 100 }}>
              {Array.from({ length: 10 }, (_, i) => <Box key={i} style={{ height: 50, flexShrink: 0 }}><Text>{`row ${i}`}</Text></Box>)}
            </ScrollView>
          </Box>
        </Box>
      );
    };
    const { screen, hover, drag, scroll } = startGui(<Panel />);
    hover(screen.getById('tip'));
    expect(screen.queryByText('hovered')).not.toBeNull();

    const slider = screen.getById('volume');
    drag(slider, { x: slider.x + slider.width, y: slider.y });
    expect(screen.queryByText('volume 100')).not.toBeNull();

    expect(screen.queryByText('row 9')).toBeNull();
    scroll(screen.getById('list'), 1000);
    expect(screen.queryByText('row 9')).not.toBeNull();
    expect(screen.queryByText('row 0')).toBeNull();
  });
});
