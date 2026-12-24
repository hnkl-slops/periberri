/**
 * PerryTS-compatible Fiber-Slot Hooks and World Store Unidirectional Hooks for `@periberri/gui`.
 *
 * - Ephemeral UI state (`useState`, `useMemo`, `useRef`, `useEffect`, `useSpring`) lives strictly
 *   on the component fiber's slot array and NEVER dirties `WorldStore`.
 * - Persistent / simulation state (`useResource`, `useTable`, `useProcedure`) subscribes to
 *   `WorldStore` via monotonic `changedTick` (zero `Proxy` overhead).
 * - Logical input actions (`useAction`) read from `ActionMapStack`.
 */

import {
  ProcedureRegistry,
  type ActionMapStack,
  type InferRow,
  type ProcedureDef,
  type ResourceDef,
  type SchemaInput,
  type TableDef,
  type TableStorage,
  type TextTagDef,
  type WorldStore,
} from '@periberri/core';
import { TextPieces } from './textPieces.ts';
import type { ComponentFunction, GuiTextTagSpan, HostNodeType, JsxSource, LayoutNode, VNode } from './types.ts';
import {
  GuiThemeJsonResource,
  mergeGuiTheme,
  resolveGuiThemeFromRecord,
  type GuiThemeTokens,
} from './theme.ts';
import { getProjectTheme } from './projectTheme.ts';
import { recordThemeReads } from './themeReads.ts';
import { IMAGE_FILE_FORMATS } from './imageFiles.ts';

/** The tokens that name files. */
const THEME_FILES = { 'tokens.panelFrameTexture': IMAGE_FILE_FORMATS, 'tokens.buttonFrameTexture': IMAGE_FILE_FORMATS };

export interface SpringConfig {
  readonly stiffness?: number;
  readonly damping?: number;
  readonly mass?: number;
  readonly precision?: number;
}

export interface ActionHookState {
  readonly down: boolean;
  readonly justPressed: boolean;
  readonly justReleased: boolean;
  readonly axis: number;
}

export interface StateHookSlot<T = unknown> {
  readonly kind: 'state';
  value: T;
  readonly setter: (next: T | ((prev: T) => T)) => void;
}

export interface MemoHookSlot<T = unknown> {
  readonly kind: 'memo';
  value: T;
  deps: readonly unknown[];
}

export interface RefHookSlot<T = unknown> {
  readonly kind: 'ref';
  readonly ref: { current: T };
}

export interface EffectHookSlot {
  readonly kind: 'effect';
  deps: readonly unknown[] | undefined;
  effect: () => void | (() => void);
  cleanup: (() => void) | null;
  shouldRun: boolean;
}

export interface SpringHookSlot {
  readonly kind: 'spring';
  value: number;
  velocity: number;
  target: number;
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
  settled: boolean;
}

export interface ActionHookSlot {
  readonly kind: 'action';
  name: string;
  /** What the component was last rendered with. */
  seen: ActionHookState;
}

export type HookSlot =
  | StateHookSlot<any>
  | MemoHookSlot<any>
  | RefHookSlot<any>
  | EffectHookSlot
  | SpringHookSlot
  | ActionHookSlot;

export interface StoreSubscription {
  readonly def: ResourceDef<any> | TableDef<any>;
  lastTick: number;
  unsubscribe: (() => void) | null;
}

/** Gives the texts of `locales/`, as `LocaleTexts` of `@periberri/dialogue` does. */
export interface UiTexts {
  /** `false` while the texts are being loaded. */
  readonly ready?: boolean;
  get(id: string, vars?: Readonly<Record<string, string | number>>): string;
}

export interface HookHostRoot {
  readonly store: WorldStore;
  readonly procedures: ProcedureRegistry;
  readonly actionMap: ActionMapStack | null;
  readonly currentDt: number;
  readonly textTags: ReadonlyMap<string, TextTagDef<any, any>>;
  /** The texts whose motions go on with each frame. */
  readonly movingTexts: Set<TextPieces>;
  readonly theme: Partial<GuiThemeTokens> | null;
  /** What `useUiTexts` reads. `SceneUi` sets it. */
  texts: UiTexts | null;
  markDirty(): void;
  getFocusedId(): string | null;
  getHoveredId(): string | null;
  getPressedId(): string | null;
  findNodeById(id: string): LayoutNode | null;
}

export interface FiberNode {
  readonly id: string;
  readonly key: string | number | null;
  type: HostNodeType | ComponentFunction<any> | symbol;
  props: Record<string, unknown>;
  source?: JsxSource;
  readonly root: HookHostRoot;
  readonly hooks: HookSlot[];
  readonly storeSubs: Map<string, StoreSubscription>;
  children: FiberNode[];
  mounted: boolean;
}

// Active render cursor (strictly synchronous, restored in finally block)
let activeFiber: FiberNode | null = null;
let activeHookIndex = 0;

export function beginFiberHooks(fiber: FiberNode): void {
  activeFiber = fiber;
  activeHookIndex = 0;
}

export function endFiberHooks(): void {
  activeFiber = null;
  activeHookIndex = 0;
}

function getActiveFiber(hookName: string): FiberNode {
  if (!activeFiber) {
    throw new Error(`${hookName}() may only be called during a @periberri/gui component render`);
  }
  return activeFiber;
}

function claimHookSlot(hookName: string): { fiber: FiberNode; idx: number } {
  const fiber = getActiveFiber(hookName);
  const idx = activeHookIndex++;
  return { fiber, idx };
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (prev === undefined || next === undefined) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

/**
 * Ephemeral component-local state stored in the fiber's hook slot array.
 * Compatible with PerryTS closure constraints (no outer `let` variable mutation).
 */
export function useState<T>(
  initial: T | (() => T),
): readonly [T, (next: T | ((prev: T) => T)) => void] {
  const { fiber, idx } = claimHookSlot('useState');
  let slot = fiber.hooks[idx] as StateHookSlot<T> | undefined;
  if (!slot) {
    const initialVal = typeof initial === 'function' ? (initial as () => T)() : initial;
    const created: StateHookSlot<T> = {
      kind: 'state',
      value: initialVal,
      setter: (next: T | ((prev: T) => T)) => {
        const computed =
          typeof next === 'function' ? (next as (prev: T) => T)(created.value) : next;
        if (!Object.is(created.value, computed)) {
          created.value = computed;
          fiber.root.markDirty();
        }
      },
    };
    fiber.hooks[idx] = created;
    slot = created;
  }
  return [slot.value, slot.setter] as const;
}

/**
 * Memoizes a derived value in the fiber's hook slot array until `deps` change.
 */
export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
  const { fiber, idx } = claimHookSlot('useMemo');
  const existing = fiber.hooks[idx] as MemoHookSlot<T> | undefined;
  if (!existing) {
    const value = factory();
    fiber.hooks[idx] = { kind: 'memo', value, deps: [...deps] };
    return value;
  }
  if (depsChanged(existing.deps, deps)) {
    existing.value = factory();
    existing.deps = [...deps];
  }
  return existing.value;
}

/**
 * Persists a mutable ref container across renders without triggering re-renders.
 */
export function useRef<T>(initial: T): { current: T } {
  const { fiber, idx } = claimHookSlot('useRef');
  let slot = fiber.hooks[idx] as RefHookSlot<T> | undefined;
  if (!slot) {
    slot = { kind: 'ref', ref: { current: initial } };
    fiber.hooks[idx] = slot;
  }
  return slot.ref;
}

/**
 * Schedules a post-commit side effect with optional cleanup function.
 */
export function useEffect(
  effect: () => void | (() => void),
  deps?: readonly unknown[],
): void {
  const { fiber, idx } = claimHookSlot('useEffect');
  const existing = fiber.hooks[idx] as EffectHookSlot | undefined;
  if (!existing) {
    fiber.hooks[idx] = {
      kind: 'effect',
      deps: deps ? [...deps] : undefined,
      effect,
      cleanup: null,
      shouldRun: true,
    };
    return;
  }
  if (deps === undefined || depsChanged(existing.deps, deps)) {
    existing.deps = deps ? [...deps] : undefined;
    existing.effect = effect;
    existing.shouldRun = true;
  }
}

/** The pieces of a text that is typed or has tags, which move while the component is there. */
export function useTextPieces(text: string, tags: readonly GuiTextTagSpan[], visibleChars: number): TextPieces {
  const { root } = getActiveFiber('useTextPieces');
  const pieces = useMemo(() => new TextPieces(root.textTags), [root]);
  useEffect(() => {
    root.movingTexts.add(pieces);
    return () => {
      root.movingTexts.delete(pieces);
    };
  }, [root, pieces]);
  pieces.setText(text, tags, visibleChars);
  return pieces;
}

/**
 * Damped spring animation hook stepped smoothly by `dt` on each GUI frame.
 */
export function useSpring(target: number, config?: SpringConfig): number {
  const { fiber, idx } = claimHookSlot('useSpring');
  const stiffness = config?.stiffness ?? 180;
  const damping = config?.damping ?? 24;
  const mass = config?.mass ?? 1;
  const precision = config?.precision ?? 0.001;

  let slot = fiber.hooks[idx] as SpringHookSlot | undefined;
  if (!slot) {
    slot = {
      kind: 'spring',
      value: target,
      velocity: 0,
      target,
      stiffness,
      damping,
      mass,
      precision,
      settled: true,
    };
    fiber.hooks[idx] = slot;
    return slot.value;
  }

  slot.stiffness = stiffness;
  slot.damping = damping;
  slot.mass = mass;
  slot.precision = precision;

  if (slot.target !== target) {
    slot.target = target;
    slot.settled = false;
  }

  const dt = fiber.root.currentDt;
  if (!slot.settled && dt > 0) {
    // Substep if dt is large to guarantee numerical stability
    const clampedDt = Math.min(dt, 0.1);
    const steps = clampedDt > 0.02 ? Math.ceil(clampedDt / 0.016) : 1;
    const h = clampedDt / steps;
    for (let s = 0; s < steps; s++) {
      const disp = slot.value - slot.target;
      const force = -slot.stiffness * disp - slot.damping * slot.velocity;
      const accel = force / slot.mass;
      slot.velocity += accel * h;
      slot.value += slot.velocity * h;
    }

    if (
      Math.abs(slot.value - slot.target) <= slot.precision &&
      Math.abs(slot.velocity) <= slot.precision
    ) {
      slot.value = slot.target;
      slot.velocity = 0;
      slot.settled = true;
    }
  }

  return slot.value;
}

/**
 * Returns the `WorldStore` bound to the current `GuiRoot`.
 */
export function useWorldStore(): WorldStore {
  return getActiveFiber('useWorldStore').root.store;
}

function ensureStoreSubscription(fiber: FiberNode, def: ResourceDef<any> | TableDef<any>): void {
  const key = `${def.kind}:${def.name}`;
  const store = fiber.root.store;
  const tick = store.getChangedTick(def);
  const existing = fiber.storeSubs.get(key);
  if (existing) {
    existing.lastTick = tick;
    return;
  }
  const unsubscribe = store.onChange(def, () => {
    fiber.root.markDirty();
  });
  fiber.storeSubs.set(key, { def, lastTick: tick, unsubscribe });
}

/**
 * Subscribes reactively to a `WorldStore` `ResourceDef` via `changedTick` (zero `Proxy`).
 */
export function useResource<S extends SchemaInput>(def: ResourceDef<S>): Readonly<InferRow<S>> {
  const fiber = getActiveFiber('useResource');
  const storage = fiber.root.store.resource(def);
  ensureStoreSubscription(fiber, def);
  return storage.get();
}

/**
 * Subscribes reactively to a `WorldStore` `TableDef` via `changedTick` (zero `Proxy`).
 */
export function useTable<S extends SchemaInput>(def: TableDef<S>): TableStorage<S> {
  const fiber = getActiveFiber('useTable');
  const storage = fiber.root.store.table(def);
  ensureStoreSubscription(fiber, def);
  return storage;
}

/**
 * Convenience hook that subscribes to `TableDef<S>` and returns materialized row objects
 * paired with their `entity` ID.
 */
export function useTableRows<S extends SchemaInput>(
  def: TableDef<S>,
): readonly (InferRow<S> & { readonly entity: number })[] {
  const table = useTable(def);
  const rows: (InferRow<S> & { readonly entity: number })[] = [];
  for (let i = 0; i < table.count; i++) {
    const entity = table.entities[i]!;
    const row = table.get(entity);
    if (row) {
      rows.push({ ...row, entity });
    }
  }
  return rows;
}

/**
 * Returns a unidirectional dispatcher bound to `ProcedureDef` on the root's `WorldStore`.
 */
export function useProcedure<Args = void, Ret = void>(
  proc: ProcedureDef<Args, Ret>,
): (args: Args) => Ret | Promise<Ret> {
  const fiber = getActiveFiber('useProcedure');
  const store = fiber.root.store;
  const registry = fiber.root.procedures;
  return useMemo(() => {
    return (args: Args): Ret | Promise<Ret> => {
      if (registry.has(proc.name)) {
        return registry.invokeByName<Ret>(proc.name, store, args);
      }
      return proc.run({ store, registry }, args);
    };
  }, [proc, store, registry]);
}

/** Calls the procedure of that name, which the game registers. For names that come from data. */
export function useProcedureByName(): (name: string, args?: unknown) => unknown {
  const { store, procedures } = getActiveFiber('useProcedureByName').root;
  return (name, args) => procedures.invokeByName(name, store, args);
}

/** The missing texts that were told, since a component is rendered again and again. */
const toldTexts = new Set<string>();

/** Sets what `useUiTexts` gives to the components that are rendered after this one. */
export function provideUiTexts(texts: UiTexts | undefined): void {
  getActiveFiber('provideUiTexts').root.texts = texts ?? null;
}

/**
 * Returns a function that gives the text with an ID in `locales/`, such as `t('hud-hp', { hp })`, from the `texts` of
 * `SceneUi` or `GameUi`. It gives an empty text while they are being loaded, and the ID for one that is missing.
 */
export function useUiTexts(): UiTexts['get'] {
  const { texts } = getActiveFiber('useUiTexts').root;
  return (id, vars) => {
    if (texts?.ready === false) return '';
    try {
      if (!texts) throw new Error('SceneUi was given no texts.');
      return texts.get(id, vars);
    } catch (error) {
      if (!toldTexts.has(id)) console.error(`The UI cannot show the text "${id}".`, error);
      toldTexts.add(id);
      return id;
    }
  };
}

/**
 * Reads the current frame's logical action state from the root's `ActionMapStack`, and renders again when it changes.
 */
export function useAction(actionName: string): ActionHookState {
  const { fiber, idx } = claimHookSlot('useAction');
  const seen = readAction(fiber.root.actionMap, actionName);
  const slot = fiber.hooks[idx] as ActionHookSlot | undefined;
  if (slot) {
    slot.name = actionName;
    slot.seen = seen;
  } else {
    fiber.hooks[idx] = { kind: 'action', name: actionName, seen };
  }
  return seen;
}

function readAction(map: ActionMapStack | null, name: string): ActionHookState {
  if (!map) return { down: false, justPressed: false, justReleased: false, axis: 0 };
  return {
    down: map.isDown(name),
    justPressed: map.justPressed(name),
    justReleased: map.justReleased(name),
    axis: map.axis(name),
  };
}

function hasActionChanged(map: ActionMapStack | null, { name, seen }: ActionHookSlot): boolean {
  const now = readAction(map, name);
  return (
    now.down !== seen.down ||
    now.justPressed !== seen.justPressed ||
    now.justReleased !== seen.justReleased ||
    now.axis !== seen.axis
  );
}

/**
 * Returns `true` if `nodeId` currently holds spatial/pointer focus.
 */
export function useFocusState(nodeId: string | undefined): boolean {
  const fiber = getActiveFiber('useFocusState');
  if (!nodeId) return false;
  return fiber.root.getFocusedId() === nodeId;
}

/**
 * Returns `true` if `nodeId` is currently hovered by the pointer.
 */
export function useHoverState(nodeId: string | undefined): boolean {
  const fiber = getActiveFiber('useHoverState');
  if (!nodeId) return false;
  return fiber.root.getHoveredId() === nodeId;
}

/**
 * Returns `true` from the pointer going down on `nodeId` until it goes up.
 */
export function usePressState(nodeId: string | undefined): boolean {
  const fiber = getActiveFiber('usePressState');
  if (!nodeId) return false;
  return fiber.root.getPressedId() === nodeId;
}

export interface ScrollState {
  /** For the `scrollY` of the `ScrollView`. */
  readonly scrollY: number;
  /** Scrolls by layout units, as far as there is content. */
  readonly scrollBy: (distance: number) => void;
}

/**
 * The position of the `ScrollView` with this `id`, for views that also scroll it by other means than the wheel.
 * With `end` it starts at the bottom and stays there as content is added, until it is scrolled.
 */
export function useScroll(id: string, start: 'top' | 'end' = 'top'): ScrollState {
  const { root } = getActiveFiber('useHoverState');
  // Layout stops at the last position that has content.
  const [scrollY, setScrollY] = useState(start === 'end' ? Number.POSITIVE_INFINITY : 0);
  return {
    scrollY,
    scrollBy: (distance) => {
      const node = root.findNodeById(id);
      if (node) setScrollY(Math.max(0, Math.min(node.maxScrollY, node.scrollY + distance)));
    },
  };
}

/**
 * Resolves the active `GuiThemeTokens` reactively from `WorldStore`'s `GuiThemeJsonResource`,
 * overlaid with `GuiRootOptions.theme`, the `tokens` of the project's `ui/theme.yaml` and optional component-level
 * `override`, falling back to `DEFAULT_GUI_THEME`.
 */
export function useGuiTheme(override?: Partial<GuiThemeTokens>): GuiThemeTokens {
  const fiber = getActiveFiber('useGuiTheme');
  const rec = useResource(GuiThemeJsonResource);
  const resolved = resolveGuiThemeFromRecord(rec.presetId, rec.overridesJson, fiber.root.theme);
  const { tokens } = getProjectTheme();
  return recordThemeReads('tokens', mergeGuiTheme(resolved, { ...tokens, ...override }), THEME_FILES);
}

/**
 * Runs all pending `useEffect` callbacks on a fiber subtree after commit.
 */
export function flushFiberEffects(fiber: FiberNode): void {
  for (let i = 0; i < fiber.hooks.length; i++) {
    const slot = fiber.hooks[i]!;
    if (slot.kind === 'effect' && slot.shouldRun) {
      slot.shouldRun = false;
      if (slot.cleanup) {
        slot.cleanup();
        slot.cleanup = null;
      }
      const res = slot.effect();
      if (typeof res === 'function') {
        slot.cleanup = res;
      }
    }
  }
  for (let i = 0; i < fiber.children.length; i++) {
    flushFiberEffects(fiber.children[i]!);
  }
}

/**
 * Tears down a fiber subtree, running all effect cleanups and unsubscribing all store listeners.
 */
export function unmountFiber(fiber: FiberNode): void {
  for (let i = 0; i < fiber.children.length; i++) {
    unmountFiber(fiber.children[i]!);
  }
  for (let i = 0; i < fiber.hooks.length; i++) {
    const slot = fiber.hooks[i]!;
    if (slot.kind === 'effect' && slot.cleanup) {
      slot.cleanup();
      slot.cleanup = null;
    }
  }
  for (const sub of fiber.storeSubs.values()) {
    sub.unsubscribe?.();
    sub.unsubscribe = null;
  }
  fiber.storeSubs.clear();
  fiber.mounted = false;
}

/**
 * Checks whether any fiber in the subtree has an unsettled spring, an action that changed, or a stale `changedTick`.
 */
export function hasPendingFiberUpdates(fiber: FiberNode, store: WorldStore): boolean {
  for (let i = 0; i < fiber.hooks.length; i++) {
    const slot = fiber.hooks[i]!;
    if (slot.kind === 'spring' && !slot.settled) {
      return true;
    }
    if (slot.kind === 'action' && hasActionChanged(fiber.root.actionMap, slot)) {
      return true;
    }
  }
  for (const sub of fiber.storeSubs.values()) {
    if (store.getChangedTick(sub.def) !== sub.lastTick) {
      return true;
    }
  }
  for (let i = 0; i < fiber.children.length; i++) {
    if (hasPendingFiberUpdates(fiber.children[i]!, store)) {
      return true;
    }
  }
  return false;
}

export function isVNode(value: unknown): value is VNode<any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'props' in value &&
    'key' in value
  );
}
