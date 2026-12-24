/**
 * Fixed-timestep simulation accumulator (`FixedLoop`) and `defineGame` app bootstrap.
 */

import { beginSpan, endSpan, registerSpan, type HalBundle } from '@periberri/hal';
import { setAssetStorage } from './assetStorage.ts';
import { ProcedureRegistry, type BehaviorDef, type ProcedureDef } from './behavior.ts';
import { propagateTransforms } from './hierarchy.ts';
import { ActionMapStack } from './input.ts';
import {
  PrefabRegistry,
  mountScene,
  unmountScene,
  updateMountedScene,
  type MountedScene,
  type SceneBundle,
  type SceneDefinition,
} from './scene.ts';
import type { TextTagDef } from './textTag.ts';
import { WorldStore, type ResourceDef, type TableDef, type WorldStoreOptions } from './store.ts';

const STEP_SPAN = registerSpan('stepFrame');
const INPUT_SPAN = registerSpan('input');
const TICK_SPAN = registerSpan('fixedTick');
const GAME_TICK_SPAN = registerSpan('onFixedTick');
const TRANSFORMS_SPAN = registerSpan('propagateTransforms');
const RENDER_SPAN = registerSpan('onRender');
const OVERLAY_SPAN = registerSpan('drawOverlay');

export interface FixedLoopOptions {
  /** Fixed simulation frequency in Hz. Default 60 (or 20 for network hosts). */
  readonly hz?: number;
  /** Maximum simulation ticks executed in a single frame to prevent spiral of death. Default 5. */
  readonly maxSubSteps?: number;
  /** Maximum clamped frame delta in seconds. Default 0.25. */
  readonly maxFrameDt?: number;
}

export interface FixedLoopStepResult {
  readonly ticks: number;
  readonly alpha: number;
}

export class FixedLoop {
  readonly hz: number;
  readonly fixedDt: number;
  readonly maxSubSteps: number;
  readonly maxFrameDt: number;

  private accumulator = 0;
  private _alpha = 0;
  private _totalTicks = 0;

  constructor(options?: FixedLoopOptions) {
    this.hz = options?.hz ?? 60;
    this.fixedDt = 1 / this.hz;
    this.maxSubSteps = options?.maxSubSteps ?? 5;
    this.maxFrameDt = options?.maxFrameDt ?? 0.25;
  }

  get alpha(): number {
    return this._alpha;
  }

  get totalTicks(): number {
    return this._totalTicks;
  }

  reset(): void {
    this.accumulator = 0;
    this._alpha = 0;
    this._totalTicks = 0;
  }

  /**
   * Advances the accumulator by `frameDtSeconds`, executes 0..`maxSubSteps` fixed ticks,
   * computes interpolation `alpha` in `[0, 1)`, and invokes `onRender(alpha)` if provided.
   */
  step(
    frameDtSeconds: number,
    onFixedTick: (dt: number, tickIndex: number) => void,
    onRender?: (alpha: number) => void,
  ): FixedLoopStepResult {
    const clampedDt =
      frameDtSeconds < 0 ? 0 : frameDtSeconds > this.maxFrameDt ? this.maxFrameDt : frameDtSeconds;
    this.accumulator += clampedDt;

    let ticks = 0;
    while (this.accumulator >= this.fixedDt && ticks < this.maxSubSteps) {
      this._totalTicks += 1;
      onFixedTick(this.fixedDt, this._totalTicks);
      this.accumulator -= this.fixedDt;
      ticks += 1;
    }

    // Drop excess accumulated time if we hit maxSubSteps cap
    if (ticks === this.maxSubSteps && this.accumulator > this.fixedDt) {
      this.accumulator = 0;
    }

    this._alpha = this.accumulator / this.fixedDt;
    onRender?.(this._alpha);
    return { ticks, alpha: this._alpha };
  }
}

/** Optional minimal platform lifecycle hooks consumed by `defineGame` (satisfied by `@periberri/platform`). */
export interface GamePlatformHooks {
  pumpCallbacks(): void;
  shouldMaskInput(): boolean;
  requiresContinuousPresent(): boolean;
  /** Draws over the finished picture of the game, before it is presented. The input of the frame can still be read. */
  drawOverlay?(): void;
}

export interface GameConfig {
  readonly title?: string;
  readonly loop?: FixedLoopOptions;
  readonly store?: WorldStoreOptions;
  /** Resources that a save fills before the game has used them. */
  readonly resources?: readonly ResourceDef<any>[];
  /** Component tables the scenes of the game may use. */
  readonly tables?: readonly TableDef<any>[];
  /** Behaviors the scenes of the game may use. They tick in this order. */
  readonly behaviors?: readonly BehaviorDef<any, any, any>[];
  /** Procedures scenes may name in `onEnter`. */
  readonly procedures?: readonly ProcedureDef<any, any>[];
  /** Tags that dialogue scripts may write around a part of a line, as in `[~wave]...[/~wave]`. */
  readonly textTags?: readonly TextTagDef<any, any>[];
  /**
   * Runs once before the first frame, with the entry scene already open as `app.scene`.
   * `app.hal` is set when a runner supplied one.
   */
  readonly onInit?: (app: GameApp) => void;
  readonly onFixedTick?: (app: GameApp, dt: number) => void;
  /**
   * `frameDt` is the frame's own delta in seconds, capped at `loop.maxFrameDt`.
   * It is `0` while the game is paused.
   */
  readonly onRender?: (app: GameApp, alpha: number, frameDt: number) => void;
  /** Runs after `onInit`, each time the runner calls `requestLocale`. */
  readonly onLocaleChange?: (app: GameApp, locale: string) => void;
  /**
   * Runs after `editScene` changed the entities of the open scene. The tables hold the edit already, so only a game
   * that builds something else from them, such as walls to collide with, has to act.
   */
  readonly onSceneEdit?: (app: GameApp) => void;
}

export interface GameApp {
  readonly title: string;
  readonly store: WorldStore;
  readonly loop: FixedLoop;
  readonly actions: ActionMapStack;
  readonly procedures: ProcedureRegistry;
  readonly tables: readonly TableDef<any>[];
  readonly behaviors: readonly BehaviorDef<any, any, any>[];
  /** For the `textTags` of a `GuiRoot`. */
  readonly textTags: readonly TextTagDef<any, any>[];
  /** Every scene that was loaded, the entry scene first. */
  readonly scenes: readonly SceneDefinition[];
  /** The loaded scene files, with the edits taken since, or `null` for a game that was given none. */
  readonly sceneBundle: SceneBundle | null;
  /** The open scene, or `null` for a game that was given no scene files. */
  readonly scene: MountedScene | null;
  /** The HAL last passed to `run` or `stepFrame`, so game code can reach the platform. */
  readonly hal: HalBundle | null;
  /** While true, `run` keeps rendering with a zero delta and runs no fixed ticks. */
  paused: boolean;
  /** Frames stepped so far, from which a runner measures the frame rate. */
  readonly frameCount: number;

  /** The languages of the project, from `periberri.yaml`, the default one first. Empty when the runner has told none. */
  readonly locales: readonly string[];

  /** Hands over the project's scene files. The entry scene opens when the game starts. */
  loadScenes(bundle: SceneBundle): void;
  /** Hands over `locales`. A runner calls it before the game starts. */
  setLocales(locales: readonly string[]): void;
  /** Closes the open scene and mounts the loaded scene with this `id`. */
  openScene(id: string): MountedScene;
  /**
   * Asks the game to show its text in `locale`, such as when it is picked in Studio. It is up to the game which
   * languages it has. A request made before the game started is passed on after `onInit`.
   */
  requestLocale(locale: string): void;
  /**
   * Takes an edited version of a loaded scene. The open scene follows at once, and keeps what the game has changed
   * about it since. Throws, and leaves the scene as it was, when the edited version cannot be mounted.
   */
  editScene(definition: SceneDefinition): void;
  /** Steps one frame deterministically without requiring a real HAL loop. */
  stepFrame(dtSeconds: number, hal?: HalBundle, platform?: GamePlatformHooks): FixedLoopStepResult;
  /** Runs the game bound to a `HalBundle` (and optional `PlatformService`). Returns stop function. */
  run(hal: HalBundle, platform?: GamePlatformHooks): () => void;
}

export function defineGame(config: GameConfig): GameApp {
  const store = new WorldStore(config.store);
  const loop = new FixedLoop(config.loop);
  const actions = new ActionMapStack();
  const procedures = new ProcedureRegistry();
  for (const resource of config.resources ?? []) store.resource(resource);
  const tables = config.tables ?? [];
  const behaviors = config.behaviors ?? [];
  const behaviorSpans = behaviors.map(({ name }) => registerSpan(`behavior ${name}`));
  const textTags = config.textTags ?? [];
  for (const procedure of config.procedures ?? []) procedures.register(procedure);
  const scenes = new Map<string, SceneDefinition>();
  const prefabs = new PrefabRegistry();
  let entrySceneId: string | null = null;
  let scene: MountedScene | null = null;
  let initialized = false;
  let currentHal: HalBundle | null = null;
  let frameCount = 0;
  let requestedLocale: string | null = null;
  let locales: readonly string[] = [];

  const init = (hal: HalBundle | undefined): void => {
    if (hal) {
      currentHal = hal;
      setAssetStorage(hal.storage);
    }
    if (initialized) return;
    initialized = true;
    if (entrySceneId !== null) app.openScene(entrySceneId);
    config.onInit?.(app);
    if (requestedLocale !== null) config.onLocaleChange?.(app, requestedLocale);
  };

  const app: GameApp = {
    title: config.title ?? 'PeriBerri Game',
    store,
    loop,
    actions,
    procedures,
    tables,
    behaviors,
    textTags,
    get scenes() {
      const entry = entrySceneId === null ? undefined : scenes.get(entrySceneId);
      return entry ? [entry, ...[...scenes.values()].filter((other) => other !== entry)] : [...scenes.values()];
    },
    get sceneBundle() {
      return entrySceneId === null ? null : { entry: entrySceneId, scenes: app.scenes, prefabs: prefabs.list() };
    },
    get scene() {
      return scene;
    },
    get hal() {
      return currentHal;
    },
    paused: false,
    get frameCount() {
      return frameCount;
    },

    get locales(): readonly string[] {
      return locales;
    },

    setLocales(next: readonly string[]): void {
      locales = next;
    },

    loadScenes(bundle: SceneBundle): void {
      for (const definition of bundle.scenes) scenes.set(definition.id, definition);
      for (const prefab of bundle.prefabs) prefabs.register(prefab);
      entrySceneId = bundle.entry;
    },

    openScene(id: string): MountedScene {
      const definition = scenes.get(id);
      if (!definition) throw new Error(`No scene "${id}". Loaded: ${[...scenes.keys()].join(', ')}`);
      if (scene) unmountScene(store, scene);
      scene = null;
      scene = mountScene(store, definition, prefabs, { tables, behaviors, procedures });
      return scene;
    },

    requestLocale(locale: string): void {
      requestedLocale = locale;
      if (initialized) config.onLocaleChange?.(app, locale);
    },

    editScene(definition: SceneDefinition): void {
      const before = scenes.get(definition.id);
      if (!before) throw new Error(`No scene "${definition.id}". Loaded: ${[...scenes.keys()].join(', ')}`);
      if (scene?.sceneId !== definition.id) {
        scenes.set(definition.id, definition);
        return;
      }
      const updated = updateMountedScene(store, scene, before, definition, prefabs, { tables, behaviors, procedures });
      scenes.set(definition.id, definition);
      scene = updated.scene;
      if (updated.entitiesChanged) config.onSceneEdit?.(app);
    },

    stepFrame(
      dtSeconds: number,
      hal?: HalBundle,
      platform?: GamePlatformHooks,
    ): FixedLoopStepResult {
      init(hal);
      beginSpan(STEP_SPAN);
      frameCount += 1;

      beginSpan(INPUT_SPAN);
      platform?.pumpCallbacks();
      if (hal) {
        if (platform) {
          hal.input.setMasked(platform.shouldMaskInput());
          hal.window.continuousPresent = platform.requiresContinuousPresent();
        }
        hal.input.poll();
        actions.touch.update(hal.input, hal.window.width, hal.window.height);
        actions.update(hal.input);
      }
      endSpan(INPUT_SPAN);

      const result = loop.step(
        dtSeconds,
        (fixedDt) => {
          beginSpan(TICK_SPAN);
          store.advanceTick();
          for (let i = 0; i < behaviors.length; i++) {
            beginSpan(behaviorSpans[i]!);
            behaviors[i]!.tick(store, fixedDt, { store, procedures });
            endSpan(behaviorSpans[i]!);
          }
          beginSpan(GAME_TICK_SPAN);
          config.onFixedTick?.(app, fixedDt);
          endSpan(GAME_TICK_SPAN);
          beginSpan(TRANSFORMS_SPAN);
          propagateTransforms(store);
          endSpan(TRANSFORMS_SPAN);
          endSpan(TICK_SPAN);
        },
        (alpha) => {
          beginSpan(RENDER_SPAN);
          config.onRender?.(app, alpha, Math.min(Math.max(dtSeconds, 0), loop.maxFrameDt));
          endSpan(RENDER_SPAN);
          beginSpan(OVERLAY_SPAN);
          platform?.drawOverlay?.();
          endSpan(OVERLAY_SPAN);
          hal?.gpu.present();
        },
      );

      hal?.input.endFrame();
      endSpan(STEP_SPAN);
      return result;
    },

    run(hal: HalBundle, platform?: GamePlatformHooks): () => void {
      hal.window.setTitle(app.title);
      init(hal);
      let lastTs = -1;
      return hal.window.startLoop((tsMs) => {
        const dt = lastTs < 0 ? loop.fixedDt : (tsMs - lastTs) / 1000;
        lastTs = tsMs;
        app.stepFrame(app.paused ? 0 : dt, hal, platform);
      });
    },
  };

  return app;
}
