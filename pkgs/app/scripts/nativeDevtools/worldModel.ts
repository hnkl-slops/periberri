import type { WorldStore } from '@periberri/core';
import { formatValue } from './formatValue.ts';

/** A resource, or a table with how many rows it has. */
export interface WorldPart {
  readonly name: string;
  readonly rowCount: number | null;
}

/** A field of a resource, or of the row of `entity` in a table. */
export interface FieldPath {
  readonly part: string;
  readonly entity: number | null;
  readonly field: string;
}

export function listWorldParts(store: WorldStore): WorldPart[] {
  return [
    ...store.listResources().map(({ def }) => ({ name: def.name, rowCount: null })),
    ...store.listTables().map(({ def, count }) => ({ name: def.name, rowCount: count })),
  ];
}

export const findTable = (store: WorldStore, name: string) => store.listTables().find(({ def }) => def.name === name);

/** The values of a resource, or of a row of a table. Null when the game has it no longer. */
export function readValues(store: WorldStore, part: string, entity: number | null): Readonly<Record<string, unknown>> | null {
  if (entity !== null) return findTable(store, part)?.get(entity) ?? null;
  return store.listResources().find(({ def }) => def.name === part)?.get() ?? null;
}

export function readField(store: WorldStore, { part, entity, field }: FieldPath): string | null {
  const values = readValues(store, part, entity);
  return values && field in values ? formatValue(values[field]) : null;
}

export const isSameField = (a: FieldPath, b: FieldPath): boolean =>
  a.part === b.part && a.entity === b.entity && a.field === b.field;

const RECENT_MS = 500;
const MAX_WATCHED = 2000;

/** Tells which values have changed a moment ago, from what they were each time they were shown. */
export class ChangeWatch {
  private readonly shown = new Map<string, { text: string; changedAt: number }>();

  isRecent({ part, entity, field }: FieldPath, text: string, now: number): boolean {
    const key = `${part}\0${entity}\0${field}`;
    const last = this.shown.get(key);
    if (!last) {
      if (this.shown.size >= MAX_WATCHED) this.shown.clear();
      this.shown.set(key, { text, changedAt: Number.NEGATIVE_INFINITY });
      return false;
    }
    if (last.text !== text) {
      last.text = text;
      last.changedAt = now;
    }
    return now - last.changedAt < RECENT_MS;
  }
}
