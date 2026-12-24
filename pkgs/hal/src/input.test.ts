import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeadlessInputDevice } from './index.ts';
import { NativeInputDevice, type NativeFfiBindings } from './native/index.ts';
import { WebInputDevice } from './web/index.ts';

describe('InputDevice frame events', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('records a tap within one frame on HeadlessInputDevice and clears it at endFrame', () => {
    const input = new HeadlessInputDevice();
    input.setMousePosition(10, 20);
    input.setKey('KeyE', true);
    input.setKey('KeyE', true);
    input.setKey('KeyE', false);
    input.setMouseButton(0, true);
    input.setMouseButton(0, false);

    expect(input.isKeyDown('KeyE')).toBe(false);
    expect(input.getFrameEvents()).toEqual([
      { type: 'keyDown', code: 'KeyE', repeat: false },
      { type: 'keyDown', code: 'KeyE', repeat: true },
      { type: 'keyUp', code: 'KeyE' },
      { type: 'mouseDown', button: 0, x: 10, y: 20 },
      { type: 'mouseUp', button: 0, x: 10, y: 20 },
    ]);

    input.setMasked(true);
    expect(input.getFrameEvents()).toEqual([]);
    input.setMasked(false);

    input.endFrame();
    expect(input.getFrameEvents()).toEqual([]);
  });

  it('reads the events that periberri_input_events encodes on NativeInputDevice', () => {
    const encoder = new TextEncoder();
    let pending = 'kd Space\nkr Space\nku Space\nmd 2 12.5 30\nmu 2 1 2.25\nts 7 3 4\nte 7 5 6.5\ntc 8 1 2';
    let calls = 0;
    const ffi = {
      periberri_input_snapshot: () => {},
      periberri_input_keys: () => 0,
      periberri_input_events: (out: Uint8Array) => {
        calls += 1;
        const bytes = encoder.encode(pending);
        if (bytes.length > out.length) return bytes.length;
        out.set(bytes);
        pending = '';
        return bytes.length;
      },
      periberri_input_touches: () => 0,
    } as unknown as NativeFfiBindings;
    const input = new NativeInputDevice(ffi);

    input.poll();
    expect(input.getFrameEvents()).toEqual([
      { type: 'keyDown', code: 'Space', repeat: false },
      { type: 'keyDown', code: 'Space', repeat: true },
      { type: 'keyUp', code: 'Space' },
      { type: 'mouseDown', button: 2, x: 12.5, y: 30 },
      { type: 'mouseUp', button: 2, x: 1, y: 2.25 },
      { type: 'touchStart', id: 7, x: 3, y: 4 },
      { type: 'mouseDown', button: 0, x: 3, y: 4 },
      { type: 'touchEnd', id: 7, x: 5, y: 6.5 },
      { type: 'mouseUp', button: 0, x: 5, y: 6.5 },
      { type: 'touchCancel', id: 8, x: 1, y: 2 },
    ]);

    // A frame's events outgrowing the buffer are fetched again with a larger one.
    pending = Array.from({ length: 200 }, (_, i) => `kd Key${i}`).join('\n');
    input.endFrame();
    calls = 0;
    input.poll();
    expect(calls).toBe(2);
    expect(input.getFrameEvents()).toHaveLength(200);
  });

  it('reads the fingers that periberri_input_touches writes on NativeInputDevice', () => {
    let fingers = [7, 12.5, 30, 1, 9, 200, 40, 0.25];
    const input = new NativeInputDevice({
      periberri_input_snapshot: () => {},
      periberri_input_keys: () => 0,
      periberri_input_events: () => 0,
      periberri_input_touches: (out: Uint8Array) => {
        new Float64Array(out.buffer, out.byteOffset, fingers.length).set(fingers);
        return fingers.length / 4;
      },
    } as unknown as NativeFfiBindings);

    input.poll();
    expect(input.getTouches()).toEqual([
      { id: 7, x: 12.5, y: 30, pressure: 1 },
      { id: 9, x: 200, y: 40, pressure: 0.25 },
    ]);
    input.setMasked(true);
    expect(input.getTouches()).toEqual([]);
    input.setMasked(false);

    fingers = [];
    input.poll();
    expect(input.getTouches()).toEqual([]);
  });

  it('records fingers that come and go on HeadlessInputDevice', () => {
    const input = new HeadlessInputDevice();
    const first = { id: 1, x: 10, y: 20, pressure: 1 };
    input.setTouches([first]);
    input.setTouches([{ ...first, x: 15 }, { id: 2, x: 50, y: 60, pressure: 1 }]);
    input.setTouches([{ id: 2, x: 50, y: 60, pressure: 1 }]);
    expect(input.getFrameEvents()).toEqual([
      { type: 'touchStart', id: 1, x: 10, y: 20 },
      { type: 'touchStart', id: 2, x: 50, y: 60 },
      { type: 'touchEnd', id: 1, x: 15, y: 20 },
    ]);
  });

  it('follows each finger on WebInputDevice', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', new EventTarget());
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 100, top: 50 }),
    }) as unknown as HTMLCanvasElement;
    const input = new WebInputDevice(canvas);
    const touch = (type: string, ...changed: Array<[identifier: number, clientX: number, clientY: number]>) =>
      canvas.dispatchEvent(
        Object.assign(new Event(type), {
          changedTouches: changed.map(([identifier, clientX, clientY]) => ({ identifier, clientX, clientY, force: 0 })),
        }),
      );

    touch('touchstart', [0, 110, 70], [1, 200, 90]);
    touch('touchmove', [0, 120, 75]);
    expect(input.getTouches()).toEqual([
      { id: 0, x: 20, y: 25, pressure: 1 },
      { id: 1, x: 100, y: 40, pressure: 1 },
    ]);
    touch('touchend', [0, 121, 76]);
    touch('touchcancel', [1, 200, 90]);
    // A tap within one frame is over before the game could see it in `getTouches`.
    touch('touchstart', [2, 101, 51]);
    touch('touchend', [2, 101, 51]);
    expect(input.getTouches()).toEqual([]);

    touch('touchstart', [3, 130, 60]);
    win.dispatchEvent(new Event('blur'));
    touch('touchmove', [3, 131, 61]);
    touch('touchend', [3, 131, 61]);
    expect(input.getTouches()).toEqual([]);
    expect(input.getFrameEvents().filter((event) => event.type.startsWith('touch'))).toEqual([
      { type: 'touchStart', id: 0, x: 10, y: 20 },
      { type: 'touchStart', id: 1, x: 100, y: 40 },
      { type: 'touchEnd', id: 0, x: 21, y: 26 },
      { type: 'touchCancel', id: 1, x: 100, y: 40 },
      { type: 'touchStart', id: 2, x: 1, y: 1 },
      { type: 'touchEnd', id: 2, x: 1, y: 1 },
      { type: 'touchStart', id: 3, x: 30, y: 10 },
      { type: 'touchCancel', id: 3, x: 30, y: 10 },
    ]);
  });

  it('lets the first finger outside the touch areas act as the mouse on WebInputDevice', () => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    }) as unknown as HTMLCanvasElement;
    const input = new WebInputDevice(canvas);
    const touch = (type: string, identifier: number, clientX: number, clientY: number) => {
      const event = Object.assign(new Event(type, { cancelable: true }), {
        changedTouches: [{ identifier, clientX, clientY, force: 0 }],
      });
      canvas.dispatchEvent(event);
      return event;
    };
    input.setTouchAreas([{ x: 50, y: 50, radius: 20 }]);

    // Otherwise the browser reports a mouse of its own after a tap.
    expect(touch('touchstart', 0, 55, 55).defaultPrevented).toBe(true);
    expect(input.isMouseButtonDown(0)).toBe(false);
    touch('touchstart', 1, 200, 100);
    touch('touchstart', 2, 300, 100);
    touch('touchmove', 1, 210, 110);
    expect([input.isMouseButtonDown(0), input.mouseX, input.mouseY]).toEqual([true, 210, 110]);
    touch('touchend', 2, 300, 100);
    expect(input.isMouseButtonDown(0)).toBe(true);
    touch('touchend', 1, 211, 111);
    expect(input.isMouseButtonDown(0)).toBe(false);
    expect(input.getFrameEvents().filter((event) => event.type.startsWith('mouse'))).toEqual([
      { type: 'mouseDown', button: 0, x: 200, y: 100 },
      { type: 'mouseUp', button: 0, x: 211, y: 111 },
    ]);
  });

  it('records DOM events on WebInputDevice and prevents only the defaults the game takes over', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', new EventTarget());
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 100, top: 50 }),
    }) as unknown as HTMLCanvasElement;
    const input = new WebInputDevice(canvas);

    const keyEvent = (type: string, code: string, modifiers: { ctrlKey?: boolean; repeat?: boolean } = {}) => {
      const ev = Object.assign(new Event(type, { cancelable: true }), {
        code,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
        ...modifiers,
      });
      win.dispatchEvent(ev);
      return ev;
    };
    const mouseEvent = (target: EventTarget, type: string, button: number) => {
      const ev = Object.assign(new Event(type, { cancelable: true }), { button, clientX: 110, clientY: 70 });
      target.dispatchEvent(ev);
      return ev;
    };

    input.preventBrowserDefaults({
      keys: [{ code: 'Tab' }, { code: 'Space' }, { code: 'ArrowUp' }, { code: 'KeyS', ctrl: true }],
      contextMenu: true,
    });

    expect(keyEvent('keydown', 'Tab').defaultPrevented).toBe(true);
    expect(keyEvent('keydown', 'Space').defaultPrevented).toBe(true);
    expect(keyEvent('keydown', 'ArrowUp').defaultPrevented).toBe(true);
    expect(keyEvent('keydown', 'KeyS', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(keyEvent('keydown', 'KeyS').defaultPrevented).toBe(false);
    expect(keyEvent('keydown', 'KeyS', { repeat: true }).defaultPrevented).toBe(false);
    expect(keyEvent('keyup', 'KeyS').defaultPrevented).toBe(false);
    expect(mouseEvent(canvas, 'contextmenu', 2).defaultPrevented).toBe(true);
    mouseEvent(canvas, 'mousedown', 2);
    mouseEvent(win, 'mouseup', 2);

    expect(input.getFrameEvents().slice(4)).toEqual([
      { type: 'keyDown', code: 'KeyS', repeat: false },
      { type: 'keyDown', code: 'KeyS', repeat: true },
      { type: 'keyUp', code: 'KeyS' },
      { type: 'mouseDown', button: 2, x: 10, y: 20 },
      { type: 'mouseUp', button: 2, x: 10, y: 20 },
    ]);

    input.endFrame();
    expect(input.getFrameEvents()).toEqual([]);

    input.preventBrowserDefaults({});
    expect(keyEvent('keydown', 'Tab').defaultPrevented).toBe(false);
    expect(mouseEvent(canvas, 'contextmenu', 2).defaultPrevented).toBe(false);
    input.destroy();
  });

  it('releases keys on WebInputDevice whose keyup the browser never sends', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      requestPointerLock: () => Promise.reject(new Error('no user gesture')),
    }) as unknown as HTMLCanvasElement;
    const input = new WebInputDevice(canvas);
    const key = (type: string, code: string) =>
      win.dispatchEvent(
        Object.assign(new Event(type), { code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false }),
      );

    // A key pressed while another window had focus has no press to end.
    key('keyup', 'KeyE');
    expect(input.getFrameEvents()).toEqual([]);

    // Cmd+F on macOS: the keyup of F never comes.
    key('keydown', 'ShiftLeft');
    key('keydown', 'MetaLeft');
    key('keydown', 'KeyF');
    key('keyup', 'MetaLeft');
    expect(input.getPressedKeys()).toEqual(['ShiftLeft']);
    expect(input.getFrameEvents().slice(3)).toEqual([
      { type: 'keyUp', code: 'MetaLeft' },
      { type: 'keyUp', code: 'KeyF' },
    ]);
    // A browser that does send the keyup of F later does not release it twice.
    key('keyup', 'KeyF');
    expect(input.getFrameEvents()).toHaveLength(5);
    input.endFrame();

    canvas.dispatchEvent(Object.assign(new Event('mousemove'), { clientX: 3, clientY: 4, movementX: 0, movementY: 0 }));
    canvas.dispatchEvent(Object.assign(new Event('mousedown'), { button: 0, clientX: 3, clientY: 4 }));
    win.dispatchEvent(new Event('blur'));
    expect(input.getPressedKeys()).toEqual([]);
    expect(input.isMouseButtonDown(0)).toBe(false);
    expect(input.getFrameEvents().slice(1)).toEqual([
      { type: 'keyUp', code: 'ShiftLeft' },
      { type: 'mouseUp', button: 0, x: 3, y: 4 },
    ]);

    // A refused pointer lock is handled instead of left as an unhandled rejection.
    input.requestPointerLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalledOnce();
    input.destroy();
  });

  it('keeps held keys on Windows Meta release and leaves text fields their keys on WebInputDevice', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('navigator', { platform: 'Win32' });
    class FakeHTMLElement extends EventTarget {
      isContentEditable = false;
    }
    class FakeHTMLInputElement extends FakeHTMLElement {}
    vi.stubGlobal('HTMLElement', FakeHTMLElement);
    vi.stubGlobal('HTMLInputElement', FakeHTMLInputElement);
    vi.stubGlobal('HTMLTextAreaElement', class extends FakeHTMLElement {});
    vi.stubGlobal('HTMLSelectElement', class extends FakeHTMLElement {});
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    }) as unknown as HTMLCanvasElement;
    const input = new WebInputDevice(canvas);
    input.preventBrowserDefaults({ keys: [{ code: 'Space' }] });
    const key = (type: string, code: string, target?: EventTarget) => {
      const ev = Object.assign(new Event(type, { cancelable: true }), {
        code,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
      });
      if (target) Object.defineProperty(ev, 'target', { value: target });
      win.dispatchEvent(ev);
      return ev;
    };

    key('keydown', 'MetaLeft');
    key('keydown', 'KeyW');
    key('keyup', 'MetaLeft');
    expect(input.getPressedKeys()).toEqual(['KeyW']);

    expect(key('keydown', 'Space', new FakeHTMLInputElement()).defaultPrevented).toBe(false);
    expect(key('keydown', 'Space', new FakeHTMLElement()).defaultPrevented).toBe(true);
    input.destroy();
  });
});
