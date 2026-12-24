import { describe, expect, it } from 'vitest';
import {
  EnvelopeError,
  PSAV_MAGIC,
  Reader,
  Writer,
  arrayOf,
  bool,
  bytes,
  computeShapeHash,
  crc32,
  decodeField,
  encodeField,
  enumOf,
  f32,
  f64,
  i32,
  nullableOf,
  optionalOf,
  packEnvelope,
  packFieldEnvelope,
  recordOf,
  str,
  structOf,
  u16,
  u32,
  u8,
  unpackEnvelope,
  unpackFieldEnvelope,
  vec2,
  vec3,
} from './index.ts';

describe('@periberri/net codec & envelope', () => {
  it('computes standard IEEE 802.3 CRC32 vector', () => {
    const input = new TextEncoder().encode('123456789');
    expect(crc32(input)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
  });

  it('round-trips all primitives via Writer/Reader and Field<T>', () => {
    const schema = structOf({
      a: u8,
      b: u16,
      c: u32,
      d: i32,
      e: f32,
      f: f64,
      g: bool,
      h: str,
      v2: vec2,
      v3: vec3,
      raw: bytes,
    });

    const input = {
      a: 255,
      b: 65535,
      c: 0xdeadbeef,
      d: -123456789,
      e: 3.5,
      f: Math.PI,
      g: true,
      h: 'ペリカン Pelican 🦢',
      v2: [1.25, -2.5] as [number, number],
      v3: [10, 20.5, -30.25] as [number, number, number],
      raw: new Uint8Array([1, 2, 3, 250, 251]),
    };

    const encoded = encodeField(schema, input);
    const decoded = decodeField(schema, encoded);

    expect(decoded).toEqual(input);
  });

  it('round-trips combinators (arrayOf, optionalOf, nullableOf, enumOf, recordOf, nested structOf)', () => {
    const mode = enumOf(['idle', 'move', 'attack'] as const);
    const role = enumOf({ player: true, bot: true, npc: true });

    interface ActorSnap {
      id: number;
      mode: 'idle' | 'move' | 'attack';
      role: 'player' | 'bot' | 'npc';
      nickname?: string;
      target: number | null;
      scores: number[];
      flags: Record<string, boolean>;
    }

    const actorField = structOf<ActorSnap>({
      id: i32,
      mode,
      role,
      nickname: optionalOf(str),
      target: nullableOf(i32),
      scores: arrayOf(u16),
      flags: recordOf(bool),
    });

    const a1: ActorSnap = {
      id: 7,
      mode: 'attack',
      role: 'player',
      nickname: 'Alice',
      target: 42,
      scores: [100, 200, 300],
      flags: { z: true, a: false, m: true },
    };
    const a2: ActorSnap = {
      id: 8,
      mode: 'idle',
      role: 'bot',
      target: null,
      scores: [],
      flags: {},
    };

    const listField = arrayOf(actorField);
    const enc = encodeField(listField, [a1, a2]);
    const dec = decodeField(listField, enc);

    expect(dec).toEqual([a1, a2]);
    expect('nickname' in dec[1]!).toBe(false);

    // Deterministic record serialization regardless of property insertion order
    const recField = recordOf(i32);
    const enc1 = encodeField(recField, { b: 2, a: 1, c: 3 });
    const enc2 = encodeField(recField, { c: 3, a: 1, b: 2 });
    expect(enc1).toEqual(enc2);
  });

  it('produces deterministic shape signatures and distinct hashes on layout changes', () => {
    const s1 = structOf({ x: f32, y: f32 });
    const s2 = structOf({ x: f32, y: f32 });
    const s3 = structOf({ y: f32, x: f32 });
    const s4 = structOf({ x: f32, y: f64 });

    expect(s1.shape).toBe(s2.shape);
    expect(computeShapeHash(s1.shape)).toBe(computeShapeHash(s2.shape));
    expect(computeShapeHash(s1.shape)).not.toBe(computeShapeHash(s3.shape));
    expect(computeShapeHash(s1.shape)).not.toBe(computeShapeHash(s4.shape));
    expect(computeShapeHash(s1.shape, 1)).not.toBe(computeShapeHash(s1.shape, 2));
  });

  it('grows Writer buffer cleanly beyond initial capacity', () => {
    const w = new Writer(64);
    const payload = new Uint8Array(1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    w.bytes(payload);
    const buf = w.take();
    const r = new Reader(buf);
    expect(r.bytes()).toEqual(payload);
    expect(r.remaining).toBe(0);
  });

  it('packs/unpacks versioned envelopes and detects corruption & mismatches', () => {
    const payload = new Uint8Array([10, 20, 30, 40, 50]);
    const hash = computeShapeHash('{hp:f32}');
    const packed = packEnvelope(2, hash, payload, { magic: PSAV_MAGIC, flags: 3 });

    const unpacked = unpackEnvelope(packed, { magic: PSAV_MAGIC, version: 2, shapeHash: hash });
    expect(unpacked.version).toBe(2);
    expect(unpacked.flags).toBe(3);
    expect(unpacked.shapeHash).toBe(hash);
    expect(unpacked.payload).toEqual(payload);

    // Flip a bit in payload -> BAD_CHECKSUM
    const corruptedPayload = packed.slice();
    corruptedPayload[corruptedPayload.length - 1] = (corruptedPayload[corruptedPayload.length - 1]! ^ 0x01) & 0xff;
    expect(() => unpackEnvelope(corruptedPayload, { magic: PSAV_MAGIC })).toThrow(EnvelopeError);
    try {
      unpackEnvelope(corruptedPayload, { magic: PSAV_MAGIC });
    } catch (err) {
      expect((err as EnvelopeError).code).toBe('BAD_CHECKSUM');
    }

    // Flip a bit in header version -> BAD_CHECKSUM
    const corruptedHeader = packed.slice();
    corruptedHeader[4] = (corruptedHeader[4]! ^ 0x01) & 0xff;
    try {
      unpackEnvelope(corruptedHeader, { magic: PSAV_MAGIC });
      expect.unreachable('should throw BAD_CHECKSUM');
    } catch (err) {
      expect((err as EnvelopeError).code).toBe('BAD_CHECKSUM');
    }

    // Wrong magic -> BAD_MAGIC
    try {
      unpackEnvelope(packed);
      expect.unreachable('should throw BAD_MAGIC');
    } catch (err) {
      expect((err as EnvelopeError).code).toBe('BAD_MAGIC');
    }

    // Wrong version -> VERSION_MISMATCH
    try {
      unpackEnvelope(packed, { magic: PSAV_MAGIC, version: 3 });
      expect.unreachable('should throw VERSION_MISMATCH');
    } catch (err) {
      expect((err as EnvelopeError).code).toBe('VERSION_MISMATCH');
    }

    // Wrong shapeHash -> SHAPE_MISMATCH
    try {
      unpackEnvelope(packed, { magic: PSAV_MAGIC, shapeHash: hash + 1 });
      expect.unreachable('should throw SHAPE_MISMATCH');
    } catch (err) {
      expect((err as EnvelopeError).code).toBe('SHAPE_MISMATCH');
    }
  });

  it('round-trips packFieldEnvelope / unpackFieldEnvelope', () => {
    const f = structOf({ tick: u32, pos: vec3 });
    const bytesOut = packFieldEnvelope(f, { tick: 99, pos: [1, 2, 3] }, 1);
    const decoded = unpackFieldEnvelope(f, bytesOut, 1);
    expect(decoded).toEqual({ tick: 99, pos: [1, 2, 3] });

    const otherField = structOf({ tick: u32, pos: vec2 });
    try {
      unpackFieldEnvelope(otherField, bytesOut, 1);
      expect.unreachable('should throw SHAPE_MISMATCH');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvelopeError);
      expect((err as EnvelopeError).code).toBe('SHAPE_MISMATCH');
    }
  });
});
