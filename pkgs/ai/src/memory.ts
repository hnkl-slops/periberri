/**
 * Memory of an agent, in slots that differ in how long they last:
 * - `ttl<T>(seconds)` expires by the agent's clock.
 * - `perLife(init)` resets automatically on `notifyRespawn()`.
 * - `perMatch(init)` persists across respawns and resets on `resetMatch()`.
 * - `perSession(init)` persists across respawns and matches.
 *
 * Uses static `Object.defineProperty` accessors (zero `Proxy`, PerryTS-compatible).
 */

export type MemoryScope = 'perLife' | 'perMatch' | 'perSession';

const SLOT_BRAND = Symbol('periberri.ai.memorySlot');

export interface TtlSlotOptions<T> {
  readonly scope?: MemoryScope;
  readonly initial?: T;
}

export interface TtlSlotSpec<T = unknown> {
  readonly [SLOT_BRAND]: true;
  readonly kind: 'ttl';
  readonly ttlSeconds: number;
  readonly scope: MemoryScope;
  readonly initial?: T | (() => T);
}

export interface ScopedSlotSpec<T = unknown, Sc extends MemoryScope = MemoryScope> {
  readonly [SLOT_BRAND]: true;
  readonly kind: 'scoped';
  readonly scope: Sc;
  readonly initial: T | (() => T);
}

export type MemorySlotSpec<T = unknown> = TtlSlotSpec<T> | ScopedSlotSpec<T, MemoryScope>;

export type MemorySchemaEntry = MemorySlotSpec<any> | number | string | boolean | null | undefined;
export type MemorySchema = Record<string, MemorySchemaEntry>;

export type InferMemoryEntry<E> = E extends TtlSlotSpec<infer T>
  ? T | undefined
  : E extends ScopedSlotSpec<infer T, any>
    ? T
    : E;

export type InferMemory<S extends MemorySchema> = {
  -readonly [K in keyof S]: InferMemoryEntry<S[K]>;
};

export function isMemorySlotSpec(value: unknown): value is MemorySlotSpec {
  return typeof value === 'object' && value !== null && SLOT_BRAND in value;
}

/**
 * Declares an auto-expiring blackboard slot that becomes `undefined` once `seconds`
 * have elapsed since its last write.
 */
export function ttl<T>(seconds: number, options?: TtlSlotOptions<T>): TtlSlotSpec<T> {
  if (seconds < 0) {
    throw new Error(`ttl duration must be >= 0, got ${seconds}`);
  }
  return {
    [SLOT_BRAND]: true,
    kind: 'ttl',
    ttlSeconds: seconds,
    scope: options?.scope ?? 'perLife',
    initial: options?.initial,
  };
}

/**
 * Declares a memory slot that resets automatically when `notifyRespawn()` is called.
 */
export function perLife<T>(initial: T | (() => T)): ScopedSlotSpec<T, 'perLife'> {
  return {
    [SLOT_BRAND]: true,
    kind: 'scoped',
    scope: 'perLife',
    initial,
  };
}

/**
 * Declares a memory slot that persists across respawns (`notifyRespawn()`)
 * and resets only on `resetMatch()` / `resetAll()`.
 */
export function perMatch<T>(initial: T | (() => T)): ScopedSlotSpec<T, 'perMatch'> {
  return {
    [SLOT_BRAND]: true,
    kind: 'scoped',
    scope: 'perMatch',
    initial,
  };
}

/**
 * Declares a memory slot that persists across both respawns and matches,
 * resetting only on `resetAll()`.
 */
export function perSession<T>(initial: T | (() => T)): ScopedSlotSpec<T, 'perSession'> {
  return {
    [SLOT_BRAND]: true,
    kind: 'scoped',
    scope: 'perSession',
    initial,
  };
}

interface NormalizedSlot {
  readonly key: string;
  readonly kind: 'ttl' | 'scoped';
  readonly scope: MemoryScope;
  readonly ttlSeconds: number;
  readonly initial: unknown;
  readonly isFactory: boolean;
}

export interface MemoryDebugEntry {
  readonly scope: MemoryScope;
  readonly kind: 'ttl' | 'scoped';
  readonly value: unknown;
  readonly ttlRemaining?: number;
}

export interface Blackboard<S extends MemorySchema> {
  /** Direct typed property access to all memory slots (auto-checks TTL expiry on read). */
  readonly state: InferMemory<S>;
  /** Current agent clock in seconds. */
  clock(): number;
  /** Advances agent clock by `dt` seconds. Expired `ttl` slots become `undefined` automatically. */
  advance(dt: number): void;
  /** Sets agent clock directly. */
  setClock(seconds: number): void;
  /** Writes a `ttl` slot with a custom expiration duration override. */
  setWithTtl<K extends keyof S & string>(key: K, value: InferMemory<S>[K], seconds: number): void;
  /** Returns remaining lifetime in seconds for a `ttl` slot (`0` if expired or not a TTL slot). */
  remaining<K extends keyof S & string>(key: K): number;
  /** Resets all `perLife` slots while preserving `perMatch` and `perSession` slots. */
  notifyRespawn(): void;
  /** Resets all `perLife` and `perMatch` slots while preserving `perSession` slots. */
  resetMatch(): void;
  /** Resets every slot regardless of scope and resets clock to 0. */
  resetAll(): void;
  /** Returns a plain inspectable snapshot of all slots for debugging & Studio AI Inspector. */
  snapshot(): Record<string, MemoryDebugEntry>;
}

const TTL_EPSILON = 1e-9;

function evalInitial(slot: NormalizedSlot): unknown {
  if (slot.isFactory) {
    return (slot.initial as () => unknown)();
  }
  return slot.initial;
}

/**
 * Creates a scoped, auto-expiring blackboard instance from a `MemorySchema`.
 */
export function createBlackboard<S extends MemorySchema>(schema: S): Blackboard<S> {
  const keys = Object.keys(schema);
  const slots: NormalizedSlot[] = new Array(keys.length);
  const slotIndex = new Map<string, number>();

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const raw = schema[key];
    slotIndex.set(key, i);
    if (isMemorySlotSpec(raw)) {
      if (raw.kind === 'ttl') {
        slots[i] = {
          key,
          kind: 'ttl',
          scope: raw.scope,
          ttlSeconds: raw.ttlSeconds,
          initial: raw.initial,
          isFactory: typeof raw.initial === 'function',
        };
      } else {
        slots[i] = {
          key,
          kind: 'scoped',
          scope: raw.scope,
          ttlSeconds: 0,
          initial: raw.initial,
          isFactory: typeof raw.initial === 'function',
        };
      }
    } else {
      slots[i] = {
        key,
        kind: 'scoped',
        scope: 'perLife',
        ttlSeconds: 0,
        initial: raw,
        isFactory: false,
      };
    }
  }

  let now = 0;
  const values: unknown[] = new Array(slots.length);
  const expiresAt = new Float64Array(slots.length);

  const initSlot = (i: number): void => {
    const slot = slots[i]!;
    if (slot.kind === 'ttl') {
      const initVal = evalInitial(slot);
      values[i] = initVal;
      expiresAt[i] = initVal !== undefined ? now + slot.ttlSeconds : -Infinity;
    } else {
      values[i] = evalInitial(slot);
      expiresAt[i] = Infinity;
    }
  };

  for (let i = 0; i < slots.length; i++) {
    initSlot(i);
  }

  // Build fixed-shape state object with static Object.defineProperty accessors (no Proxy)
  const stateObj: Record<string, unknown> = {};
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    const idx = i;
    if (slot.kind === 'ttl') {
      Object.defineProperty(stateObj, slot.key, {
        enumerable: true,
        configurable: false,
        get(): unknown {
          if (now >= expiresAt[idx]! - TTL_EPSILON) {
            values[idx] = undefined;
            return undefined;
          }
          return values[idx];
        },
        set(val: unknown): void {
          values[idx] = val;
          expiresAt[idx] = val === undefined ? -Infinity : now + slot.ttlSeconds;
        },
      });
    } else {
      Object.defineProperty(stateObj, slot.key, {
        enumerable: true,
        configurable: false,
        get(): unknown {
          return values[idx];
        },
        set(val: unknown): void {
          values[idx] = val;
        },
      });
    }
  }

  const resetByScopes = (scopes: readonly MemoryScope[]): void => {
    for (let i = 0; i < slots.length; i++) {
      if (scopes.includes(slots[i]!.scope)) {
        initSlot(i);
      }
    }
  };

  return {
    state: stateObj as InferMemory<S>,

    clock(): number {
      return now;
    },

    advance(dt: number): void {
      if (dt > 0) now += dt;
    },

    setClock(seconds: number): void {
      now = seconds;
    },

    setWithTtl<K extends keyof S & string>(
      key: K,
      value: InferMemory<S>[K],
      seconds: number,
    ): void {
      const idx = slotIndex.get(key);
      if (idx === undefined) {
        throw new Error(`Unknown blackboard slot "${key}"`);
      }
      values[idx] = value;
      expiresAt[idx] = value === undefined ? -Infinity : now + Math.max(0, seconds);
    },

    remaining<K extends keyof S & string>(key: K): number {
      const idx = slotIndex.get(key);
      if (idx === undefined) return 0;
      const slot = slots[idx]!;
      if (slot.kind !== 'ttl') return Infinity;
      const rem = expiresAt[idx]! - now;
      return rem > TTL_EPSILON ? rem : 0;
    },

    notifyRespawn(): void {
      resetByScopes(['perLife']);
    },

    resetMatch(): void {
      resetByScopes(['perLife', 'perMatch']);
    },

    resetAll(): void {
      now = 0;
      resetByScopes(['perLife', 'perMatch', 'perSession']);
    },

    snapshot(): Record<string, MemoryDebugEntry> {
      const out: Record<string, MemoryDebugEntry> = {};
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!;
        if (slot.kind === 'ttl') {
          const rem = expiresAt[i]! - now;
          const alive = rem > TTL_EPSILON;
          out[slot.key] = {
            scope: slot.scope,
            kind: 'ttl',
            value: alive ? values[i] : undefined,
            ttlRemaining: alive ? rem : 0,
          };
        } else {
          out[slot.key] = {
            scope: slot.scope,
            kind: 'scoped',
            value: values[i],
          };
        }
      }
      return out;
    },
  };
}
