/**
 * Scene Tree & Prefab Loader.
 *
 * Every scene specifies `ui` layers, optional `onEnter` procedure call,
 * and spatial `entities` with `parent`, `socket`, `prefab`, and component/behavior overrides.
 */

import type { BehaviorDef, ProcedureRegistry } from './behavior.ts';
import { Hierarchy, Transform, propagateTransforms, recomputeHierarchyDepths } from './hierarchy.ts';
import type { EntityId, FieldKind, TableDef, WorldStore } from './store.ts';

export interface TransformOverride {
  x?: number;
  y?: number;
  z?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

export interface SceneOnEnter {
  readonly proc: string;
  readonly args?: Record<string, unknown>;
}

export type SceneUiLayerDef =
  | string
  | {
      readonly id: string;
      readonly props?: Record<string, unknown>;
      readonly zOrder?: number;
      /** `false` leaves the layer out of the mounted scene. */
      readonly enabled?: boolean;
    };

export interface SceneEntityDef {
  /** Optional identifier that stays the same when the entity is renamed. Tools use it; `mountScene` does not. */
  readonly id?: string;
  /** Optional scene-local entity name for parent links and lookups. */
  readonly name?: string;
  /** Optional parent entity name (resolved to parent `EntityId` during mount). */
  readonly parent?: string;
  /** `false` leaves the entity and everything under it out of the mounted scene. */
  readonly enabled?: boolean;
  /** Optional bone socket ID (numeric index, or string resolved via `socketResolver`). */
  readonly socket?: number | string;
  /** Optional prefab name looked up in `PrefabRegistry`. */
  readonly prefab?: string;
  /** Optional local Transform overrides merged on top of prefab Transform. Rotations are in radians. */
  readonly transform?: TransformOverride;
  /** Component table (or behavior state) overrides keyed by table/behavior name. */
  readonly components?: Record<string, Record<string, unknown>>;
  /** Explicit behavior state overrides keyed by behavior name. */
  readonly behaviors?: Record<string, Record<string, unknown>>;
}

export interface SceneDefinition {
  readonly id: string;
  readonly ui?: readonly SceneUiLayerDef[];
  readonly onEnter?: SceneOnEnter;
  readonly entities: readonly SceneEntityDef[];
}

/** Everything a project's scene and prefab files hold, as the runner hands it to a game. */
export interface SceneBundle {
  /** `id` of the scene the game opens with. */
  readonly entry: string;
  readonly scenes: readonly SceneDefinition[];
  readonly prefabs: readonly PrefabDef[];
}

export interface PrefabDef {
  readonly name: string;
  readonly transform?: TransformOverride;
  readonly components?: Record<string, Record<string, unknown>>;
  readonly behaviors?: Record<string, Record<string, unknown>>;
  readonly children?: readonly SceneEntityDef[];
}

/**
 * Registry of reusable entity prefab templates.
 */
export class PrefabRegistry {
  private readonly prefabs = new Map<string, PrefabDef>();

  register(prefab: PrefabDef): void {
    this.prefabs.set(prefab.name, prefab);
  }

  get(name: string): PrefabDef | undefined {
    return this.prefabs.get(name);
  }

  has(name: string): boolean {
    return this.prefabs.has(name);
  }

  delete(name: string): boolean {
    return this.prefabs.delete(name);
  }

  list(): readonly PrefabDef[] {
    return Array.from(this.prefabs.values());
  }
}

/** What a scene may name: the components, behaviors and procedures its game defines. */
export interface SceneVocabulary {
  /** Component tables available for entity `components` attachment. `Transform` is always available. */
  readonly tables?: readonly TableDef<any>[];
  /** Behavior definitions available for entity `behaviors` / `components` attachment. */
  readonly behaviors?: readonly BehaviorDef<any, any, any>[];
  /** Procedures available for `scene.onEnter`. */
  readonly procedures?: ProcedureRegistry;
}

export interface MountSceneOptions extends SceneVocabulary {
  /** Optional resolver mapping string bone socket names to numeric `socketId`s. */
  readonly socketResolver?: (socketName: string) => number;
  /** Auto-attach missing required components during behavior attachment (default `false`). */
  readonly autoAttachRequired?: boolean;
  /** Invoke `behavior.mount(...)` on all attached behaviors after scene construction (default `true`). */
  readonly runOnMount?: boolean;
}

export interface MountedScene {
  readonly sceneId: string;
  readonly entities: readonly EntityId[];
  readonly byName: ReadonlyMap<string, EntityId>;
  /**
   * Entities by where they come from in the files, for editors: the `id` of the entity in the scene, or else its name
   * or `#` and its index. An entity from a prefab adds a slash and its index among the `children` there, as in `door/0`.
   */
  readonly byPath: ReadonlyMap<string, EntityId>;
  readonly ui: readonly SceneUiLayerDef[];
  readonly onEnterResult?: unknown;
}

export interface SceneValidationError {
  /** Index in `scene.entities`, or `-1` for an error in the scene itself. */
  readonly entityIndex: number;
  readonly entityName: string;
  readonly kind:
    | 'missing-prefab'
    | 'missing-parent'
    | 'hierarchy-cycle'
    | 'duplicate-name'
    | 'missing-component'
    | 'unknown-component'
    | 'unknown-behavior'
    | 'unknown-field'
    | 'invalid-value'
    | 'unknown-procedure';
  readonly message: string;
  readonly behavior?: string;
  readonly missingComponent?: string;
}

export interface SceneValidationResult {
  readonly valid: boolean;
  readonly errors: readonly SceneValidationError[];
}

interface ResolvedEntitySpec {
  /** See `MountedScene.byPath`. */
  readonly path: string;
  readonly sourceIndex: number;
  readonly name: string | undefined;
  readonly parentName: string | undefined;
  readonly socket: number | string | undefined;
  readonly transform: TransformOverride;
  readonly components: Record<string, Record<string, unknown>>;
  readonly behaviors: Record<string, Record<string, unknown>>;
}

function mergeRecords(
  base?: Record<string, Record<string, unknown>>,
  override?: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (base) {
    for (const [k, v] of Object.entries(base)) {
      out[k] = { ...v };
    }
  }
  if (override) {
    for (const [k, v] of Object.entries(override)) {
      out[k] = out[k] ? { ...out[k], ...v } : { ...v };
    }
  }
  return out;
}

function expandSceneEntities(
  entities: readonly SceneEntityDef[],
  prefabs: PrefabRegistry,
): { resolved: ResolvedEntitySpec[]; missingPrefabs: Array<{ index: number; entityName: string; prefab: string }> } {
  const resolved: ResolvedEntitySpec[] = [];
  const missingPrefabs: Array<{ index: number; entityName: string; prefab: string }> = [];
  const disabledNames = new Set<string>();
  const openPrefabs: string[] = [];

  const expandOne = (
    def: SceneEntityDef,
    sourceIndex: number,
    inheritedParent: string | undefined,
    namePrefix: string,
    path: string,
  ): void => {
    if (def.enabled === false) {
      if (def.name) disabledNames.add(namePrefix ? `${namePrefix}/${def.name}` : def.name);
      return;
    }
    const prefab = def.prefab ? prefabs.get(def.prefab) : undefined;
    if (def.prefab && !prefab) {
      missingPrefabs.push({
        index: sourceIndex,
        entityName: def.name ?? `#${sourceIndex}`,
        prefab: def.prefab,
      });
    }

    const fullName = def.name
      ? namePrefix
        ? `${namePrefix}/${def.name}`
        : def.name
      : undefined;
    const parentName = def.parent
      ? namePrefix && !def.parent.includes('/')
        ? `${namePrefix}/${def.parent}`
        : def.parent
      : inheritedParent;

    const mergedTransform: TransformOverride = {
      ...(prefab?.transform ?? {}),
      ...(def.transform ?? {}),
    };
    const mergedComponents = mergeRecords(prefab?.components, def.components);
    const mergedBehaviors = mergeRecords(prefab?.behaviors, def.behaviors);

    resolved.push({
      path,
      sourceIndex,
      name: fullName,
      parentName,
      socket: def.socket,
      transform: mergedTransform,
      components: mergedComponents,
      behaviors: mergedBehaviors,
    });

    // Expand prefab children under this instance
    if (prefab?.children && prefab.children.length > 0) {
      if (openPrefabs.includes(prefab.name)) {
        throw new Error(`Prefab "${prefab.name}" contains itself: ${[...openPrefabs, prefab.name].join(' > ')}`);
      }
      openPrefabs.push(prefab.name);
      const parentAnchor = fullName ?? `__anon_${resolved.length - 1}`;
      if (!fullName) {
        // Assign an internal anchor name so children can link to this parent
        (resolved[resolved.length - 1] as { name: string | undefined }).name = parentAnchor;
      }
      for (let c = 0; c < prefab.children.length; c++) {
        expandOne(prefab.children[c]!, sourceIndex, parentAnchor, parentAnchor, `${path}/${c}`);
      }
      openPrefabs.pop();
    }
  };

  for (let i = 0; i < entities.length; i++) {
    const { id, name } = entities[i]!;
    expandOne(entities[i]!, i, undefined, '', id ?? name ?? `#${i}`);
  }

  return { resolved: withoutDisabledBranches(resolved, disabledNames), missingPrefabs };
}

/** Drops the entities that hang, however deep, from an entity that is not enabled. */
function withoutDisabledBranches(
  resolved: ResolvedEntitySpec[],
  disabledNames: Set<string>,
): ResolvedEntitySpec[] {
  let kept = resolved;
  let before = -1;
  while (disabledNames.size > 0 && kept.length !== before) {
    before = kept.length;
    kept = kept.filter((spec) => {
      if (spec.parentName === undefined || !disabledNames.has(spec.parentName)) return true;
      if (spec.name) disabledNames.add(spec.name);
      return false;
    });
  }
  return kept;
}

/** How many errors a scene that does not mount names in its message. */
const MAX_REPORTED_ERRORS = 5;

function hashSocketName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h & 0x7fffffff;
}

/** The type a value of each field kind has in a scene file. */
const FIELD_JSON_TYPE: Record<FieldKind, 'number' | 'boolean' | 'string'> = {
  f32: 'number',
  f64: 'number',
  i32: 'number',
  u32: 'number',
  entity: 'number',
  bool: 'boolean',
  str: 'string',
};

interface VocabularyIndex {
  readonly tables: ReadonlyMap<string, TableDef<any>>;
  readonly behaviors: ReadonlyMap<string, BehaviorDef<any, any, any>>;
}

function indexVocabulary({ tables = [], behaviors = [] }: SceneVocabulary): VocabularyIndex {
  return {
    tables: new Map([Transform, ...tables].map((def) => [def.name, def])),
    behaviors: new Map(behaviors.map((def) => [def.name, def])),
  };
}

/**
 * Checks a `SceneDefinition` against the components, behaviors, procedures and prefabs its game defines.
 * Finds names nothing defines, values of the wrong type, broken parent links, and behaviors whose
 * `use: { ... }` components are missing.
 *
 * Can run at build time (`@periberri/builder`) or Studio edit time without instantiating a `WorldStore`.
 */
export function validateSceneConstraints(
  scene: SceneDefinition,
  vocabulary: SceneVocabulary,
  prefabs: PrefabRegistry = new PrefabRegistry(),
): SceneValidationResult {
  return validateExpanded(scene, expandSceneEntities(scene.entities, prefabs), vocabulary, indexVocabulary(vocabulary));
}

function validateExpanded(
  scene: SceneDefinition,
  { resolved, missingPrefabs }: ReturnType<typeof expandSceneEntities>,
  { procedures }: SceneVocabulary,
  { tables, behaviors }: VocabularyIndex,
): SceneValidationResult {
  const errors: SceneValidationError[] = [];

  if (scene.onEnter && !procedures?.has(scene.onEnter.proc)) {
    errors.push({
      entityIndex: -1,
      entityName: '',
      kind: 'unknown-procedure',
      message: `onEnter names unknown procedure "${scene.onEnter.proc}"`,
    });
  }

  for (const { index, entityName, prefab } of missingPrefabs) {
    errors.push({
      entityIndex: index,
      entityName,
      kind: 'missing-prefab',
      message: `Entity "${entityName}" references unknown prefab "${prefab}"`,
    });
  }

  const nameToParent = new Map<string, string | undefined>();
  for (const spec of resolved) {
    if (!spec.name) continue;
    if (nameToParent.has(spec.name)) {
      errors.push({
        entityIndex: spec.sourceIndex,
        entityName: spec.name,
        kind: 'duplicate-name',
        message: `More than one entity is named "${spec.name}"`,
      });
    }
    nameToParent.set(spec.name, spec.parentName);
  }

  for (const spec of resolved) {
    const entityName = spec.name ?? `#${spec.sourceIndex}`;
    const report = (
      kind: SceneValidationError['kind'],
      message: string,
      details?: Pick<SceneValidationError, 'behavior' | 'missingComponent'>,
    ): void => {
      errors.push({
        entityIndex: spec.sourceIndex,
        entityName,
        kind,
        message: `Entity "${entityName}" ${message}`,
        ...details,
      });
    };

    if (spec.parentName !== undefined) {
      if (!nameToParent.has(spec.parentName)) {
        report('missing-parent', `references unknown parent "${spec.parentName}"`);
      } else if (spec.name) {
        let cursor: string | undefined = spec.parentName;
        for (let steps = 0; cursor !== undefined && steps <= resolved.length; steps++) {
          if (cursor === spec.name) {
            report('hierarchy-cycle', 'is its own ancestor');
            break;
          }
          cursor = nameToParent.get(cursor);
        }
      }
    }

    const checkValues = (def: TableDef<any>, values: Record<string, unknown>): void => {
      for (const [key, value] of Object.entries(values)) {
        const field = def.fields.find((candidate) => candidate.name === key);
        if (!field) {
          report('unknown-field', `sets "${def.name}.${key}", which does not exist`);
          continue;
        }
        const expected = FIELD_JSON_TYPE[field.spec.kind];
        if (typeof value !== expected || Number.isNaN(value)) {
          report('invalid-value', `sets "${def.name}.${key}" to ${JSON.stringify(value)}, which is not a ${expected}`);
        }
      }
    };

    // Transform & Hierarchy are always present on mounted scene entities.
    const present = new Set<string>(['Transform', 'Hierarchy']);
    const attached = new Set<BehaviorDef<any, any, any>>();
    checkValues(Transform, spec.transform as Record<string, unknown>);

    for (const [name, values] of Object.entries(spec.components)) {
      const behavior = behaviors.get(name);
      const table = behavior?.stateTable ?? tables.get(name);
      if (!table) {
        report('unknown-component', `references unknown component "${name}"`);
        continue;
      }
      if (behavior) attached.add(behavior);
      present.add(name);
      checkValues(table, values);
    }

    for (const [name, values] of Object.entries(spec.behaviors)) {
      const behavior = behaviors.get(name);
      if (!behavior) {
        report('unknown-behavior', `references unknown behavior "${name}"`, { behavior: name });
        continue;
      }
      attached.add(behavior);
      present.add(name);
      checkValues(behavior.stateTable, values);
    }

    for (const behavior of attached) {
      for (const required of behavior.requiredTableList) {
        if (present.has(required.name)) continue;
        report('missing-component', `attaches behavior "${behavior.name}" which requires component "${required.name}"`, {
          behavior: behavior.name,
          missingComponent: required.name,
        });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Mounts a `SceneDefinition` into a `WorldStore`. Throws, before anything is spawned, when
 * `validateSceneConstraints` finds an error:
 * - Spawns entities & expands prefabs
 * - Populates `Transform` and flat topological `Hierarchy` (`recomputeHierarchyDepths` + `propagateTransforms`)
 * - Inserts component table rows and attaches `BehaviorDef` state tables
 * - Runs `onMount` hooks and optional `scene.onEnter` procedure
 */
export function mountScene(
  store: WorldStore,
  scene: SceneDefinition,
  prefabs: PrefabRegistry = new PrefabRegistry(),
  options: MountSceneOptions = {},
): MountedScene {
  const { resolved, index } = expandOrThrow(scene, prefabs, options);
  const byName = new Map<string, EntityId>();
  const entities = spawnSpecs(store, resolved, byName, index, options);

  const onEnterResult = scene.onEnter
    ? options.procedures?.invokeByName(scene.onEnter.proc, store, scene.onEnter.args)
    : undefined;

  return { ...describeMounted(scene, resolved, entities, byName), onEnterResult };
}

function describeMounted(
  scene: SceneDefinition,
  resolved: readonly ResolvedEntitySpec[],
  entities: readonly EntityId[],
  byName: ReadonlyMap<string, EntityId>,
): MountedScene {
  return {
    sceneId: scene.id,
    entities,
    byName,
    byPath: new Map(resolved.map(({ path }, i) => [path, entities[i]!])),
    ui: (scene.ui ?? []).filter((layer) => typeof layer === 'string' || layer.enabled !== false),
  };
}

/** Expands the prefabs of `scene`, and throws when the scene names something its game does not define. */
function expandOrThrow(
  scene: SceneDefinition,
  prefabs: PrefabRegistry,
  options: MountSceneOptions,
): { resolved: ResolvedEntitySpec[]; index: VocabularyIndex } {
  const index = indexVocabulary(options);
  const expanded = expandSceneEntities(scene.entities, prefabs);
  const errors = validateExpanded(scene, expanded, options, index).errors.filter(
    ({ kind }) => !(options.autoAttachRequired && kind === 'missing-component'),
  );
  if (errors.length > 0) {
    const shown = errors.slice(0, MAX_REPORTED_ERRORS).map(({ message }) => message);
    const rest = errors.length - shown.length;
    throw new Error(`Scene "${scene.id}": ${shown.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`);
  }
  return { resolved: expanded.resolved, index };
}

/** Sorts the records of an entity into rows of plain tables and states of behaviors. */
function groupRecords(
  spec: ResolvedEntitySpec,
  index: VocabularyIndex,
): { rows: Map<TableDef<any>, Record<string, unknown>>; states: Map<BehaviorDef<any, any, any>, Record<string, unknown>> } {
  const rows = new Map<TableDef<any>, Record<string, unknown>>();
  const states = new Map<BehaviorDef<any, any, any>, Record<string, unknown>>();
  for (const [name, values] of Object.entries(spec.components)) {
    const beh = index.behaviors.get(name);
    if (beh) states.set(beh, values);
    else rows.set(index.tables.get(name)!, values);
  }
  for (const [name, values] of Object.entries(spec.behaviors)) {
    const beh = index.behaviors.get(name)!;
    states.set(beh, { ...states.get(beh), ...values });
  }
  return { rows, states };
}

function resolveSocketId({ socket }: ResolvedEntitySpec, options: MountSceneOptions): number {
  if (typeof socket === 'number') return socket | 0;
  if (typeof socket === 'string') return options.socketResolver ? options.socketResolver(socket) : hashSocketName(socket);
  return -1;
}

/**
 * Spawns the entities of `resolved` with their rows and behaviors, and adds their names to `byName`. Parents are found
 * in `byName`, so they may be entities that are there already.
 */
function spawnSpecs(
  store: WorldStore,
  resolved: readonly ResolvedEntitySpec[],
  byName: Map<string, EntityId>,
  index: VocabularyIndex,
  options: MountSceneOptions,
): EntityId[] {
  const spawnedEntities: EntityId[] = new Array(resolved.length);

  // Pass 1: Spawn entities & populate Transform
  const xform = store.table(Transform);
  for (let i = 0; i < resolved.length; i++) {
    const spec = resolved[i]!;
    const entity = store.spawn();
    spawnedEntities[i] = entity;
    if (spec.name) {
      byName.set(spec.name, entity);
    }
    xform.insert(entity, {
      x: spec.transform.x ?? 0,
      y: spec.transform.y ?? 0,
      z: spec.transform.z ?? 0,
      rx: spec.transform.rx ?? 0,
      ry: spec.transform.ry ?? 0,
      rz: spec.transform.rz ?? 0,
      sx: spec.transform.sx ?? 1,
      sy: spec.transform.sy ?? 1,
      sz: spec.transform.sz ?? 1,
    });
  }

  // Pass 2: Populate flat Hierarchy rows and topologically sort once via recomputeHierarchyDepths
  const hier = store.table(Hierarchy);
  for (let i = 0; i < resolved.length; i++) {
    const spec = resolved[i]!;
    const entity = spawnedEntities[i]!;
    const parent = spec.parentName === undefined ? 0 : byName.get(spec.parentName)!;
    hier.insert(entity, { parent, socketId: resolveSocketId(spec, options), depth: 0 });
  }
  recomputeHierarchyDepths(store);

  // Pass 3: Populate non-behavior component tables
  const pendingBehaviors: Array<{
    entity: EntityId;
    beh: BehaviorDef<any, any, any>;
    state: Record<string, unknown>;
  }> = [];

  for (let i = 0; i < resolved.length; i++) {
    const spec = resolved[i]!;
    const entity = spawnedEntities[i]!;
    const { rows, states } = groupRecords(spec, index);
    for (const [def, values] of rows) store.table(def).insert(entity, values);
    for (const [beh, state] of states) pendingBehaviors.push({ entity, beh, state });
  }
  // `components.Transform` may have moved entities since the first pass.
  propagateTransforms(store);

  // Pass 4: Attach behaviors (verifying RequireComponent dependencies)
  const autoAttach = options.autoAttachRequired ?? false;
  for (let i = 0; i < pendingBehaviors.length; i++) {
    const item = pendingBehaviors[i]!;
    item.beh.attach(store, item.entity, item.state, { autoAttachRequired: autoAttach });
  }

  // Pass 5: Run onMount hooks
  if (options.runOnMount !== false) {
    for (let i = 0; i < pendingBehaviors.length; i++) {
      const item = pendingBehaviors[i]!;
      item.beh.mount(store, item.entity, { procedures: options.procedures });
    }
  }

  return spawnedEntities;
}

/** The fields of `def` that differ between two versions of a row. A field no longer given goes back to its default. */
function diffRow(
  def: TableDef<any>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  for (const { name, spec } of def.fields) {
    if (before[name] !== after[name]) patch[name] = after[name] ?? spec.default;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Brings `mounted`, which was made from `before`, in line with `after`, an edited version of the same scene. Only what
 * differs between the two is written, so whatever the game has moved or counted since stays as it is. `onEnter` does
 * not run again. Throws, before anything is changed, when `after` cannot be mounted.
 *
 * `entitiesChanged` tells whether anything in the store is different now. The rest of a scene, such as its UI layers, is
 * only handed over in the returned `scene`.
 */
export function updateMountedScene(
  store: WorldStore,
  mounted: MountedScene,
  before: SceneDefinition,
  after: SceneDefinition,
  prefabs: PrefabRegistry = new PrefabRegistry(),
  options: MountSceneOptions = {},
): { readonly scene: MountedScene; readonly entitiesChanged: boolean } {
  const { resolved, index } = expandOrThrow(after, prefabs, options);
  const old = new Map(
    expandSceneEntities(before.entities, prefabs).resolved.map((spec, i) => [spec.path, { spec, entity: mounted.entities[i]! }]),
  );
  let changed = false;

  const byName = new Map<string, EntityId>();
  const added: ResolvedEntitySpec[] = [];
  const kept: { spec: ResolvedEntitySpec; was: ResolvedEntitySpec; entity: EntityId }[] = [];
  for (const spec of resolved) {
    const match = old.get(spec.path);
    if (!match) {
      added.push(spec);
      continue;
    }
    old.delete(spec.path);
    kept.push({ spec, was: match.spec, entity: match.entity });
    if (spec.name) byName.set(spec.name, match.entity);
    changed ||= spec.name !== match.spec.name;
  }
  for (const { entity } of old.values()) store.despawn(entity);
  const spawned = spawnSpecs(store, added, byName, index, options);
  changed ||= old.size > 0 || added.length > 0;

  const mounting: { entity: EntityId; beh: BehaviorDef<any, any, any> }[] = [];
  for (const { spec, was, entity } of kept) {
    // The game may have taken the entity out of the world since.
    if (!store.isAlive(entity)) continue;
    const move = diffRow(
      Transform,
      { ...was.transform, ...was.components[Transform.name] },
      { ...spec.transform, ...spec.components[Transform.name] },
    );
    if (move) store.table(Transform).set(entity, move);

    const parent = spec.parentName === undefined ? 0 : byName.get(spec.parentName)!;
    const oldParent = was.parentName === undefined ? 0 : mounted.byName.get(was.parentName)!;
    const relinked = parent !== oldParent || spec.socket !== was.socket;
    if (relinked) store.table(Hierarchy).set(entity, { parent, socketId: resolveSocketId(spec, options) });

    const next = groupRecords(spec, index);
    const last = groupRecords(was, index);
    let recordsChanged = false;
    for (const beh of last.states.keys()) {
      if (next.states.has(beh)) continue;
      beh.detach(store, entity);
      recordsChanged = true;
    }
    for (const def of last.rows.keys()) {
      if (def === Transform || next.rows.has(def)) continue;
      store.table(def).remove(entity);
      recordsChanged = true;
    }
    for (const [def, values] of next.rows) {
      if (def === Transform) continue;
      const lastValues = last.rows.get(def);
      const patch = lastValues ? diffRow(def, lastValues, values) : values;
      if (!patch) continue;
      if (lastValues) store.table(def).set(entity, patch);
      else store.table(def).insert(entity, patch);
      recordsChanged = true;
    }
    for (const [beh, state] of next.states) {
      const lastState = last.states.get(beh);
      const patch = lastState ? diffRow(beh.stateTable, lastState, state) : state;
      if (!patch) continue;
      if (lastState) {
        store.table(beh.stateTable).set(entity, patch);
      } else {
        beh.attach(store, entity, state, { autoAttachRequired: options.autoAttachRequired });
        mounting.push({ entity, beh });
      }
      recordsChanged = true;
    }
    changed ||= move !== null || relinked || recordsChanged;
  }
  const entityBySpec = new Map(kept.map(({ spec, entity }) => [spec, entity]));
  added.forEach((spec, i) => entityBySpec.set(spec, spawned[i]!));
  const scene = describeMounted(
    after,
    resolved,
    resolved.map((spec) => entityBySpec.get(spec)!),
    byName,
  );
  if (changed) {
    recomputeHierarchyDepths(store);
    propagateTransforms(store);
    for (const { entity, beh } of mounting) beh.mount(store, entity, { procedures: options.procedures });
  }
  return { scene: { ...scene, onEnterResult: mounted.onEnterResult }, entitiesChanged: changed };
}

/** Removes everything `mountScene` spawned, with its rows in every table. */
export function unmountScene(store: WorldStore, mounted: MountedScene): void {
  for (const entity of mounted.entities) store.despawn(entity);
}
