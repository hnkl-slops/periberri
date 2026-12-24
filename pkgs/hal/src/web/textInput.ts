import type { InputDeviceEvent, TextInputField } from '../index.ts';

/** An unseen `<input>` at the caret of a text field in the canvas, which is what an IME and the keyboard of a phone type into. */
export class CanvasTextInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly push: (event: InputDeviceEvent) => void;
  private element: HTMLInputElement | null = null;
  private composing = false;

  constructor(canvas: HTMLCanvasElement, push: (event: InputDeviceEvent) => void) {
    this.canvas = canvas;
    this.push = push;
  }

  get isOpen(): boolean {
    return this.element !== null;
  }

  /** Whether an IME takes the key for itself. Safari sends the Enter that ends a composition after it, with this code. */
  takesKey(e: KeyboardEvent): boolean {
    return this.element !== null && (this.composing || e.isComposing || e.keyCode === 229);
  }

  set(field: TextInputField | null): void {
    if (!field) return this.close();
    const element = this.element ?? this.open();
    element.inputMode = field.kind === 'number' ? 'decimal' : 'text';
    const { left, top } = this.canvas.getBoundingClientRect();
    Object.assign(element.style, {
      left: `${left + field.x}px`,
      top: `${top + field.y}px`,
      height: `${field.height}px`,
    });
  }

  private open(): HTMLInputElement {
    const element = document.createElement('input');
    element.autocomplete = 'off';
    element.autocapitalize = 'off';
    element.spellcheck = false;
    element.setAttribute('aria-label', 'Text field of the game');
    // iOS zooms in on a field with smaller letters.
    element.style.cssText =
      'position:fixed;width:1px;padding:0;border:0;outline:0;margin:0;opacity:0;pointer-events:none;font-size:16px;';
    element.addEventListener('compositionstart', () => {
      this.composing = true;
    });
    element.addEventListener('compositionupdate', (e) => this.push({ type: 'composition', text: e.data }));
    element.addEventListener('compositionend', (e) => {
      this.composing = false;
      this.push({ type: 'composition', text: '' });
      this.commit(e.data);
    });
    element.addEventListener('input', () => {
      if (!this.composing) this.commit(element.value);
    });
    // Beside the canvas, so that both are inside the element that is shown in full screen.
    (this.canvas.parentElement ?? document.body).append(element);
    this.element = element;
    this.composing = false;
    element.focus({ preventScroll: true });
    return element;
  }

  private commit(text: string): void {
    if (this.element) this.element.value = '';
    if (text !== '') this.push({ type: 'text', text });
  }

  private close(): void {
    // Removing the element ends a composition, whose text belongs to no field any more.
    const { element } = this;
    this.element = null;
    element?.remove();
  }
}
