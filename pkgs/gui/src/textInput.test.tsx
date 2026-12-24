import { WorldStore } from '@periberri/core';
import { HeadlessInputDevice } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import { Box, Col, GuiRoot, NumberInput, TextInput, type TextInputProps, useState } from './index.ts';

/** A screen with one field, on which a frame hands over the input and draws, as `GameUi` does. */
function open(field: (value: string, set: (value: string) => void) => ReturnType<typeof TextInput>, initial = '') {
  const input = new HeadlessInputDevice();
  const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
  const kept = { value: initial };
  const Screen = () => {
    const [value, setValue] = useState(initial);
    kept.value = value;
    return (
      <Col style={{ position: 'absolute', left: 20, top: 30 }}>
        {field(value, setValue)}
        <Box id="empty" style={{ width: 50, height: 50 }} />
      </Col>
    );
  };
  gui.mount(<Screen />);
  const frame = (): void => {
    gui.readTextInput(input, 2);
    input.endFrame();
    gui.render();
  };
  const press = (id: string, share = 0.5): void => {
    const { x, y, width, height } = gui.findNodeById(id)!.rect;
    gui.pointerDown(x + width * share, y + height / 2);
    gui.pointerUp(x + width * share, y + height / 2);
    frame();
    frame();
  };
  const key = (...codes: Parameters<HeadlessInputDevice['setKey']>[0][]): void => {
    for (const code of codes) {
      input.setKey(code, true);
      input.setKey(code, false);
    }
    frame();
    frame();
  };
  const type = (text: string): void => {
    input.typeText(text);
    frame();
    frame();
  };
  gui.render();
  return { gui, input, kept, frame, press, key, type };
}

const nameField = (props: Partial<TextInputProps> = {}) => (value: string, set: (value: string) => void) => (
  <TextInput id="name" value={value} onChange={set} {...props} />
);

describe('TextInput', () => {
  it('takes what is typed only while it has the focus, and tells the device where the caret is', () => {
    const { gui, input, kept, press, type } = open(nameField());
    type('no');
    expect(kept.value).toBe('');
    expect(input.textField).toBeNull();

    press('name');
    expect(gui.isTyping).toBe(true);
    const start = input.textField!;
    expect(start).toMatchObject({ kind: 'text' });
    type('ab');
    expect(kept.value).toBe('ab');
    expect(input.textField!.x).toBeGreaterThan(start.x);

    press('empty');
    expect(gui.isTyping).toBe(false);
    expect(input.textField).toBeNull();
  });

  it('edits at the caret, and keeps up with several keys in one frame', () => {
    const { input, kept, frame, press, key, type } = open(nameField(), '漢字😀');
    press('name', 0.95);
    key('ArrowLeft', 'Backspace');
    expect(kept.value).toBe('漢😀');
    input.typeText('a');
    input.typeText(' b');
    frame();
    frame();
    expect(kept.value).toBe('漢a b😀');
    key('Home', 'Delete', 'End');
    type('!');
    expect(kept.value).toBe('a b😀!');
  });

  it('shows what an IME composes without taking it in, and puts the text it becomes in its place', () => {
    const { gui, input, kept, frame, press } = open(nameField(), 'x');
    press('name', 0.95);
    input.composeText('かん');
    frame();
    frame();
    expect(kept.value).toBe('x');
    const shown = (): string =>
      gui.getCommands().flatMap((command) => (command.kind === 'text' ? [command.text] : [])).join('');
    expect(shown()).toBe('xかん');
    input.composeText('');
    input.typeText('漢');
    frame();
    frame();
    expect([kept.value, shown()]).toEqual(['x漢', 'x漢']);
  });

  it('submits with Enter, and refuses what is too long or not accepted', () => {
    const submitted: string[] = [];
    const { gui, kept, press, key, type } = open(
      nameField({ maxLength: 3, accepts: (text) => !text.includes('z'), onSubmit: (text) => submitted.push(text) }),
    );
    press('name');
    type('ab');
    type('z');
    type('cd');
    type('c');
    expect(kept.value).toBe('abc');
    key('Enter');
    expect(submitted).toEqual(['abc']);
    expect(gui.isTyping).toBe(false);
  });
});

describe('NumberInput', () => {
  const openNumber = (step = 1) => {
    const changes: number[] = [];
    const opened = open(
      (value, set) => (
        <NumberInput
          id="bots"
          value={Number(value)}
          min={0}
          max={100}
          step={step}
          onChange={(next) => {
            changes.push(next);
            set(String(next));
          }}
        />
      ),
      '30',
    );
    return { ...opened, changes };
  };

  it('takes a typed number once the field is left, within its limits', () => {
    const { input, changes, press, key, type } = openNumber();
    press('bots-value');
    expect(input.textField?.kind).toBe('number');
    type('10');
    type('0');
    expect(changes).toEqual([]);
    key('Enter');
    expect(changes).toEqual([100]);

    press('bots-value');
    type('999');
    press('empty');
    expect(changes).toEqual([100]);

    press('bots-value');
    type('-5x');
    type('４２');
    press('bots-inc');
    expect(changes).toEqual([100, 42, 43]);
  });

  it('keeps the number when the field is left empty', () => {
    const { changes, press, key } = openNumber();
    press('bots-value');
    key('Backspace', 'Enter');
    expect(changes).toEqual([]);
  });

  it('takes a decimal point only with a step below one', () => {
    const { changes, press, key, type } = openNumber(0.5);
    press('bots-value');
    type('2.5');
    key('Escape');
    expect(changes).toEqual([2.5]);
  });
});
