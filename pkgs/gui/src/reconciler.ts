/**
 * Component fiber-slot tree reconciler (`GuiRoot`) bridging TSX components, Hooks,
 * `WorldStore` subscriptions, Flexbox layout, 2D spatial focus navigation, and
 * flat `GuiDrawCommand` emission.
 */

import { isInspectionOn, ProcedureRegistry, type ActionMapStack, type TextTagDef, type WorldStore } from '@periberri/core';
import { beginSpan, endSpan, type InputDevice, registerSpan, type TextInputField } from '@periberri/hal';
import { FocusManager, getNodeCorners } from './focus.ts';
import { loadedFontsVersion } from './fontLoading.ts';
import {
  beginFiberHooks,
  endFiberHooks,
  flushFiberEffects,
  hasPendingFiberUpdates,
  isVNode,
  unmountFiber,
  type FiberNode,
  type HookHostRoot,
  type UiTexts,
} from './hooks.ts';
import { forgetRoot, inspectRoot } from './inspector.ts';
import { emitDrawCommands } from './layout.ts';
import { getProjectTheme, projectThemeVersion } from './projectTheme.ts';
import { uiComponentsVersion } from './uiComponents.ts';
import { computeLayout } from './yogaLayout.ts';
import type { TextPieces } from './textPieces.ts';
import type { GuiThemeTokens } from './theme.ts';
import {
  FRAGMENT_SYMBOL,
  type ComponentFunction,
  type FocusDirection,
  type GuiChild,
  type GuiDrawCommand,
  type GuiRenderTarget,
  type HostNodeProps,
  type GuiStyle,
  type HostNodeType,
  type LayoutNode,
  type VNode,
  type JsxSource,
} from './types.ts';

const RECONCILE_SPAN = registerSpan('gui reconcile');
const LAYOUT_SPAN = registerSpan('gui layout');
const COMMANDS_SPAN = registerSpan('gui commands');

export interface GuiRootOptions {
  readonly store: WorldStore;
  readonly procedures?: ProcedureRegistry;
  /** The tags that the `tags` of a `Text` may name, such as `app.textTags`. */
  readonly textTags?: readonly TextTagDef<any, any>[];
  readonly actionMap?: ActionMapStack;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly renderTarget?: GuiRenderTarget;
  readonly theme?: Partial<GuiThemeTokens>;
  /** `false` for a GUI that is not drawn over the screen, such as one on a panel in a 3D scene. Defaults to `true`. */
  readonly onScreen?: boolean;
}

function flattenChildren(child: GuiChild, out: VNode<any>[]): void {
  if (child === null || child === undefined || typeof child === 'boolean') return;
  if (Array.isArray(child)) {
    for (let i = 0; i < child.length; i++) {
      flattenChildren(child[i]!, out);
    }
    return;
  }
  if (typeof child === 'string' || typeof child === 'number') {
    out.push({
      type: 'text',
      props: { text: String(child) },
      key: null,
    });
    return;
  }
  if (isVNode(child)) {
    if (child.type === FRAGMENT_SYMBOL) {
      const fragProps = child.props as { children?: GuiChild };
      flattenChildren(fragProps.children, out);
    } else {
      out.push(child);
    }
  }
}

/** An element as the code has made it. One in a loop is there as often as the loop runs. */
export interface ElementNode {
  readonly name: string;
  readonly source: JsxSource;
  readonly id: string | null;
  readonly children: readonly ElementNode[];
}

export class GuiRoot implements HookHostRoot {
  readonly store: WorldStore;
  readonly procedures: ProcedureRegistry;
  readonly actionMap: ActionMapStack | null;
  readonly textTags: ReadonlyMap<string, TextTagDef<any, any>>;
  readonly movingTexts = new Set<TextPieces>();
  readonly focusManager = new FocusManager();

  readonly onScreen: boolean;
  /** When it was last rendered, in milliseconds of `performance.now`. */
  renderedAt = 0;
  currentDt = 0;
  theme: Partial<GuiThemeTokens> | null;
  texts: UiTexts | null = null;

  private viewportWidth: number;
  private viewportHeight: number;
  private renderTarget: GuiRenderTarget | null;

  private rootElement: VNode<any> | null = null;
  private rootFiber: FiberNode | null = null;
  private layoutRoot: LayoutNode | null = null;
  private lastCommands: GuiDrawCommand[] = [];
  private dirty = true;
  /** The `loadedFontsVersion` the current layout was measured under. */
  private layoutFontsVersion = -1;
  /** The `projectThemeVersion` the current layout was styled under. */
  private layoutThemeVersion = -1;
  /** The `uiComponentsVersion` the current layout was made with. */
  private layoutComponentsVersion = -1;
  private renderCount = 0;
  /** What `readTextInput` last told the input device. */
  private textInputField: TextInputField | null = null;
  private nextFiberId = 1;

  constructor(options: GuiRootOptions) {
    this.store = options.store;
    this.procedures = options.procedures ?? new ProcedureRegistry();
    this.actionMap = options.actionMap ?? null;
    this.textTags = new Map(options.textTags?.map((tag) => [tag.name, tag]));
    this.viewportWidth = options.viewportWidth ?? 1280;
    this.viewportHeight = options.viewportHeight ?? 720;
    this.renderTarget = options.renderTarget ?? null;
    this.theme = options.theme ?? null;
    this.onScreen = options.onScreen ?? true;
  }

  setTheme(theme: Partial<GuiThemeTokens> | null): void {
    this.theme = theme;
    this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  setViewport(width: number, height: number): void {
    if (this.viewportWidth !== width || this.viewportHeight !== height) {
      this.viewportWidth = width;
      this.viewportHeight = height;
      this.dirty = true;
    }
  }

  setRenderTarget(target: GuiRenderTarget | null): void {
    this.renderTarget = target;
  }

  getViewport(): { readonly width: number; readonly height: number } {
    return { width: this.viewportWidth, height: this.viewportHeight };
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  getCommands(): readonly GuiDrawCommand[] {
    return this.lastCommands;
  }

  getLayoutRoot(): LayoutNode | null {
    return this.layoutRoot;
  }

  getFocusedId(): string | null {
    return this.focusManager.getFocusedId();
  }

  getHoveredId(): string | null {
    return this.focusManager.getHoveredId();
  }

  getPressedId(): string | null {
    return this.focusManager.getPressedId();
  }

  focus(nodeId: string | null): boolean {
    const prev = this.focusManager.getFocusedId();
    const ok = this.focusManager.focus(nodeId);
    if (this.focusManager.getFocusedId() !== prev) {
      this.dirty = true;
    }
    return ok;
  }

  moveFocus(direction: FocusDirection): string | null {
    const prev = this.focusManager.getFocusedId();
    const next = this.focusManager.moveFocus(direction);
    if (next !== prev) {
      this.dirty = true;
    }
    return next;
  }

  activateFocused(): boolean {
    return this.focusManager.activateFocused();
  }

  pointerDown(x: number, y: number, button = 0): boolean {
    const prevFocus = this.focusManager.getFocusedId();
    const prevPressed = this.focusManager.getPressedId();
    const handled = this.focusManager.pointerDown(x, y, button);
    if (this.focusManager.getFocusedId() !== prevFocus || this.focusManager.getPressedId() !== prevPressed) {
      this.dirty = true;
    }
    return handled;
  }

  pointerMove(x: number, y: number): string | null {
    const prev = this.focusManager.getHoveredId();
    const next = this.focusManager.pointerMove(x, y);
    if (next !== prev) {
      this.dirty = true;
    }
    return next;
  }

  pointerUp(x: number, y: number, button = 0): boolean {
    const prevFocus = this.focusManager.getFocusedId();
    const prevPressed = this.focusManager.getPressedId();
    const handled = this.focusManager.pointerUp(x, y, button);
    if (this.focusManager.getFocusedId() !== prevFocus || this.focusManager.getPressedId() !== prevPressed) {
      this.dirty = true;
    }
    return handled;
  }

  pointerWheel(x: number, y: number, deltaY: number): boolean {
    return this.focusManager.pointerWheel(x, y, deltaY);
  }

  /** Whether a text field has the focus, so that the keys are for it and not for the game. */
  get isTyping(): boolean {
    return this.focusManager.getTextField() !== null;
  }

  /**
   * Hands what was typed in this frame to the text field with the focus, and tells `input` where its caret is. Enter and
   * Escape leave the field. Call it once a frame, after the pointer events. `scale` is that of the UI in the window.
   */
  readTextInput(input: InputDevice, scale = 1): void {
    for (const event of input.getFrameEvents()) {
      const field = this.focusManager.getTextField()?.props.textField;
      if (!field) break;
      if (event.type === 'text') field.onText(event.text);
      else if (event.type === 'composition') field.onCompose(event.text);
      else if (event.type === 'keyDown') {
        field.onKey(event.code);
        if (event.code === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Escape') this.focus(null);
      }
    }
    const field = this.findCaret(scale);
    const known = this.textInputField;
    if (
      field?.x === known?.x &&
      field?.y === known?.y &&
      field?.height === known?.height &&
      field?.kind === known?.kind
    ) {
      return;
    }
    this.textInputField = field;
    input.setTextInput(field);
  }

  private findCaret(scale: number): TextInputField | null {
    const node = this.focusManager.getTextField();
    if (!node) return null;
    const stack = [node];
    let caret = node;
    for (let at = stack.pop(); at; at = stack.pop()) {
      if (at.props.isCaret) caret = at;
      stack.push(...at.children);
    }
    const corners = getNodeCorners(caret);
    const [left, top] = [Math.min(...corners.map(({ x }) => x)), Math.min(...corners.map(({ y }) => y))];
    const [right, bottom] = [Math.max(...corners.map(({ x }) => x)), Math.max(...corners.map(({ y }) => y))];
    return {
      x: left * scale,
      y: top * scale,
      width: (right - left) * scale,
      height: (bottom - top) * scale,
      kind: node.props.textField!.kind,
    };
  }

  hitTestInteractive(x: number, y: number): boolean {
    return this.focusManager.hitTestInteractive(x, y);
  }

  pointerClick(x: number, y: number): boolean {
    const prevFocus = this.focusManager.getFocusedId();
    const clicked = this.focusManager.handlePointerClick(x, y);
    if (this.focusManager.getFocusedId() !== prevFocus) {
      this.dirty = true;
    }
    return clicked;
  }

  findNodeById(id: string): LayoutNode | null {
    if (!this.layoutRoot) return null;
    const stack: LayoutNode[] = [this.layoutRoot];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur.id === id) return cur;
      for (let i = cur.children.length - 1; i >= 0; i--) {
        stack.push(cur.children[i]!);
      }
    }
    return null;
  }

  mount(element: VNode<any>): void {
    inspectRoot(this);
    this.rootElement = element;
    this.dirty = true;
  }

  unmount(): void {
    forgetRoot(this);
    if (this.rootFiber) {
      unmountFiber(this.rootFiber);
      this.rootFiber = null;
    }
    this.rootElement = null;
    this.layoutRoot = null;
    this.lastCommands = [];
    this.focusManager.syncTree(null);
    this.dirty = false;
  }

  /**
   * Reconciles the component tree (if dirty, store ticks advanced, or springs are active),
   * computes Flexbox layout, updates spatial focus, and emits `GuiDrawCommand[]`. The letters of text tags move by `dt`.
   */
  render(dt = 0): GuiDrawCommand[] {
    if (!this.rootElement) {
      this.lastCommands = [];
      return this.lastCommands;
    }
    if (isInspectionOn()) this.renderedAt = performance.now();

    const needsUpdate =
      this.dirty ||
      this.layoutFontsVersion !== loadedFontsVersion() ||
      this.layoutThemeVersion !== projectThemeVersion() ||
      this.layoutComponentsVersion !== uiComponentsVersion() ||
      this.rootFiber === null ||
      hasPendingFiberUpdates(this.rootFiber, this.store);

    if (needsUpdate) this.update(this.rootElement, dt);
    for (const text of this.movingTexts) text.advance(dt);

    if (this.renderTarget) {
      this.renderTarget.submitGuiCommands(
        this.lastCommands,
        this.viewportWidth,
        this.viewportHeight,
      );
    }

    return this.lastCommands;
  }

  private update(rootElement: VNode<any>, dt: number): void {
    this.currentDt = dt;
    this.dirty = false;
    this.layoutFontsVersion = loadedFontsVersion();
    this.layoutThemeVersion = projectThemeVersion();
    this.layoutComponentsVersion = uiComponentsVersion();
    this.renderCount += 1;

    beginSpan(RECONCILE_SPAN);
    this.rootFiber = this.reconcileNode(this.rootFiber, rootElement);
    flushFiberEffects(this.rootFiber);
    endSpan(RECONCILE_SPAN);

    beginSpan(LAYOUT_SPAN);
    // Build layout tree from committed host fibers
    const topNodes: LayoutNode[] = [];
    this.collectLayoutNodes(this.rootFiber, null, topNodes);

    if (topNodes.length === 1 && (topNodes[0]!.style.position ?? 'relative') !== 'absolute') {
      this.layoutRoot = topNodes[0]!;
    } else {
      const wrapper: LayoutNode = {
        id: '__gui_root__',
        hostType: 'box',
        style: { width: this.viewportWidth, height: this.viewportHeight, direction: 'column' },
        props: {},
        rect: { x: 0, y: 0, width: this.viewportWidth, height: this.viewportHeight },
        children: topNodes,
        parent: null,
        effectiveOpacity: 1,
        effectiveZIndex: 0,
        scrollY: 0,
        maxScrollY: 0,
      };
      for (let i = 0; i < topNodes.length; i++) {
        topNodes[i]!.parent = wrapper;
      }
      this.layoutRoot = wrapper;
    }

    computeLayout(this.layoutRoot, this.viewportWidth, this.viewportHeight);
    this.focusManager.syncTree(this.layoutRoot);
    endSpan(LAYOUT_SPAN);
    beginSpan(COMMANDS_SPAN);
    this.lastCommands = emitDrawCommands(this.layoutRoot);
    endSpan(COMMANDS_SPAN);
  }

  private createFiber(vnode: VNode<any>): FiberNode {
    return {
      id: `f_${this.nextFiberId++}`,
      key: vnode.key,
      type: vnode.type,
      props: vnode.props as Record<string, unknown>,
      source: vnode.source,
      root: this,
      hooks: [],
      storeSubs: new Map(),
      children: [],
      mounted: true,
    };
  }

  private reconcileNode(existing: FiberNode | null, vnode: VNode<any>): FiberNode {
    let fiber: FiberNode;
    if (existing && existing.type === vnode.type && existing.key === vnode.key) {
      fiber = existing;
      fiber.props = vnode.props as Record<string, unknown>;
      fiber.source = vnode.source;
    } else {
      if (existing) {
        unmountFiber(existing);
      }
      fiber = this.createFiber(vnode);
    }

    const nextVChildren: VNode<any>[] = [];

    if (typeof vnode.type === 'function') {
      const comp = vnode.type as ComponentFunction<any>;
      beginFiberHooks(fiber);
      let rendered: GuiChild;
      try {
        rendered = comp(vnode.props);
      } finally {
        endFiberHooks();
      }
      flattenChildren(rendered, nextVChildren);
    } else if (vnode.type === FRAGMENT_SYMBOL) {
      const props = vnode.props as { children?: GuiChild };
      flattenChildren(props.children, nextVChildren);
    } else {
      // Host node ('box' | 'text' | 'sprite' | 'nineSlice' | 'clip')
      const props = vnode.props as HostNodeProps;
      if (vnode.type !== 'text' && props.children !== undefined) {
        flattenChildren(props.children, nextVChildren);
      }
    }

    fiber.children = this.reconcileChildren(fiber.children, nextVChildren);
    return fiber;
  }

  private reconcileChildren(
    prevChildren: readonly FiberNode[],
    nextVNodes: readonly VNode<any>[],
  ): FiberNode[] {
    const usedPrev = new Uint8Array(prevChildren.length);
    const keyedPrev = new Map<string | number, { fiber: FiberNode; index: number }>();

    for (let i = 0; i < prevChildren.length; i++) {
      const pf = prevChildren[i]!;
      if (pf.key !== null) {
        keyedPrev.set(pf.key, { fiber: pf, index: i });
      }
    }

    const nextFibers: FiberNode[] = new Array(nextVNodes.length);

    for (let i = 0; i < nextVNodes.length; i++) {
      const vn = nextVNodes[i]!;
      let matched: FiberNode | null = null;

      if (vn.key !== null) {
        const hit = keyedPrev.get(vn.key);
        if (hit && usedPrev[hit.index] === 0 && hit.fiber.type === vn.type) {
          usedPrev[hit.index] = 1;
          matched = hit.fiber;
        }
      } else if (i < prevChildren.length && usedPrev[i] === 0) {
        const candidate = prevChildren[i]!;
        if (candidate.key === null && candidate.type === vn.type) {
          usedPrev[i] = 1;
          matched = candidate;
        }
      }

      nextFibers[i] = this.reconcileNode(matched, vn);
    }

    for (let i = 0; i < prevChildren.length; i++) {
      if (usedPrev[i] === 0) {
        unmountFiber(prevChildren[i]!);
      }
    }

    return nextFibers;
  }

  private collectLayoutNodes(
    fiber: FiberNode,
    parent: LayoutNode | null,
    out: LayoutNode[],
    outerSources: NonNullable<LayoutNode['sources']> = [],
  ): void {
    const sources = fiber.source ? [fiber.source, ...outerSources] : outerSources;
    if (typeof fiber.type === 'string') {
      const props = fiber.props as HostNodeProps;
      const layoutNode: LayoutNode = {
        id: props.id ?? fiber.id,
        hostType: fiber.type as HostNodeType,
        style: this.applyElementTheme(props.id, props.style ?? {}),
        props,
        rect: { x: 0, y: 0, width: 0, height: 0 },
        children: [],
        parent,
        effectiveOpacity: 1,
        effectiveZIndex: 0,
        scrollY: props.scrollY ?? 0,
        maxScrollY: 0,
        ...(sources.length > 0 && { sources }),
      };
      for (let i = 0; i < fiber.children.length; i++) {
        this.collectLayoutNodes(fiber.children[i]!, layoutNode, layoutNode.children, sources);
      }
      out.push(layoutNode);
    } else {
      for (let i = 0; i < fiber.children.length; i++) {
        this.collectLayoutNodes(fiber.children[i]!, parent, out, sources);
      }
    }
  }

  /** The JSX of the last frame, with its conditions and loops worked out. Only builds for development know where it is. */
  describeElements(): ElementNode[] {
    const visit = ({ type, source, props, children }: FiberNode): ElementNode[] => {
      const inside = children.flatMap(visit);
      if (!source) return inside;
      return [{ name: typeof type === 'function' ? type.name : String(type), source, id: typeof props['id'] === 'string' ? props['id'] : null, children: inside }];
    };
    return this.rootFiber ? visit(this.rootFiber) : [];
  }

  /** Puts what `ui/theme.yaml` says about the element `id` over the style the code gives it. */
  private applyElementTheme(id: string | undefined, style: GuiStyle): GuiStyle {
    const { elements } = getProjectTheme();
    if (id === undefined || !Object.hasOwn(elements, id)) return style;
    const { hovered, pressed, focused, ...always } = elements[id]!;
    return {
      ...style,
      ...always,
      ...(this.getHoveredId() === id && hovered),
      ...(this.getFocusedId() === id && focused),
      ...(this.getPressedId() === id && pressed),
    };
  }
}
