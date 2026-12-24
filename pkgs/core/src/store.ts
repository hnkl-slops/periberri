/**
 * Unified Schema-driven World Store (Resource<S> + SoA Table<S>).
 *
 * Key guarantees:
 * - Zero `Proxy` usage: raw TypedArray SoA columns + monotonic `changedTick`.
 * - Lazy 0-byte allocation for `'scene'` and `'ephemeral'` tables until `reserve`/`insert`.
 * - `'scene'` and `'ephemeral'` numeric columns allocate out of `SceneArena` (O(1) reset).
 * - Scene hibernation (`hibernateScene` / `wakeScene`) freezes `'scene'` state into compact
 *   binary bytes via `@periberri/net` and releases SoA buffers immediately.
 * - Backward-compatible `.psav` persistence (`saveLifetime` / `loadLifetime`) with field-name
 *   matching, automatic defaults for added fields, safe skipping of removed fields, and CRC32 envelope.
 * - Replicated snapshot serialization (`saveReplicatedSnapshot` / `applyReplicatedSnapshot`).
 * - Sandbox `fork()` sharing `'profile'` read-only (or cloned) for Novel scene replay / speculation.
 */

import {
  PSAV_MAGIC,
  PSNP_MAGIC,
  Reader,
  Writer,
  computeShapeHash,
  packEnvelope,
  unpackEnvelope,
} from '@periberri/net';
import { SceneArena, type SceneArenaOptions } from './arena.ts';

export type EntityId = number;

export type Lifetime = 'ephemeral' | 'scene' | 'session' | 'profile';
export type SyncPolicy = 'local' | 'replicated';
export type FieldKind = 'f32' | 'i32' | 'u32' | 'bool' | 'str' | 'entity' | 'f64';

const FIELD_KIND_TAG: Record<FieldKind, number> = {
  f32: 1,
  i32: 2,
  u32: 3,
  bool: 4,
  str: 5,
  entity: 6,
  f64: 7,
};

const TAG_TO_FIELD_KIND: Record<number, FieldKind> = {
  1: 'f32',
  2: 'i32',
  3: 'u32',
  4: 'bool',
  5: 'str',
  6: 'entity',
  7: 'f64',
};

const STORE_SAVE_VERSION = 1;
const STORE_SNAP_VERSION = 1;
/** Envelope flag of a save that lists its free entities. Saves without it are read as well. */
const SAVE_LISTS_FREE_ENTITIES = 1;

const FIELD_SPEC_BRAND = Symbol('periberri.fieldSpec');

export interface FieldSpec<T = unknown> {
  readonly [FIELD_SPEC_BRAND]: true;
  readonly kind: FieldKind;
  readonly default: T;
  readonly min?: number;
  readonly max?: number;
}

export type SchemaEntry = FieldSpec<number> | FieldSpec<boolean> | FieldSpec<string> | number | boolean | string;
export type SchemaInput = Record<string, SchemaEntry>;

export type InferFieldValue<E> = E extends FieldSpec<infer V>
  ? V
  : E extends number
    ? number
    : E extends boolean
      ? boolean
      : E extends string
        ? string
        : never;

export type InferRow<S extends SchemaInput> = {
  [K in keyof S]: InferFieldValue<S[K]>;
};

export type ColumnForEntry<E> = E extends FieldSpec<infer V>
  ? V extends boolean
    ? Uint8Array
    : V extends string
      ? string[]
      : Float32Array | Float64Array | Int32Array | Uint32Array
  : E extends boolean
    ? Uint8Array
    : E extends string
      ? string[]
      : Float32Array;

export type ColumnArray = Float32Array | Float64Array | Int32Array | Uint32Array | Uint8Array | string[];

export type ColumnsForSchema<S extends SchemaInput> = {
  [K in keyof S]: ColumnForEntry<S[K]>;
};

function makeSpec<T>(kind: FieldKind, def: T, min?: number, max?: number): FieldSpec<T> {
  return {
    [FIELD_SPEC_BRAND]: true,
    kind,
    default: def,
    min,
    max,
  };
}

/** Schema field builders for `defineResource`, `defineTable`, and `defineBehavior`. */
export const t = {
  f32(def = 0): FieldSpec<number> {
    return makeSpec('f32', def);
  },
  /** For a number that has to come back exactly as it was written, such as one compared for equality. */
  f64(def = 0): FieldSpec<number> {
    return makeSpec('f64', def);
  },
  i32(def = 0): FieldSpec<number> {
    return makeSpec('i32', def | 0);
  },
  u32(def = 0): FieldSpec<number> {
    return makeSpec('u32', def >>> 0);
  },
  bool(def = false): FieldSpec<boolean> {
    return makeSpec('bool', def);
  },
  /** `T` names the only strings the field is meant to hold. The type checker and Studio read it, and nothing checks it as the game runs. */
  str<T extends string = string>(def: NoInfer<T> = '' as T): FieldSpec<T> {
    return makeSpec('str', def);
  },
  entity(def: EntityId = 0): FieldSpec<EntityId> {
    return makeSpec('entity', def | 0);
  },
  range(min: number, max: number, def = min): FieldSpec<number> {
    return makeSpec('f32', def, min, max);
  },
} as const;

export function isFieldSpec(value: unknown): value is FieldSpec {
  return typeof value === 'object' && value !== null && FIELD_SPEC_BRAND in value;
}

export interface NormalizedField {
  readonly name: string;
  readonly spec: FieldSpec;
}

export function normalizeSchema(schema: SchemaInput): readonly NormalizedField[] {
  const keys = Object.keys(schema);
  const out: NormalizedField[] = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i]!;
    const raw = schema[name]!;
    let spec: FieldSpec;
    if (isFieldSpec(raw)) {
      spec = raw;
    } else if (typeof raw === 'number') {
      spec = t.f32(raw);
    } else if (typeof raw === 'boolean') {
      spec = t.bool(raw);
    } else if (typeof raw === 'string') {
      spec = t.str(raw);
    } else {
      throw new Error(`Unsupported schema field default for "${name}"`);
    }
    out[i] = { name, spec };
  }
  return out;
}

function buildSchemaShape(prefix: string, name: string, fields: readonly NormalizedField[]): string {
  const parts: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    parts.push(`${f.name}:${f.spec.kind}`);
  }
  return `${prefix}:${name}{${parts.join(',')}}`;
}

export interface SchemaOptions {
  readonly lifetime?: Lifetime;
  readonly sync?: SyncPolicy;
  readonly isPrivate?: boolean;
}

export interface ResourceDef<S extends SchemaInput = SchemaInput> {
  readonly kind: 'resource';
  readonly name: string;
  readonly schema: S;
  readonly fields: readonly NormalizedField[];
  readonly lifetime: Lifetime;
  readonly sync: SyncPolicy;
  readonly isPrivate: boolean;
  readonly shape: string;
}

export interface TableDef<S extends SchemaInput = SchemaInput> {
  readonly kind: 'table';
  readonly name: string;
  readonly schema: S;
  readonly fields: readonly NormalizedField[];
  readonly lifetime: Lifetime;
  readonly sync: SyncPolicy;
  readonly isPrivate: boolean;
  readonly shape: string;
}

export function defineResource<S extends SchemaInput>(
  name: string,
  schema: S,
  options?: SchemaOptions,
): ResourceDef<S> {
  const fields = normalizeSchema(schema);
  return {
    kind: 'resource',
    name,
    schema,
    fields,
    lifetime: options?.lifetime ?? 'session',
    sync: options?.sync ?? 'local',
    isPrivate: options?.isPrivate ?? false,
    shape: buildSchemaShape('res', name, fields),
  };
}

export function defineTable<S extends SchemaInput>(
  name: string,
  schema: S,
  options?: SchemaOptions,
): TableDef<S> {
  const fields = normalizeSchema(schema);
  return {
    kind: 'table',
    name,
    schema,
    fields,
    lifetime: options?.lifetime ?? 'scene',
    sync: options?.sync ?? 'local',
    isPrivate: options?.isPrivate ?? false,
    shape: buildSchemaShape('tbl', name, fields),
  };
}

// ---------------------------------------------------------------------------
// Empty sentinel arrays for 0-byte lazy scene/ephemeral tables
// ---------------------------------------------------------------------------

const EMPTY_F32 = new Float32Array(0);
const EMPTY_F64 = new Float64Array(0);
const EMPTY_I32 = new Int32Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_U8 = new Uint8Array(0);

function emptyColumnForKind(kind: FieldKind): ColumnArray {
  switch (kind) {
    case 'f32':
      return EMPTY_F32;
    case 'f64':
      return EMPTY_F64;
    case 'i32':
    case 'entity':
      return EMPTY_I32;
    case 'u32':
      return EMPTY_U32;
    case 'bool':
      return EMPTY_U8;
    case 'str':
      return [];
  }
}

function allocColumn(kind: FieldKind, capacity: number, arena: SceneArena | null): ColumnArray {
  switch (kind) {
    case 'f32':
      return arena ? arena.allocF32(capacity) : new Float32Array(capacity);
    case 'f64':
      return arena ? arena.allocF64(capacity) : new Float64Array(capacity);
    case 'i32':
    case 'entity':
      return arena ? arena.allocI32(capacity) : new Int32Array(capacity);
    case 'u32':
      return arena ? arena.allocU32(capacity) : new Uint32Array(capacity);
    case 'bool':
      return arena ? arena.allocU8(capacity) : new Uint8Array(capacity);
    case 'str':
      return new Array<string>(capacity).fill('');
  }
}

/**
 * Converts `value` to what a column of `kind` holds, and writes it.
 *
 * Each case assigns through a variable of the one array type of its kind. A native build made by Perry silently drops
 * an assignment to `col` itself, also with a cast.
 */
export function writeColumnValue(col: ColumnArray, kind: FieldKind, row: number, value: unknown): void {
  switch (kind) {
    case 'f32': {
      const values = col as Float32Array;
      values[row] = Number(value);
      break;
    }
    case 'f64': {
      const values = col as Float64Array;
      values[row] = Number(value);
      break;
    }
    case 'i32':
    case 'entity': {
      const values = col as Int32Array;
      values[row] = Number(value);
      break;
    }
    case 'u32': {
      const values = col as Uint32Array;
      values[row] = Number(value);
      break;
    }
    case 'bool': {
      const values = col as Uint8Array;
      values[row] = value ? 1 : 0;
      break;
    }
    case 'str': {
      const values = col as string[];
      values[row] = String(value);
      break;
    }
  }
}

function copyColumnPrefix(dst: ColumnArray, src: ColumnArray, count: number): void {
  if (count === 0) return;
  if (Array.isArray(dst) && Array.isArray(src)) {
    for (let i = 0; i < count; i++) dst[i] = src[i]!;
  } else if (!Array.isArray(dst) && !Array.isArray(src)) {
    (dst as Float32Array).set((src as Float32Array).subarray(0, count), 0);
  }
}

// ---------------------------------------------------------------------------
// ResourceStorage<S>
// ---------------------------------------------------------------------------

export class ResourceStorage<S extends SchemaInput = SchemaInput> {
  readonly def: ResourceDef<S>;
  readonly data: InferRow<S>;
  changedTick = 0;

  private readonly getTick: () => number;
  private readonly readOnly: boolean;
  private readonly onChangedCallback: () => void;

  constructor(
    def: ResourceDef<S>,
    getTick: () => number,
    onChangedCallback: () => void,
    readOnly = false,
    backingData?: InferRow<S>,
  ) {
    this.def = def;
    this.getTick = getTick;
    this.onChangedCallback = onChangedCallback;
    this.readOnly = readOnly;
    if (backingData) {
      this.data = backingData;
    } else {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < def.fields.length; i++) {
        const f = def.fields[i]!;
        obj[f.name] = f.spec.default;
      }
      this.data = obj as InferRow<S>;
    }
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw new Error(`Resource "${this.def.name}" is read-only in this forked WorldStore`);
    }
  }

  get(): Readonly<InferRow<S>> {
    return this.data;
  }

  set(patch: Partial<InferRow<S>>): void {
    this.assertWritable();
    const fields = this.def.fields;
    let mutated = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const key = f.name as keyof InferRow<S>;
      if (key in patch) {
        const nextVal = patch[key];
        if (nextVal !== undefined) {
          this.data[key] = nextVal;
          mutated = true;
        }
      }
    }
    if (mutated) {
      this.markChanged();
    }
  }

  reset(): void {
    this.assertWritable();
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      (this.data as Record<string, unknown>)[f.name] = f.spec.default;
    }
    this.markChanged();
  }

  markChanged(): void {
    this.assertWritable();
    this.changedTick = this.getTick();
    this.onChangedCallback();
  }
}

// ---------------------------------------------------------------------------
// TableStorage<S> (SoA TypedArray columns + sparse-dense EntityId mapping)
// ---------------------------------------------------------------------------

export class TableStorage<S extends SchemaInput = SchemaInput> {
  readonly def: TableDef<S>;
  readonly columns: ColumnsForSchema<S>;
  /** Dense array of `EntityId`s for active rows `[0..count)`. */
  entities: Int32Array = EMPTY_I32;
  /** Number of active rows. */
  count = 0;
  /** Allocated row capacity (`0` until lazy first `reserve`/`insert` for scene/ephemeral tables). */
  capacity = 0;
  /** Monotonic tick stamp updated on every structural or field mutation. */
  changedTick = 0;

  /** Sparse lookup `entityToRow[entityId] -> rowIndex` (`-1` if absent). */
  private entityToRow: Int32Array = EMPTY_I32;
  private readonly arena: SceneArena | null;
  private readonly getTick: () => number;
  private readonly onChangedCallback: () => void;
  private readonly readOnly: boolean;

  constructor(
    def: TableDef<S>,
    arena: SceneArena | null,
    getTick: () => number,
    onChangedCallback: () => void,
    readOnly = false,
  ) {
    this.def = def;
    this.arena = arena;
    this.getTick = getTick;
    this.onChangedCallback = onChangedCallback;
    this.readOnly = readOnly;

    const cols: Record<string, ColumnArray> = {};
    for (let i = 0; i < def.fields.length; i++) {
      const f = def.fields[i]!;
      cols[f.name] = emptyColumnForKind(f.spec.kind);
    }
    this.columns = cols as ColumnsForSchema<S>;
  }

  get allocated(): boolean {
    return this.capacity > 0;
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw new Error(`Table "${this.def.name}" is read-only in this forked WorldStore`);
    }
  }

  private ensureSparseCapacity(entityId: EntityId): void {
    if (entityId < this.entityToRow.length) return;
    let nextLen = Math.max(64, this.entityToRow.length);
    while (nextLen <= entityId) nextLen *= 2;
    const grown = new Int32Array(nextLen);
    grown.fill(-1);
    if (this.entityToRow.length > 0) {
      grown.set(this.entityToRow, 0);
    }
    this.entityToRow = grown;
  }

  /** Ensures SoA column storage for at least `minCapacity` rows. */
  reserve(minCapacity: number): void {
    this.assertWritable();
    if (minCapacity <= this.capacity) return;
    let nextCap = this.capacity === 0 ? Math.max(16, minCapacity) : this.capacity;
    while (nextCap < minCapacity) nextCap *= 2;

    const useArena = this.def.lifetime === 'scene' || this.def.lifetime === 'ephemeral';
    const allocArena = useArena ? this.arena : null;

    const nextEntities = allocArena ? allocArena.allocI32(nextCap) : new Int32Array(nextCap);
    if (this.count > 0) {
      nextEntities.set(this.entities.subarray(0, this.count), 0);
    }
    this.entities = nextEntities;

    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const prev = cols[f.name]!;
      const next = allocColumn(f.spec.kind, nextCap, allocArena);
      copyColumnPrefix(next, prev, this.count);
      cols[f.name] = next;
    }

    this.capacity = nextCap;
  }

  rowOf(entity: EntityId): number {
    if (entity <= 0 || entity >= this.entityToRow.length) return -1;
    return this.entityToRow[entity]!;
  }

  has(entity: EntityId): boolean {
    return this.rowOf(entity) !== -1;
  }

  /** Inserts or updates `entity` and returns its dense row index. */
  insert(entity: EntityId, initial?: Partial<InferRow<S>>): number {
    this.assertWritable();
    const existing = this.rowOf(entity);
    if (existing !== -1) {
      if (initial) this.setRow(existing, initial);
      return existing;
    }

    if (this.count >= this.capacity) {
      this.reserve(this.count + 1);
    }
    this.ensureSparseCapacity(entity);

    const row = this.count++;
    this.entities[row] = entity;
    this.entityToRow[entity] = row;

    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const rawVal =
        initial && f.name in initial
          ? (initial as Record<string, unknown>)[f.name]
          : f.spec.default;
      const val = rawVal !== undefined ? rawVal : f.spec.default;
      const col = cols[f.name]!;
      writeColumnValue(col, f.spec.kind, row, val);
    }

    this.markChanged();
    return row;
  }

  /** Updates fields at dense `row` index. */
  setRow(row: number, patch: Partial<InferRow<S>>): void {
    this.assertWritable();
    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    let mutated = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      if (!(f.name in patch)) continue;
      const val = (patch as Record<string, unknown>)[f.name];
      if (val === undefined) continue;
      const col = cols[f.name]!;
      writeColumnValue(col, f.spec.kind, row, val);
      mutated = true;
    }
    if (mutated) this.markChanged();
  }

  /** Updates fields for `entity`. Returns `false` if entity is not in this table. */
  set(entity: EntityId, patch: Partial<InferRow<S>>): boolean {
    const row = this.rowOf(entity);
    if (row === -1) return false;
    this.setRow(row, patch);
    return true;
  }

  /** Copies row values for `entity` into `out` (or a new object), or returns `null` if absent. */
  get(entity: EntityId, out?: Partial<InferRow<S>>): InferRow<S> | null {
    const row = this.rowOf(entity);
    if (row === -1) return null;
    const target = (out ?? {}) as Record<string, unknown>;
    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const col = cols[f.name]!;
      if (f.spec.kind === 'bool') {
        target[f.name] = (col as Uint8Array)[row]! !== 0;
      } else if (f.spec.kind === 'str') {
        target[f.name] = (col as string[])[row]!;
      } else {
        target[f.name] = (col as Float32Array | Float64Array | Int32Array | Uint32Array)[row]!;
      }
    }
    return target as InferRow<S>;
  }

  /** Swap-removes `entity` in O(1). Returns `true` if removed. */
  remove(entity: EntityId): boolean {
    this.assertWritable();
    const row = this.rowOf(entity);
    if (row === -1) return false;

    const lastRow = this.count - 1;
    if (row !== lastRow) {
      const movedEntity = this.entities[lastRow]!;
      this.entities[row] = movedEntity;
      this.entityToRow[movedEntity] = row;

      const cols = this.columns as Record<string, ColumnArray>;
      const fields = this.def.fields;
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i]!;
        const col = cols[f.name]!;
        if (Array.isArray(col)) {
          col[row] = col[lastRow]!;
          col[lastRow] = '';
        } else {
          col[row] = col[lastRow]!;
        }
      }
    } else {
      const cols = this.columns as Record<string, ColumnArray>;
      const fields = this.def.fields;
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i]!;
        const col = cols[f.name]!;
        if (Array.isArray(col)) col[lastRow] = '';
      }
    }

    this.entityToRow[entity] = -1;
    this.count = lastRow;
    this.markChanged();
    return true;
  }

  /** Swaps two dense rows `a` and `b` while preserving `entityToRow` consistency. */
  swapRows(a: number, b: number): void {
    this.assertWritable();
    if (a === b) return;
    const entA = this.entities[a]!;
    const entB = this.entities[b]!;
    this.entities[a] = entB;
    this.entities[b] = entA;
    this.entityToRow[entA] = b;
    this.entityToRow[entB] = a;

    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const col = cols[f.name]!;
      if (Array.isArray(col)) {
        const tmp = col[a]!;
        col[a] = col[b]!;
        col[b] = tmp;
      } else {
        const tmp = col[a]!;
        col[a] = col[b]!;
        col[b] = tmp;
      }
    }
  }

  /** Clears all active rows while keeping allocated capacity (for non-scene tables). */
  clear(): void {
    this.assertWritable();
    for (let i = 0; i < this.count; i++) {
      const ent = this.entities[i]!;
      if (ent > 0 && ent < this.entityToRow.length) {
        this.entityToRow[ent] = -1;
      }
    }
    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      const col = cols[f.name]!;
      if (Array.isArray(col)) {
        for (let r = 0; r < this.count; r++) col[r] = '';
      }
    }
    this.count = 0;
    this.markChanged();
  }

  /** Releases backing SoA buffers back to 0-byte lazy sentinels (called on scene unload). */
  deallocate(): void {
    this.assertWritable();
    this.count = 0;
    this.capacity = 0;
    this.entities = EMPTY_I32;
    this.entityToRow = EMPTY_I32;
    const cols = this.columns as Record<string, ColumnArray>;
    const fields = this.def.fields;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!;
      cols[f.name] = emptyColumnForKind(f.spec.kind);
    }
    this.markChanged();
  }

  /** Marks this table modified at the current WorldStore tick (call after direct TypedArray writes). */
  markChanged(): void {
    this.assertWritable();
    this.changedTick = this.getTick();
    this.onChangedCallback();
  }

  /** @internal Copies this table's full state into `target` (used by `fork()`). */
  _copyInto(target: TableStorage<S>): void {
    target.clear();
    if (this.count === 0) return;
    target.reserve(this.count);
    target.count = this.count;
    target.entities.set(this.entities.subarray(0, this.count), 0);
    for (let r = 0; r < this.count; r++) {
      const ent = this.entities[r]!;
      target.ensureSparseCapacity(ent);
      target.entityToRow[ent] = r;
    }
    const srcCols = this.columns as Record<string, ColumnArray>;
    const dstCols = target.columns as Record<string, ColumnArray>;
    for (let i = 0; i < this.def.fields.length; i++) {
      const name = this.def.fields[i]!.name;
      copyColumnPrefix(dstCols[name]!, srcCols[name]!, this.count);
    }
    target.changedTick = this.changedTick;
  }

  /** @internal Creates a read-only view sharing backing columns with this table (for forked profile). */
  _createReadOnlyView(getTick: () => number): TableStorage<S> {
    const view = new TableStorage<S>(this.def, null, getTick, () => {}, true);
    view.entities = this.entities;
    view.entityToRow = this.entityToRow;
    view.count = this.count;
    view.capacity = this.capacity;
    view.changedTick = this.changedTick;
    const dst = view.columns as Record<string, ColumnArray>;
    const src = this.columns as Record<string, ColumnArray>;
    for (let i = 0; i < this.def.fields.length; i++) {
      const name = this.def.fields[i]!.name;
      dst[name] = src[name]!;
    }
    return view;
  }
}

// ---------------------------------------------------------------------------
// Binary serialization helpers for .psav / hibernation / snapshots
// ---------------------------------------------------------------------------

function writeScalarValue(w: Writer, kind: FieldKind, val: unknown): void {
  switch (kind) {
    case 'f32':
      w.f32(Number(val));
      break;
    case 'f64':
      w.f64(Number(val));
      break;
    case 'i32':
    case 'entity':
      w.i32(Number(val) | 0);
      break;
    case 'u32':
      w.u32(Number(val) >>> 0);
      break;
    case 'bool':
      w.bool(Boolean(val));
      break;
    case 'str':
      w.str(String(val));
      break;
  }
}

function readScalarValue(r: Reader, kind: FieldKind): unknown {
  switch (kind) {
    case 'f32':
      return r.f32();
    case 'f64':
      return r.f64();
    case 'i32':
    case 'entity':
      return r.i32();
    case 'u32':
      return r.u32();
    case 'bool':
      return r.bool();
    case 'str':
      return r.str();
  }
}

function writeColumnData(w: Writer, kind: FieldKind, col: ColumnArray, count: number): void {
  switch (kind) {
    case 'f32': {
      const arr = col as Float32Array;
      for (let i = 0; i < count; i++) w.f32(arr[i]!);
      break;
    }
    case 'f64': {
      const arr = col as Float64Array;
      for (let i = 0; i < count; i++) w.f64(arr[i]!);
      break;
    }
    case 'i32':
    case 'entity': {
      const arr = col as Int32Array;
      for (let i = 0; i < count; i++) w.i32(arr[i]!);
      break;
    }
    case 'u32': {
      const arr = col as Uint32Array;
      for (let i = 0; i < count; i++) w.u32(arr[i]!);
      break;
    }
    case 'bool': {
      const arr = col as Uint8Array;
      for (let i = 0; i < count; i++) w.u8(arr[i]!);
      break;
    }
    case 'str': {
      const arr = col as string[];
      for (let i = 0; i < count; i++) w.str(arr[i]!);
      break;
    }
  }
}

function skipColumnData(r: Reader, kind: FieldKind, count: number): void {
  switch (kind) {
    case 'f32':
    case 'i32':
    case 'u32':
    case 'entity':
      r.skip(count * 4);
      break;
    case 'f64':
      r.skip(count * 8);
      break;
    case 'bool':
      r.skip(count);
      break;
    case 'str':
      for (let i = 0; i < count; i++) r.str();
      break;
  }
}

function readColumnDataInto(r: Reader, kind: FieldKind, col: ColumnArray, count: number): void {
  switch (kind) {
    case 'f32': {
      const arr = col as Float32Array;
      for (let i = 0; i < count; i++) arr[i] = r.f32();
      break;
    }
    case 'f64': {
      const arr = col as Float64Array;
      for (let i = 0; i < count; i++) arr[i] = r.f64();
      break;
    }
    case 'i32':
    case 'entity': {
      const arr = col as Int32Array;
      for (let i = 0; i < count; i++) arr[i] = r.i32();
      break;
    }
    case 'u32': {
      const arr = col as Uint32Array;
      for (let i = 0; i < count; i++) arr[i] = r.u32();
      break;
    }
    case 'bool': {
      const arr = col as Uint8Array;
      for (let i = 0; i < count; i++) arr[i] = r.u8();
      break;
    }
    case 'str': {
      const arr = col as string[];
      for (let i = 0; i < count; i++) arr[i] = r.str();
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// WorldStore
// ---------------------------------------------------------------------------

export interface WorldStoreOptions {
  readonly arena?: SceneArenaOptions;
}

export interface ForkOptions {
  /** `'readonly'` shares parent profile read-only (default); `'clone'` copies profile independently. */
  readonly profileMode?: 'readonly' | 'clone';
}

export class WorldStore {
  tick = 1;
  readonly sceneArena: SceneArena;

  private nextEntityId = 1;
  private readonly aliveEntities = new Set<EntityId>();
  private readonly resourcesByName = new Map<string, ResourceStorage<any>>();
  private readonly tablesByName = new Map<string, TableStorage<any>>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly sharedProfileParent: WorldStore | null;

  constructor(options?: WorldStoreOptions, sharedProfileParent: WorldStore | null = null) {
    this.sceneArena = new SceneArena(options?.arena);
    this.sharedProfileParent = sharedProfileParent;
  }

  get entityCount(): number {
    return this.aliveEntities.size;
  }

  advanceTick(): number {
    this.tick += 1;
    return this.tick;
  }

  spawn(): EntityId {
    const id = this.nextEntityId++;
    this.aliveEntities.add(id);
    return id;
  }

  /** Ensures a specific entity ID is registered as alive (used during load/restore). */
  ensureEntity(id: EntityId): void {
    if (id <= 0) return;
    this.aliveEntities.add(id);
    if (id >= this.nextEntityId) {
      this.nextEntityId = id + 1;
    }
  }

  isAlive(entity: EntityId): boolean {
    return this.aliveEntities.has(entity);
  }

  despawn(entity: EntityId): void {
    if (!this.aliveEntities.delete(entity)) return;
    for (const tbl of this.tablesByName.values()) {
      if (tbl.def.lifetime === 'profile' && this.sharedProfileParent !== null) continue;
      if (tbl.has(entity)) {
        tbl.remove(entity);
      }
    }
  }

  private notify(key: string): void {
    const set = this.listeners.get(key);
    if (!set) return;
    for (const cb of set) cb();
  }

  onChange(def: ResourceDef<any> | TableDef<any>, cb: () => void): () => void {
    const key = `${def.kind}:${def.name}`;
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }

  resource<S extends SchemaInput>(def: ResourceDef<S>): ResourceStorage<S> {
    const existing = this.resourcesByName.get(def.name) as ResourceStorage<S> | undefined;
    if (existing) return existing;

    if (def.lifetime === 'profile' && this.sharedProfileParent !== null) {
      const parentRes = this.sharedProfileParent.resource(def);
      const ro = new ResourceStorage<S>(
        def,
        () => this.tick,
        () => {},
        true,
        parentRes.data,
      );
      ro.changedTick = parentRes.changedTick;
      this.resourcesByName.set(def.name, ro);
      return ro;
    }

    const storage = new ResourceStorage<S>(
      def,
      () => this.tick,
      () => this.notify(`resource:${def.name}`),
    );
    this.resourcesByName.set(def.name, storage);
    return storage;
  }

  table<S extends SchemaInput>(def: TableDef<S>): TableStorage<S> {
    const existing = this.tablesByName.get(def.name) as TableStorage<S> | undefined;
    if (existing) return existing;

    if (def.lifetime === 'profile' && this.sharedProfileParent !== null) {
      const parentTbl = this.sharedProfileParent.table(def);
      const ro = parentTbl._createReadOnlyView(() => this.tick);
      this.tablesByName.set(def.name, ro);
      return ro;
    }

    const storage = new TableStorage<S>(
      def,
      this.sceneArena,
      () => this.tick,
      () => this.notify(`table:${def.name}`),
    );
    this.tablesByName.set(def.name, storage);
    return storage;
  }

  hasTable(def: TableDef<any>): boolean {
    return this.tablesByName.has(def.name);
  }

  /** Returns `true` only if the table has been registered and contains at least one row. */
  isTablePopulated(def: TableDef<any>): boolean {
    const tbl = this.tablesByName.get(def.name);
    return tbl !== undefined && tbl.count > 0;
  }

  getChangedTick(def: ResourceDef<any> | TableDef<any>): number {
    if (def.kind === 'resource') {
      return this.resourcesByName.get(def.name)?.changedTick ?? 0;
    }
    return this.tablesByName.get(def.name)?.changedTick ?? 0;
  }

  listResources(): readonly ResourceStorage<any>[] {
    return Array.from(this.resourcesByName.values());
  }

  listTables(): readonly TableStorage<any>[] {
    return Array.from(this.tablesByName.values());
  }

  // -------------------------------------------------------------------------
  // Scene lifecycle: unloadScene, hibernateScene, wakeScene
  // -------------------------------------------------------------------------

  /**
   * Resets all `'scene'` and `'ephemeral'` tables & resources to 0-byte lazy state
   * and rewinds `sceneArena` in O(1) for zero-GC-churn page reuse.
   */
  unloadScene(): void {
    for (const res of this.resourcesByName.values()) {
      if (res.def.lifetime === 'scene' || res.def.lifetime === 'ephemeral') {
        res.reset();
      }
    }
    for (const tbl of this.tablesByName.values()) {
      if (tbl.def.lifetime === 'scene' || tbl.def.lifetime === 'ephemeral') {
        tbl.deallocate();
      }
    }
    this.sceneArena.reset();
  }

  /**
   * Freezes all `'scene'` lifetime state into a compact checksummed binary blob
   * and immediately unloads/deallocates the expanded SoA buffers.
   */
  hibernateScene(): Uint8Array {
    const bytes = this.serializeFiltered(
      (lifetime, _sync, isPrivate) => lifetime === 'scene' && !isPrivate,
      PSAV_MAGIC,
      STORE_SAVE_VERSION,
      false,
    );
    this.unloadScene();
    return bytes;
  }

  /**
   * Restores a hibernated scene onto the `SceneArena`, replacing any active scene state.
   */
  wakeScene(bytes: Uint8Array): void {
    this.unloadScene();
    this.deserializeFiltered(
      bytes,
      (lifetime, _sync, isPrivate) => lifetime === 'scene' && !isPrivate,
      PSAV_MAGIC,
      STORE_SAVE_VERSION,
      false,
    );
  }

  // -------------------------------------------------------------------------
  // Persistence: saveLifetime / loadLifetime (.psav with backward migration)
  // -------------------------------------------------------------------------

  /**
   * Saves all non-private resources & tables of `'session'` or `'profile'` lifetime
   * into a self-describing, CRC32-protected `.psav` binary envelope.
   */
  saveLifetime(lifetime: 'session' | 'profile'): Uint8Array {
    return this.serializeFiltered(
      (lt, _sync, isPrivate) => lt === lifetime && !isPrivate,
      PSAV_MAGIC,
      STORE_SAVE_VERSION,
      false,
      SAVE_LISTS_FREE_ENTITIES,
    );
  }

  /**
   * Loads a `.psav` binary envelope into `'session'` or `'profile'` lifetime.
   * Supports forward/backward schema migration by matching resource, table, and field names:
   * - Newly added fields keep their schema defaults.
   * - Removed fields are skipped cleanly.
   * - Reordered fields match by name.
   *
   * Rows keep the entity they were saved with. An entity that only had rows of this lifetime when it was saved gets a
   * new id if its own now belongs to something else, such as an entity of the open scene. `entity` fields of the save
   * follow it.
   */
  loadLifetime(lifetime: 'session' | 'profile', bytes: Uint8Array): void {
    const heldBefore = new Map<string, ReadonlySet<EntityId>>();
    for (const res of this.resourcesByName.values()) {
      if (res.def.lifetime === lifetime && !res.def.isPrivate) {
        res.reset();
      }
    }
    for (const tbl of this.tablesByName.values()) {
      if (tbl.def.lifetime === lifetime && !tbl.def.isPrivate) {
        heldBefore.set(tbl.def.name, new Set(tbl.entities.subarray(0, tbl.count)));
        tbl.clear();
      }
    }
    this.deserializeFiltered(
      bytes,
      (lt, _sync, isPrivate) => lt === lifetime && !isPrivate,
      PSAV_MAGIC,
      STORE_SAVE_VERSION,
      false,
      heldBefore,
    );
  }

  // -------------------------------------------------------------------------
  // Multiplayer Replication Snapshot
  // -------------------------------------------------------------------------

  saveReplicatedSnapshot(): Uint8Array {
    return this.serializeFiltered(
      (_lt, sync, isPrivate) => sync === 'replicated' && !isPrivate,
      PSNP_MAGIC,
      STORE_SNAP_VERSION,
      true,
    );
  }

  applyReplicatedSnapshot(bytes: Uint8Array): void {
    for (const tbl of this.tablesByName.values()) {
      if (tbl.def.sync === 'replicated' && !tbl.def.isPrivate) {
        tbl.clear();
      }
    }
    this.deserializeFiltered(
      bytes,
      (_lt, sync, isPrivate) => sync === 'replicated' && !isPrivate,
      PSNP_MAGIC,
      STORE_SNAP_VERSION,
      true,
    );
  }

  // -------------------------------------------------------------------------
  // Sandbox Fork (for Novel scene replay / speculation)
  // -------------------------------------------------------------------------

  /**
   * Creates an isolated sandbox `WorldStore` copying `'session'` and `'scene'` state.
   * By default (`profileMode: 'readonly'`), `'profile'` schemas are shared read-only so
   * replay scenes can read unlocks/settings without corrupting the user's real profile.
   */
  fork(options?: ForkOptions): WorldStore {
    const profileMode = options?.profileMode ?? 'readonly';
    const forked = new WorldStore(
      { arena: { pageSize: this.sceneArena.pageSize, retainPages: this.sceneArena.retainPages } },
      profileMode === 'readonly' ? this : null,
    );
    forked.tick = this.tick;
    forked.nextEntityId = this.nextEntityId;
    for (const id of this.aliveEntities) {
      forked.aliveEntities.add(id);
    }

    for (const res of this.resourcesByName.values()) {
      if (res.def.lifetime === 'profile' && profileMode === 'readonly') {
        forked.resource(res.def);
        continue;
      }
      const target = forked.resource(res.def);
      target.set({ ...res.data });
      target.changedTick = res.changedTick;
    }

    for (const tbl of this.tablesByName.values()) {
      if (tbl.def.lifetime === 'profile' && profileMode === 'readonly') {
        forked.table(tbl.def);
        continue;
      }
      const target = forked.table(tbl.def);
      tbl._copyInto(target);
    }

    return forked;
  }

  // -------------------------------------------------------------------------
  // Internal filtered binary codec
  // -------------------------------------------------------------------------

  private computeFilterShapeHash(
    resources: readonly ResourceStorage<any>[],
    tables: readonly TableStorage<any>[],
    version: number,
  ): number {
    const parts: string[] = [];
    for (let i = 0; i < resources.length; i++) parts.push(resources[i]!.def.shape);
    for (let i = 0; i < tables.length; i++) parts.push(tables[i]!.def.shape);
    return computeShapeHash(parts.join(';'), version);
  }

  /** Tells whether `entity` has a row in a table that is not one of `tables`. */
  private hasRowOutside(entity: EntityId, tables: ReadonlySet<TableStorage<any>>): boolean {
    for (const tbl of this.tablesByName.values()) {
      if (!tables.has(tbl) && tbl.has(entity)) return true;
    }
    return false;
  }

  /** Lists, table by table, the entities whose rows are all in `tables`. */
  private writeFreeEntities(w: Writer, tables: readonly TableStorage<any>[]): void {
    const own = new Set(tables);
    w.u32(tables.length);
    for (const tbl of tables) {
      const free = [...tbl.entities.subarray(0, tbl.count)].filter((entity) => !this.hasRowOutside(entity, own));
      w.str(tbl.def.name);
      w.u32(free.length);
      for (const entity of free) w.i32(entity);
    }
  }

  /**
   * Reads what `writeFreeEntities` wrote, and gives a new id to each entity whose id is in use by something else.
   * An id is still the same entity when one of the tables it was saved in held it before the load.
   */
  private moveTakenEntities(
    r: Reader,
    tables: readonly TableStorage<any>[],
    heldBefore: ReadonlyMap<string, ReadonlySet<EntityId>>,
  ): Map<EntityId, EntityId> {
    const free = new Set<EntityId>();
    const same = new Set<EntityId>();
    const tableCount = r.u32();
    for (let i = 0; i < tableCount; i++) {
      const held = heldBefore.get(r.str());
      const count = r.u32();
      for (let k = 0; k < count; k++) {
        const entity = r.i32();
        free.add(entity);
        if (held?.has(entity)) same.add(entity);
      }
    }
    const own = new Set(tables);
    const moved = new Map<EntityId, EntityId>();
    for (const entity of free) {
      if (!same.has(entity) && this.hasRowOutside(entity, own)) moved.set(entity, this.spawn());
    }
    return moved;
  }

  private serializeFiltered(
    predicate: (lifetime: Lifetime, sync: SyncPolicy, isPrivate: boolean) => boolean,
    magic: number,
    version: number,
    strictShape: boolean,
    flags = 0,
  ): Uint8Array {
    const resources = Array.from(this.resourcesByName.values())
      .filter((r) => predicate(r.def.lifetime, r.def.sync, r.def.isPrivate))
      .sort((a, b) => a.def.name.localeCompare(b.def.name));
    const tables = Array.from(this.tablesByName.values())
      .filter((tb) => predicate(tb.def.lifetime, tb.def.sync, tb.def.isPrivate))
      .sort((a, b) => a.def.name.localeCompare(b.def.name));

    const w = new Writer(4096);
    w.u32(this.tick);
    w.u32(this.nextEntityId);
    if ((flags & SAVE_LISTS_FREE_ENTITIES) !== 0) this.writeFreeEntities(w, tables);

    w.u32(resources.length);
    for (let i = 0; i < resources.length; i++) {
      const res = resources[i]!;
      w.str(res.def.name);
      w.u32(res.def.fields.length);
      for (let fIdx = 0; fIdx < res.def.fields.length; fIdx++) {
        const f = res.def.fields[fIdx]!;
        w.str(f.name);
        w.u8(FIELD_KIND_TAG[f.spec.kind]);
        writeScalarValue(w, f.spec.kind, (res.data as Record<string, unknown>)[f.name]);
      }
    }

    w.u32(tables.length);
    for (let i = 0; i < tables.length; i++) {
      const tbl = tables[i]!;
      w.str(tbl.def.name);
      w.u32(tbl.count);
      for (let r = 0; r < tbl.count; r++) {
        w.i32(tbl.entities[r]!);
      }
      w.u32(tbl.def.fields.length);
      const cols = tbl.columns as Record<string, ColumnArray>;
      for (let fIdx = 0; fIdx < tbl.def.fields.length; fIdx++) {
        const f = tbl.def.fields[fIdx]!;
        w.str(f.name);
        w.u8(FIELD_KIND_TAG[f.spec.kind]);
        writeColumnData(w, f.spec.kind, cols[f.name]!, tbl.count);
      }
    }

    const shapeHash = strictShape
      ? this.computeFilterShapeHash(resources, tables, version)
      : computeShapeHash('periberri-named-store', version);

    return packEnvelope(version, shapeHash, w.viewBytes(), { magic, flags });
  }

  private deserializeFiltered(
    bytes: Uint8Array,
    predicate: (lifetime: Lifetime, sync: SyncPolicy, isPrivate: boolean) => boolean,
    magic: number,
    version: number,
    strictShape: boolean,
    heldBefore: ReadonlyMap<string, ReadonlySet<EntityId>> = new Map(),
  ): void {
    const matchingResources = Array.from(this.resourcesByName.values())
      .filter((r) => predicate(r.def.lifetime, r.def.sync, r.def.isPrivate))
      .sort((a, b) => a.def.name.localeCompare(b.def.name));
    const matchingTables = Array.from(this.tablesByName.values())
      .filter((tb) => predicate(tb.def.lifetime, tb.def.sync, tb.def.isPrivate))
      .sort((a, b) => a.def.name.localeCompare(b.def.name));

    const expectedShapeHash = strictShape
      ? this.computeFilterShapeHash(matchingResources, matchingTables, version)
      : undefined;

    const env = unpackEnvelope(bytes, {
      magic,
      version,
      shapeHash: expectedShapeHash,
    });

    const r = new Reader(env.payload);
    const savedTick = r.u32();
    const savedNextEntityId = r.u32();
    if (savedTick > this.tick) this.tick = savedTick;
    if (savedNextEntityId > this.nextEntityId) this.nextEntityId = savedNextEntityId;
    const moved =
      (env.flags & SAVE_LISTS_FREE_ENTITIES) !== 0
        ? this.moveTakenEntities(r, matchingTables, heldBefore)
        : new Map<EntityId, EntityId>();
    const currentId = (saved: EntityId): EntityId => moved.get(saved) ?? saved;

    const resourceCount = r.u32();
    for (let i = 0; i < resourceCount; i++) {
      const name = r.str();
      const fieldCount = r.u32();
      const target = this.resourcesByName.get(name);
      const canApply =
        target !== undefined && predicate(target.def.lifetime, target.def.sync, target.def.isPrivate);

      const fieldMap = new Map<string, FieldKind>();
      if (canApply) {
        for (let fi = 0; fi < target.def.fields.length; fi++) {
          const nf = target.def.fields[fi]!;
          fieldMap.set(nf.name, nf.spec.kind);
        }
      }

      for (let fi = 0; fi < fieldCount; fi++) {
        const fieldName = r.str();
        const tag = r.u8();
        const savedKind = TAG_TO_FIELD_KIND[tag];
        if (!savedKind) throw new Error(`Unknown field kind tag ${tag} in resource "${name}"`);
        const value = readScalarValue(r, savedKind);
        if (canApply) {
          const targetKind = fieldMap.get(fieldName);
          if (targetKind === savedKind) {
            (target.data as Record<string, unknown>)[fieldName] =
              savedKind === 'entity' ? currentId(value as EntityId) : value;
          }
        }
      }
      if (canApply) {
        target.markChanged();
      }
    }

    const tableCount = r.u32();
    for (let i = 0; i < tableCount; i++) {
      const name = r.str();
      const rowCount = r.u32();
      const entityIds = new Int32Array(rowCount);
      for (let row = 0; row < rowCount; row++) {
        entityIds[row] = currentId(r.i32());
      }
      const colCount = r.u32();

      const target = this.tablesByName.get(name);
      const canApply =
        target !== undefined && predicate(target.def.lifetime, target.def.sync, target.def.isPrivate);

      const colMap = new Map<string, FieldKind>();
      if (canApply) {
        target.clear();
        if (rowCount > 0) {
          target.reserve(rowCount);
          for (let row = 0; row < rowCount; row++) {
            const eid = entityIds[row]!;
            this.ensureEntity(eid);
            target.insert(eid);
          }
        }
        for (let fi = 0; fi < target.def.fields.length; fi++) {
          const nf = target.def.fields[fi]!;
          colMap.set(nf.name, nf.spec.kind);
        }
      }

      for (let ci = 0; ci < colCount; ci++) {
        const colName = r.str();
        const tag = r.u8();
        const savedKind = TAG_TO_FIELD_KIND[tag];
        if (!savedKind) throw new Error(`Unknown column kind tag ${tag} in table "${name}"`);

        if (canApply && colMap.get(colName) === savedKind) {
          const cols = target.columns as Record<string, ColumnArray>;
          const col = cols[colName]!;
          readColumnDataInto(r, savedKind, col, rowCount);
          if (savedKind === 'entity') {
            const ids = col as Int32Array;
            for (let row = 0; row < rowCount; row++) ids[row] = currentId(ids[row]!);
          }
        } else {
          skipColumnData(r, savedKind, rowCount);
        }
      }

      if (canApply) {
        target.markChanged();
      }
    }
  }
}
