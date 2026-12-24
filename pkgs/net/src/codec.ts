/**
 * Bidirectional schema-driven binary codec for snapshots, saves (.psav),
 * worker IPC, and network packets.
 *
 * Uses little-endian encoding throughout for consistent cross-platform ABI.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Codec wire format version. Bump when primitive wire encodings change. */
export const CODEC_FORMAT_VERSION = 1;

export type Vec2Tuple = readonly [number, number];
export type Vec3Tuple = readonly [number, number, number];

/**
 * Growable binary writer backed by a reusable `Uint8Array` + `DataView`.
 * Reuse a single `Writer` across frames to avoid per-frame allocations.
 */
export class Writer {
  private buf: Uint8Array;
  private view: DataView;
  at = 0;

  constructor(initialCapacity = 4096) {
    const cap = Math.max(64, initialCapacity);
    this.buf = new Uint8Array(cap);
    this.view = new DataView(this.buf.buffer);
  }

  /** Ensures at least `size` additional bytes fit from `this.at`. */
  room(size: number): DataView {
    const needed = this.at + size;
    if (needed > this.buf.length) {
      let nextCap = this.buf.length;
      while (nextCap < needed) {
        nextCap *= 2;
      }
      const grown = new Uint8Array(nextCap);
      grown.set(this.buf.subarray(0, this.at));
      this.buf = grown;
      this.view = new DataView(grown.buffer);
    }
    return this.view;
  }

  reset(): void {
    this.at = 0;
  }

  u8(value: number): void {
    const v = this.room(1);
    v.setUint8(this.at, value);
    this.at += 1;
  }

  u16(value: number): void {
    const v = this.room(2);
    v.setUint16(this.at, value, true);
    this.at += 2;
  }

  u32(value: number): void {
    const v = this.room(4);
    v.setUint32(this.at, value, true);
    this.at += 4;
  }

  i32(value: number): void {
    const v = this.room(4);
    v.setInt32(this.at, value, true);
    this.at += 4;
  }

  f32(value: number): void {
    const v = this.room(4);
    v.setFloat32(this.at, value, true);
    this.at += 4;
  }

  f64(value: number): void {
    const v = this.room(8);
    v.setFloat64(this.at, value, true);
    this.at += 8;
  }

  bool(value: boolean): void {
    this.u8(value ? 1 : 0);
  }

  /** Writes a UTF-8 string prefixed by its u32 byte length. */
  str(value: string): void {
    const maxBytes = value.length * 3;
    this.room(4 + maxBytes);
    const { written } = textEncoder.encodeInto(value, this.buf.subarray(this.at + 4));
    this.view.setUint32(this.at, written, true);
    this.at += 4 + written;
  }

  /** Writes raw bytes prefixed by their u32 byte length. */
  bytes(data: Uint8Array): void {
    const len = data.byteLength;
    this.room(4 + len);
    this.view.setUint32(this.at, len, true);
    this.buf.set(data, this.at + 4);
    this.at += 4 + len;
  }

  /** Writes raw bytes directly without a length prefix. */
  rawBytes(data: Uint8Array): void {
    const len = data.byteLength;
    this.room(len);
    this.buf.set(data, this.at);
    this.at += len;
  }

  /** Zero-copy view of currently written bytes `[0, at)`. Valid until next write/reset. */
  viewBytes(): Uint8Array {
    return this.buf.subarray(0, this.at);
  }

  /** Returns an independent `Uint8Array` copy of `[0, at)` without resetting `at`. */
  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.at);
  }

  /** Returns an independent `Uint8Array` copy of `[0, at)` and resets `at = 0`. */
  takeUint8Array(): Uint8Array {
    const out = this.buf.slice(0, this.at);
    this.at = 0;
    return out;
  }

  /** Returns an independent `ArrayBuffer` copy (transferable) and resets `at = 0`. */
  take(): ArrayBuffer {
    const out = this.buf.slice(0, this.at).buffer;
    this.at = 0;
    return out;
  }
}

/**
 * Bounds-checked binary reader over a `Uint8Array`, `ArrayBuffer`, or `DataView`.
 */
export class Reader {
  readonly view: DataView;
  readonly buf: Uint8Array;
  at = 0;

  constructor(source: Uint8Array | ArrayBuffer | DataView) {
    if (source instanceof Uint8Array) {
      this.buf = source;
      this.view = new DataView(source.buffer, source.byteOffset, source.byteLength);
    } else if (source instanceof DataView) {
      this.view = source;
      this.buf = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    } else {
      this.buf = new Uint8Array(source);
      this.view = new DataView(source);
    }
  }

  get byteLength(): number {
    return this.view.byteLength;
  }

  get remaining(): number {
    return this.view.byteLength - this.at;
  }

  private ensure(size: number): void {
    if (size < 0 || this.at + size > this.view.byteLength) {
      throw new RangeError(
        `Unexpected end of binary stream: need ${size} bytes at offset ${this.at}, length ${this.view.byteLength}`,
      );
    }
  }

  u8(): number {
    this.ensure(1);
    const val = this.view.getUint8(this.at);
    this.at += 1;
    return val;
  }

  u16(): number {
    this.ensure(2);
    const val = this.view.getUint16(this.at, true);
    this.at += 2;
    return val;
  }

  u32(): number {
    this.ensure(4);
    const val = this.view.getUint32(this.at, true);
    this.at += 4;
    return val;
  }

  i32(): number {
    this.ensure(4);
    const val = this.view.getInt32(this.at, true);
    this.at += 4;
    return val;
  }

  f32(): number {
    this.ensure(4);
    const val = this.view.getFloat32(this.at, true);
    this.at += 4;
    return val;
  }

  f64(): number {
    this.ensure(8);
    const val = this.view.getFloat64(this.at, true);
    this.at += 8;
    return val;
  }

  bool(): boolean {
    const v = this.u8();
    if (v !== 0 && v !== 1) {
      throw new Error(`Invalid boolean byte ${v} at offset ${this.at - 1}`);
    }
    return v === 1;
  }

  str(): string {
    const len = this.u32();
    this.ensure(len);
    const slice = this.buf.subarray(this.at, this.at + len);
    this.at += len;
    return textDecoder.decode(slice);
  }

  /** Reads a u32-length-prefixed byte array as an independent copy. */
  bytes(): Uint8Array {
    const len = this.u32();
    this.ensure(len);
    const out = this.buf.slice(this.at, this.at + len);
    this.at += len;
    return out;
  }

  /** Reads `len` raw bytes as an independent copy. */
  rawBytes(len: number): Uint8Array {
    this.ensure(len);
    const out = this.buf.slice(this.at, this.at + len);
    this.at += len;
    return out;
  }

  /** Advances read cursor by `len` bytes without allocating. */
  skip(len: number): void {
    this.ensure(len);
    this.at += len;
  }
}

/**
 * Bidirectional serializer/deserializer for a single type `T`, carrying a deterministic
 * `shape` signature so peers and saves can verify layout agreement.
 */
export interface Field<T> {
  readonly shape: string;
  write(w: Writer, value: T): void;
  read(r: Reader): T;
}

/** Maps every property of `T` to its corresponding `Field`. */
export type Fields<T> = { [K in keyof T]-?: Field<T[K]> };

// ---------------------------------------------------------------------------
// Primitive fields
// ---------------------------------------------------------------------------

export const u8: Field<number> = {
  shape: 'u8',
  write: (w, value) => w.u8(value),
  read: (r) => r.u8(),
};

export const u16: Field<number> = {
  shape: 'u16',
  write: (w, value) => w.u16(value),
  read: (r) => r.u16(),
};

export const u32: Field<number> = {
  shape: 'u32',
  write: (w, value) => w.u32(value),
  read: (r) => r.u32(),
};

export const i32: Field<number> = {
  shape: 'i32',
  write: (w, value) => w.i32(value),
  read: (r) => r.i32(),
};

export const f32: Field<number> = {
  shape: 'f32',
  write: (w, value) => w.f32(value),
  read: (r) => r.f32(),
};

export const f64: Field<number> = {
  shape: 'f64',
  write: (w, value) => w.f64(value),
  read: (r) => r.f64(),
};

export const bool: Field<boolean> = {
  shape: 'bool',
  write: (w, value) => w.bool(value),
  read: (r) => r.bool(),
};

export const str: Field<string> = {
  shape: 'str',
  write: (w, value) => w.str(value),
  read: (r) => r.str(),
};

export const bytes: Field<Uint8Array> = {
  shape: 'bytes',
  write: (w, value) => w.bytes(value),
  read: (r) => r.bytes(),
};

export const vec2: Field<[number, number]> = {
  shape: 'vec2',
  write: (w, value) => {
    w.f32(value[0]);
    w.f32(value[1]);
  },
  read: (r) => [r.f32(), r.f32()],
};

export const vec3: Field<[number, number, number]> = {
  shape: 'vec3',
  write: (w, value) => {
    w.f32(value[0]);
    w.f32(value[1]);
    w.f32(value[2]);
  },
  read: (r) => [r.f32(), r.f32(), r.f32()],
};

// ---------------------------------------------------------------------------
// Combinators
// ---------------------------------------------------------------------------

/** Constant zero-byte field fixed by the schema. */
export function constantOf<T>(value: T): Field<T> {
  return {
    shape: `=${String(value)}`,
    write: () => {},
    read: () => value,
  };
}

/** Length-prefixed array combinator. */
export function arrayOf<T>(item: Field<T>, countField: Field<number> = u32): Field<T[]> {
  const shape = countField === u32 ? `${item.shape}[]` : `${item.shape}[${countField.shape}]`;
  return {
    shape,
    write: (w, values) => {
      countField.write(w, values.length);
      for (let i = 0; i < values.length; i++) {
        item.write(w, values[i] as T);
      }
    },
    read: (r) => {
      const len = countField.read(r);
      const out = new Array<T>(len);
      for (let i = 0; i < len; i++) {
        out[i] = item.read(r);
      }
      return out;
    },
  };
}

/** Optional (`T | undefined`) combinator. */
export function optionalOf<T>(inner: Field<T>): Field<T | undefined> {
  return {
    shape: `${inner.shape}?`,
    write: (w, value) => {
      const present = value !== undefined;
      w.bool(present);
      if (present) inner.write(w, value);
    },
    read: (r) => (r.bool() ? inner.read(r) : undefined),
  };
}

/** Nullable (`T | null`) combinator. */
export function nullableOf<T>(inner: Field<T>): Field<T | null> {
  return {
    shape: `${inner.shape}|null`,
    write: (w, value) => {
      const present = value !== null;
      w.bool(present);
      if (present) inner.write(w, value);
    },
    read: (r) => (r.bool() ? inner.read(r) : null),
  };
}

/**
 * Closed string enum encoded as a compact integer index (`u8` for <= 255 variants, `u16` otherwise).
 * Accepts either a readonly array of literals (`['idle', 'run'] as const`) or a key record (`{ idle: true, run: true }`).
 */
export function enumOf<K extends string>(variants: readonly K[] | Record<K, true>): Field<K> {
  const list: readonly K[] = Array.isArray(variants)
    ? (variants as readonly K[])
    : (Object.keys(variants) as K[]);

  const indexMap = new Map<K, number>();
  for (let i = 0; i < list.length; i++) {
    const key = list[i];
    if (key !== undefined) indexMap.set(key, i);
  }
  const useU16 = list.length > 255;

  return {
    shape: `enum(${list.join('|')})`,
    write: (w, value) => {
      const idx = indexMap.get(value);
      if (idx === undefined) {
        throw new Error(`Invalid enum variant "${String(value)}" for enum(${list.join('|')})`);
      }
      if (useU16) w.u16(idx);
      else w.u8(idx);
    },
    read: (r) => {
      const idx = useU16 ? r.u16() : r.u8();
      const variant = list[idx];
      if (variant === undefined) {
        throw new Error(`Enum index ${idx} out of range (0..${list.length - 1})`);
      }
      return variant;
    },
  };
}

/**
 * String-keyed dictionary combinator. Keys are sorted lexicographically during write
 * so serialization is byte-for-byte deterministic regardless of insertion order.
 */
export function recordOf<V>(valueField: Field<V>): Field<Record<string, V>> {
  return {
    shape: `record<${valueField.shape}>`,
    write: (w, record) => {
      const keys = Object.keys(record).sort();
      w.u32(keys.length);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        w.str(key);
        valueField.write(w, record[key] as V);
      }
    },
    read: (r) => {
      const count = r.u32();
      const out: Record<string, V> = {};
      for (let i = 0; i < count; i++) {
        const key = r.str();
        out[key] = valueField.read(r);
      }
      return out;
    },
  };
}

/**
 * Struct combinator encoding fields in exact declaration order.
 * Properties that decode as `undefined` (from `optionalOf`) are omitted from the resulting object.
 */
export function structOf<T extends object>(fields: Fields<T>): Field<T> {
  const entries = Object.entries(fields) as [keyof T & string, Field<unknown>][];
  const shapeParts: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    shapeParts.push(`${entry[0]}:${entry[1].shape}`);
  }
  return {
    shape: `{${shapeParts.join(',')}}`,
    write: (w, value) => {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        entry[1].write(w, value[entry[0]]);
      }
    },
    read: (r) => {
      const out: Partial<Record<keyof T, unknown>> = {};
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        const decoded = entry[1].read(r);
        if (decoded !== undefined) {
          out[entry[0]] = decoded;
        }
      }
      return out as T;
    },
  };
}

const sharedWriter = new Writer(8192);

/** Encodes `value` using `field` into a fresh `Uint8Array`. */
export function encodeField<T>(field: Field<T>, value: T, writer: Writer = sharedWriter): Uint8Array {
  writer.reset();
  field.write(writer, value);
  return writer.takeUint8Array();
}

/** Decodes `value` using `field` from `data`, throwing if unread trailing bytes remain. */
export function decodeField<T>(field: Field<T>, data: Uint8Array | ArrayBuffer, allowTrailing = false): T {
  const reader = new Reader(data);
  const value = field.read(reader);
  if (!allowTrailing && reader.remaining !== 0) {
    throw new Error(`Trailing ${reader.remaining} unread byte(s) after decoding ${field.shape}`);
  }
  return value;
}
