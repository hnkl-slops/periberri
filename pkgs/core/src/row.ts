/** Objects that stand for one row of a table: reading a field reads its column, and assigning one writes it. */

import {
  writeColumnValue,
  type ColumnArray,
  type EntityId,
  type InferRow,
  type ResourceDef,
  type SchemaInput,
  type TableDef,
  type TableStorage,
  type WorldStore,
} from './store.ts';

/** The row that accessors made by `defineRowAccessors` read and write. */
export interface RowPointer {
  _table: TableStorage<any> | null;
  _row: number;
}

/** Gives `target` a property for every field of `def`, on the row that `locate` finds for the object it is read from. */
export function defineRowAccessors<T extends object>(target: T, def: TableDef<any>, locate: (self: T) => RowPointer): void {
  for (const { name, spec } of def.fields) {
    const columnAt = (pointer: RowPointer): ColumnArray => (pointer._table!.columns as Record<string, ColumnArray>)[name]!;
    const isBool = spec.kind === 'bool';
    Object.defineProperty(target, name, {
      enumerable: true,
      configurable: false,
      get(this: T): unknown {
        const pointer = locate(this);
        const value = columnAt(pointer)[pointer._row]!;
        return isBool ? value !== 0 : value;
      },
      set(this: T, value: unknown): void {
        const pointer = locate(this);
        writeColumnValue(columnAt(pointer), spec.kind, pointer._row, value);
        pointer._table!.markChanged();
      },
    });
  }
}

/** A row held on to by `bindRow`. */
export type BoundRow<S extends SchemaInput> = InferRow<S> & { readonly entity: EntityId };

/** Makes an object for the row of `entity`. */
export type RowClass<S extends SchemaInput> = new (
  store: WorldStore,
  entity: EntityId,
) => BoundRow<S> & { readonly _table: TableStorage<S> };

const rowClasses = new WeakMap<TableDef<any>, RowClass<any>>();

/**
 * The class of the objects `bindRow` makes for `def`, for a game to extend with properties put together from the columns,
 * such as a point from its three coordinates.
 */
export function rowClass<S extends SchemaInput>(def: TableDef<S>): RowClass<S> {
  const known = rowClasses.get(def);
  if (known) return known;
  interface Row {
    _table: TableStorage<any>;
    entity: EntityId;
  }
  // A function, because of Perry 0.5.1665. When one `class` is evaluated more than once, as it would be here for each
  // table, assigning to an object of a subclass goes past the setters of every class but the first, without an error.
  const Row = function (this: Row, store: WorldStore, entity: EntityId): void {
    this._table = store.table(def);
    this.entity = entity;
  };
  const findRow = (table: TableStorage<any>, entity: EntityId): number => {
    const row = table.rowOf(entity);
    if (row === -1) throw new Error(`Entity ${entity} has no row in "${def.name}"`);
    return row;
  };
  // Not made by `defineRowAccessors`, whose `locate` costs a native build half as much again on every read.
  for (const { name, spec } of def.fields) {
    const isBool = spec.kind === 'bool';
    Object.defineProperty(Row.prototype, name, {
      enumerable: true,
      configurable: false,
      get(this: Row): unknown {
        const row = findRow(this._table, this.entity);
        const value = (this._table.columns as Record<string, ColumnArray>)[name]![row]!;
        return isBool ? value !== 0 : value;
      },
      set(this: Row, value: unknown): void {
        const row = findRow(this._table, this.entity);
        writeColumnValue((this._table.columns as Record<string, ColumnArray>)[name]!, spec.kind, row, value);
        this._table.markChanged();
      },
    });
  }
  const made = Row as unknown as RowClass<S>;
  rowClasses.set(def, made);
  return made;
}

/**
 * The row of `entity` in `def` as an object to keep, which follows the row as the table moves it about.
 * Using a field throws once the row is gone. Unlike the `self` of a behavior, every call makes an object of its own.
 */
export function bindRow<S extends SchemaInput>(store: WorldStore, def: TableDef<S>, entity: EntityId): BoundRow<S> {
  return new (rowClass(def))(store, entity);
}

/** The values of a resource as an object to keep: assigning a field writes it and marks the resource changed. */
export function bindResource<S extends SchemaInput>(store: WorldStore, def: ResourceDef<S>): InferRow<S> {
  const storage = store.resource(def);
  const bound = {};
  for (const { name } of def.fields) {
    Object.defineProperty(bound, name, {
      enumerable: true,
      get: () => storage.get()[name],
      set: (value) => storage.set({ [name]: value } as Partial<InferRow<S>>),
    });
  }
  return bound as InferRow<S>;
}
