/**
 * `defineBehavior` (SoA row-attached entity behaviors with a single preallocated static
 * monomorphic cursor `self` — zero `Proxy`, zero per-entity allocations)
 * and `defineProcedure` / `ProcedureRegistry` (deterministic `ProcId` integer dispatch).
 */

import { Transform } from './hierarchy.ts';
import { defineRowAccessors, type RowPointer } from './row.ts';
import {
  defineTable,
  type EntityId,
  type InferRow,
  type Lifetime,
  type SchemaInput,
  type SyncPolicy,
  type TableDef,
  type TableStorage,
  type WorldStore,
} from './store.ts';

// ---------------------------------------------------------------------------
// Static monomorphic row cursors (no Proxy, zero per-entity allocations)
// ---------------------------------------------------------------------------

type InternalCursor = RowPointer;

function createStaticTableCursor<S extends SchemaInput>(def: TableDef<S>): InternalCursor & InferRow<S> {
  const cursor: InternalCursor = { _table: null, _row: -1 };
  defineRowAccessors(cursor, def, () => cursor);
  return cursor as InternalCursor & InferRow<S>;
}

const tryGetCursorPool = new WeakMap<TableDef<any>, InternalCursor>();

function getReusableCursor<S extends SchemaInput>(def: TableDef<S>): InternalCursor & InferRow<S> {
  let cursor = tryGetCursorPool.get(def);
  if (!cursor) {
    cursor = createStaticTableCursor(def);
    tryGetCursorPool.set(def, cursor);
  }
  return cursor as InternalCursor & InferRow<S>;
}

// ---------------------------------------------------------------------------
// defineBehavior
// ---------------------------------------------------------------------------

export type UseMap = Record<string, TableDef<any>>;

export type BoundUseCursors<U extends UseMap> = {
  readonly [K in keyof U]: U[K] extends TableDef<infer S> ? InferRow<S> : never;
};

export interface BehaviorContext {
  readonly store: WorldStore;
  readonly procedures?: ProcedureRegistry;
  readonly interactor?: EntityId;
}

export type BehaviorSelf<
  S extends SchemaInput,
  Sc extends SchemaInput | undefined,
  U extends UseMap,
> = InferRow<S> & {
  readonly entity: EntityId;
  readonly transform: InferRow<typeof Transform.schema>;
  readonly scratch: Sc extends SchemaInput ? InferRow<Sc> : undefined;
  tryGet<Other extends SchemaInput>(tableDef: TableDef<Other>): InferRow<Other> | null;
} & BoundUseCursors<U>;

export interface BehaviorConfig<
  S extends SchemaInput,
  Sc extends SchemaInput | undefined = undefined,
  U extends UseMap = Record<never, never>,
> {
  /** Defaults to the name of the table given as `state`. */
  readonly name?: string;
  readonly lifetime?: Lifetime;
  readonly sync?: SyncPolicy;
  /**
   * The columns of the behavior's own state table, or a table made with `defineTable`, for state that other code reads
   * without importing the behavior. `lifetime` and `sync` are then the table's own.
   */
  readonly state: S | TableDef<S>;
  readonly scratch?: Sc;
  readonly use?: U;
  readonly onMount?: (self: BehaviorSelf<S, Sc, U>, ctx: BehaviorContext) => void;
  readonly onEach?: (self: BehaviorSelf<S, Sc, U>, dt: number, ctx: BehaviorContext) => void;
  readonly onTickBatch?: (
    state: TableStorage<S>,
    scratch: Sc extends SchemaInput ? TableStorage<Sc> : null,
    dt: number,
    ctx: BehaviorContext,
  ) => void;
  readonly onInteract?: (self: BehaviorSelf<S, Sc, U>, ctx: BehaviorContext) => void;
  readonly onOverlap?: (self: BehaviorSelf<S, Sc, U>, other: EntityId, ctx: BehaviorContext) => void;
}

export interface AttachOptions {
  /** Automatically insert missing `Transform` and `use` required components with defaults. Default `false`. */
  readonly autoAttachRequired?: boolean;
}

export interface BehaviorDef<
  S extends SchemaInput = SchemaInput,
  Sc extends SchemaInput | undefined = undefined,
  U extends UseMap = Record<never, never>,
> {
  readonly name: string;
  /** Public logical state table (default `lifetime: 'session'`). */
  readonly stateTable: TableDef<S>;
  /** Module-private `lifetime: 'ephemeral'` working table metadata (for internal runtime). */
  readonly hasScratch: boolean;
  /** RequireComponent metadata map for Studio Inspector & Build static validation. */
  readonly requiredComponents: Readonly<U>;
  readonly requiredTableList: readonly TableDef<any>[];

  attach(
    store: WorldStore,
    entity: EntityId,
    initialState?: Partial<InferRow<S>>,
    options?: AttachOptions,
  ): void;
  detach(store: WorldStore, entity: EntityId): void;
  has(store: WorldStore, entity: EntityId): boolean;
  validateEntity(store: WorldStore, entity: EntityId): readonly string[];

  mount(store: WorldStore, entity: EntityId, ctx?: Partial<BehaviorContext>): void;
  tick(store: WorldStore, dt: number, ctx?: Partial<BehaviorContext>): void;
  interact(store: WorldStore, entity: EntityId, ctx?: Partial<BehaviorContext>): void;
  overlap(store: WorldStore, entity: EntityId, other: EntityId, ctx?: Partial<BehaviorContext>): void;
}

let anonBehaviorCounter = 1;

const isTableDef = <S extends SchemaInput>(state: S | TableDef<S>): state is TableDef<S> =>
  (state as TableDef<S>).kind === 'table' && Array.isArray((state as TableDef<S>).fields);

export function defineBehavior<
  S extends SchemaInput,
  Sc extends SchemaInput | undefined = undefined,
  U extends UseMap = Record<never, never>,
>(config: BehaviorConfig<S, Sc, U>): BehaviorDef<S, Sc, U> {
  const given = isTableDef(config.state) ? config.state : null;
  const name = config.name ?? given?.name ?? `Behavior_${anonBehaviorCounter++}`;

  const stateTable =
    given ??
    defineTable(name, config.state as S, {
      lifetime: config.lifetime ?? 'session',
      sync: config.sync ?? 'local',
      isPrivate: false,
    });

  const scratchTable = config.scratch
    ? defineTable(`__scratch__${name}`, config.scratch, {
        lifetime: 'ephemeral',
        sync: 'local',
        isPrivate: true,
      })
    : null;

  const useMap = (config.use ?? {}) as U;
  const useEntries = Object.entries(useMap) as Array<[string, TableDef<any>]>;
  const requiredTableList: TableDef<any>[] = useEntries.map(([, def]) => def);

  /** The entities a tick goes over, taken before it starts so that rows may come and go meanwhile. */
  let ticking: EntityId[] = [];

  // Build ONE preallocated static monomorphic cursor `self` for the lifetime of the program.
  const stateCursorRef: InternalCursor = { _table: null, _row: -1 };
  const transformCursor = createStaticTableCursor(Transform);
  const scratchCursor = scratchTable ? createStaticTableCursor(scratchTable) : null;
  const depCursors: Array<{ alias: string; def: TableDef<any>; cursor: InternalCursor }> = [];

  for (let i = 0; i < useEntries.length; i++) {
    const [alias, depDef] = useEntries[i]!;
    depCursors.push({
      alias,
      def: depDef,
      cursor: createStaticTableCursor(depDef),
    });
  }

  let currentEntity: EntityId = 0;
  let currentStore: WorldStore | null = null;

  const selfObj: Record<string, unknown> = {
    get entity(): EntityId {
      return currentEntity;
    },
    get transform() {
      return transformCursor;
    },
    get scratch() {
      return scratchCursor ?? undefined;
    },
    tryGet<Other extends SchemaInput>(tableDef: TableDef<Other>): InferRow<Other> | null {
      if (!currentStore || !currentStore.hasTable(tableDef)) return null;
      const tbl = currentStore.table(tableDef);
      const row = tbl.rowOf(currentEntity);
      if (row === -1) return null;
      const c = getReusableCursor(tableDef);
      c._table = tbl;
      c._row = row;
      return c;
    },
  };

  defineRowAccessors(selfObj, stateTable, () => stateCursorRef);

  for (let i = 0; i < depCursors.length; i++) {
    const dep = depCursors[i]!;
    Object.defineProperty(selfObj, dep.alias, {
      enumerable: true,
      configurable: false,
      get() {
        return dep.cursor;
      },
    });
  }

  const staticSelf = selfObj as BehaviorSelf<S, Sc, U>;

  function bindCursorForEntity(
    store: WorldStore,
    stateTbl: TableStorage<S>,
    scratchTbl: TableStorage<any> | null,
    xformTbl: TableStorage<typeof Transform.schema>,
    depTables: readonly TableStorage<any>[],
    row: number,
    entity: EntityId,
  ): boolean {
    currentStore = store;
    currentEntity = entity;
    stateCursorRef._table = stateTbl;
    stateCursorRef._row = row;

    const xRow = xformTbl.rowOf(entity);
    if (xRow === -1) return false;
    transformCursor._table = xformTbl;
    transformCursor._row = xRow;

    if (scratchCursor && scratchTbl) {
      let scRow = scratchTbl.rowOf(entity);
      if (scRow === -1) {
        scRow = scratchTbl.insert(entity);
      }
      scratchCursor._table = scratchTbl;
      scratchCursor._row = scRow;
    }

    for (let i = 0; i < depCursors.length; i++) {
      const dep = depCursors[i]!;
      const depTbl = depTables[i]!;
      const depRow = depTbl.rowOf(entity);
      if (depRow === -1) return false;
      dep.cursor._table = depTbl;
      dep.cursor._row = depRow;
    }

    return true;
  }

  function resolveDepTables(store: WorldStore): TableStorage<any>[] {
    const out: TableStorage<any>[] = new Array(depCursors.length);
    for (let i = 0; i < depCursors.length; i++) {
      out[i] = store.table(depCursors[i]!.def);
    }
    return out;
  }

  function makeContext(store: WorldStore, partial?: Partial<BehaviorContext>): BehaviorContext {
    return {
      store,
      procedures: partial?.procedures,
      interactor: partial?.interactor,
    };
  }

  return {
    name,
    stateTable,
    hasScratch: scratchTable !== null,
    requiredComponents: useMap,
    requiredTableList,

    validateEntity(store: WorldStore, entity: EntityId): readonly string[] {
      const missing: string[] = [];
      if (!store.table(Transform).has(entity)) {
        missing.push(Transform.name);
      }
      for (let i = 0; i < depCursors.length; i++) {
        const def = depCursors[i]!.def;
        if (!store.table(def).has(entity)) {
          missing.push(def.name);
        }
      }
      return missing;
    },

    attach(
      store: WorldStore,
      entity: EntityId,
      initialState?: Partial<InferRow<S>>,
      options?: AttachOptions,
    ): void {
      const auto = options?.autoAttachRequired ?? false;
      const xform = store.table(Transform);
      if (!xform.has(entity)) {
        if (auto) xform.insert(entity);
        else {
          throw new Error(
            `Cannot attach behavior "${name}" to entity ${entity}: missing required component "Transform"`,
          );
        }
      }

      for (let i = 0; i < depCursors.length; i++) {
        const def = depCursors[i]!.def;
        const tbl = store.table(def);
        if (!tbl.has(entity)) {
          if (auto) tbl.insert(entity);
          else {
            throw new Error(
              `Cannot attach behavior "${name}" to entity ${entity}: missing required component "${def.name}"`,
            );
          }
        }
      }

      store.table(stateTable).insert(entity, initialState);
      if (scratchTable) {
        store.table(scratchTable).insert(entity);
      }
    },

    detach(store: WorldStore, entity: EntityId): void {
      store.table(stateTable).remove(entity);
      if (scratchTable && store.hasTable(scratchTable)) {
        store.table(scratchTable).remove(entity);
      }
    },

    has(store: WorldStore, entity: EntityId): boolean {
      return store.hasTable(stateTable) && store.table(stateTable).has(entity);
    },

    mount(store: WorldStore, entity: EntityId, partialCtx?: Partial<BehaviorContext>): void {
      if (!config.onMount) return;
      if (!store.isTablePopulated(stateTable)) return;
      const stateTbl = store.table(stateTable);
      const row = stateTbl.rowOf(entity);
      if (row === -1) return;
      const scratchTbl = scratchTable ? store.table(scratchTable) : null;
      const xformTbl = store.table(Transform);
      const depTables = resolveDepTables(store);
      if (!bindCursorForEntity(store, stateTbl, scratchTbl, xformTbl, depTables, row, entity)) {
        throw new Error(`Behavior "${name}" mount failed: missing required components on entity ${entity}`);
      }
      config.onMount(staticSelf, makeContext(store, partialCtx));
    },

    tick(store: WorldStore, dt: number, partialCtx?: Partial<BehaviorContext>): void {
      if (!store.isTablePopulated(stateTable)) return;
      const stateTbl = store.table(stateTable);
      const scratchTbl = scratchTable ? store.table(scratchTable) : null;
      const ctx = makeContext(store, partialCtx);

      if (config.onTickBatch) {
        config.onTickBatch(
          stateTbl,
          (scratchTbl ?? null) as Sc extends SchemaInput ? TableStorage<Sc> : null,
          dt,
          ctx,
        );
      }

      if (config.onEach) {
        const xformTbl = store.table(Transform);
        const depTables = resolveDepTables(store);
        const count = stateTbl.count;
        const entities = ticking;
        // Taken away for the length of the tick, so that a tick started from inside `onEach` uses a list of its own.
        ticking = [];
        for (let row = 0; row < count; row++) entities[row] = stateTbl.entities[row]!;
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!;
          const row = stateTbl.rowOf(entity);
          if (row === -1) continue;
          if (bindCursorForEntity(store, stateTbl, scratchTbl, xformTbl, depTables, row, entity)) {
            config.onEach(staticSelf, dt, ctx);
          }
        }
        ticking = entities;
      }
    },

    interact(store: WorldStore, entity: EntityId, partialCtx?: Partial<BehaviorContext>): void {
      if (!config.onInteract || !store.isTablePopulated(stateTable)) return;
      const stateTbl = store.table(stateTable);
      const row = stateTbl.rowOf(entity);
      if (row === -1) return;
      const scratchTbl = scratchTable ? store.table(scratchTable) : null;
      const xformTbl = store.table(Transform);
      const depTables = resolveDepTables(store);
      if (bindCursorForEntity(store, stateTbl, scratchTbl, xformTbl, depTables, row, entity)) {
        config.onInteract(staticSelf, makeContext(store, partialCtx));
      }
    },

    overlap(
      store: WorldStore,
      entity: EntityId,
      other: EntityId,
      partialCtx?: Partial<BehaviorContext>,
    ): void {
      if (!config.onOverlap || !store.isTablePopulated(stateTable)) return;
      const stateTbl = store.table(stateTable);
      const row = stateTbl.rowOf(entity);
      if (row === -1) return;
      const scratchTbl = scratchTable ? store.table(scratchTable) : null;
      const xformTbl = store.table(Transform);
      const depTables = resolveDepTables(store);
      if (bindCursorForEntity(store, stateTbl, scratchTbl, xformTbl, depTables, row, entity)) {
        config.onOverlap(staticSelf, other, makeContext(store, partialCtx));
      }
    },
  };
}

// ---------------------------------------------------------------------------
// defineProcedure & ProcedureRegistry (zero-reflection ProcId integer dispatch)
// ---------------------------------------------------------------------------

export type ProcId = number;
export type SavePolicy = 'allow' | 'defer' | 'block';

export interface ProcedureContext {
  readonly store: WorldStore;
  readonly registry: ProcedureRegistry;
}

export interface ProcedureConfig<Args = void, Ret = void> {
  readonly name: string;
  readonly args?: SchemaInput;
  readonly returns?: string;
  readonly savePolicy?: SavePolicy;
  readonly run: (ctx: ProcedureContext, args: Args) => Ret | Promise<Ret>;
}

export interface ProcedureDef<Args = void, Ret = void> {
  readonly name: string;
  readonly args?: SchemaInput;
  readonly returns?: string;
  readonly savePolicy: SavePolicy;
  readonly run: (ctx: ProcedureContext, args: Args) => Ret | Promise<Ret>;
}

export function defineProcedure<Args = void, Ret = void>(
  config: ProcedureConfig<Args, Ret>,
): ProcedureDef<Args, Ret> {
  return {
    name: config.name,
    args: config.args,
    returns: config.returns,
    savePolicy: config.savePolicy ?? 'allow',
    run: config.run,
  };
}

export class ProcedureRegistry {
  private readonly procs: ProcedureDef<any, any>[] = [];
  private readonly nameToId = new Map<string, ProcId>();

  /** Registers a procedure and returns its deterministic integer `ProcId`. */
  register<Args, Ret>(proc: ProcedureDef<Args, Ret>): ProcId {
    const existing = this.nameToId.get(proc.name);
    if (existing !== undefined) {
      this.procs[existing] = proc;
      return existing;
    }
    const id = this.procs.length;
    this.procs.push(proc);
    this.nameToId.set(proc.name, id);
    return id;
  }

  getId(name: string): ProcId {
    const id = this.nameToId.get(name);
    if (id === undefined) {
      throw new Error(`Unknown procedure "${name}"`);
    }
    return id;
  }

  has(name: string): boolean {
    return this.nameToId.has(name);
  }

  /** The names of all procedures, in the order they were registered. */
  names(): string[] {
    return [...this.nameToId.keys()];
  }

  getById(id: ProcId): ProcedureDef<any, any> | undefined {
    return this.procs[id];
  }

  getByName(name: string): ProcedureDef<any, any> | undefined {
    const id = this.nameToId.get(name);
    return id !== undefined ? this.procs[id] : undefined;
  }

  /** Zero-reflection O(1) array dispatch by integer `ProcId`. */
  invokeById<Ret = unknown>(id: ProcId, store: WorldStore, args?: unknown): Ret | Promise<Ret> {
    const proc = this.procs[id];
    if (!proc) {
      throw new Error(`Invalid ProcId ${id}`);
    }
    return proc.run({ store, registry: this }, args) as Ret | Promise<Ret>;
  }

  invokeByName<Ret = unknown>(name: string, store: WorldStore, args?: unknown): Ret | Promise<Ret> {
    return this.invokeById<Ret>(this.getId(name), store, args);
  }

  list(): readonly { readonly id: ProcId; readonly def: ProcedureDef<any, any> }[] {
    const out: { id: ProcId; def: ProcedureDef<any, any> }[] = new Array(this.procs.length);
    for (let i = 0; i < this.procs.length; i++) {
      out[i] = { id: i, def: this.procs[i]! };
    }
    return out;
  }
}
