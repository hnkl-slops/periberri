/**
 * Versioned binary envelope with magic header, shape hash, payload length,
 * and CRC32 integrity verification for .psav saves and multiplayer snapshots.
 *
 * Binary layout (20-byte header + payload, little-endian):
 *   [0..4)   u32  magic         (default "PELE" = 0x454c4550 LE)
 *   [4..6)   u16  version       (format / schema version)
 *   [6..8)   u16  flags         (reserved flags)
 *   [8..12)  u32  shapeHash     (FNV-1a of schema shape)
 *   [12..16) u32  payloadLength (payload byte length)
 *   [16..20) u32  checksum      (CRC32 over header[0..16) + payload)
 *   [20..)   u8[] payload
 */

import { CODEC_FORMAT_VERSION, decodeField, encodeField, type Field } from './codec.ts';
import { computeShapeHash, crc32Update } from './crc32.ts';

export const ENVELOPE_HEADER_BYTES = 20;

/** Converts a 4-char ASCII tag (e.g. `"PSAV"`) to a u32 magic constant. */
export function makeMagic(tag: string): number {
  if (tag.length !== 4) {
    throw new Error(`Envelope magic tag must be exactly 4 ASCII characters, got "${tag}"`);
  }
  return (
    (tag.charCodeAt(0) & 0xff) |
    ((tag.charCodeAt(1) & 0xff) << 8) |
    ((tag.charCodeAt(2) & 0xff) << 16) |
    ((tag.charCodeAt(3) & 0xff) << 24)
  ) >>> 0;
}

export const ENVELOPE_MAGIC = makeMagic('PELE');
export const PSAV_MAGIC = makeMagic('PSAV');
export const PSNP_MAGIC = makeMagic('PSNP');

export type EnvelopeErrorCode =
  | 'TRUNCATED'
  | 'BAD_MAGIC'
  | 'BAD_LENGTH'
  | 'BAD_CHECKSUM'
  | 'VERSION_MISMATCH'
  | 'SHAPE_MISMATCH';

export class EnvelopeError extends Error {
  readonly code: EnvelopeErrorCode;

  constructor(code: EnvelopeErrorCode, message: string) {
    super(message);
    this.name = 'EnvelopeError';
    this.code = code;
  }
}

export interface PackEnvelopeOptions {
  magic?: number;
  flags?: number;
}

export interface UnpackEnvelopeExpectations {
  magic?: number;
  version?: number;
  minVersion?: number;
  maxVersion?: number;
  shapeHash?: number;
}

export interface UnpackedEnvelope {
  readonly magic: number;
  readonly version: number;
  readonly flags: number;
  readonly shapeHash: number;
  readonly checksum: number;
  readonly payload: Uint8Array;
}

/**
 * Wraps `payload` in a versioned, checksummed binary envelope.
 */
export function packEnvelope(
  version: number,
  shapeHash: number,
  payload: Uint8Array,
  options?: PackEnvelopeOptions,
): Uint8Array {
  const magic = (options?.magic ?? ENVELOPE_MAGIC) >>> 0;
  const flags = (options?.flags ?? 0) & 0xffff;
  const out = new Uint8Array(ENVELOPE_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(0, magic, true);
  view.setUint16(4, version & 0xffff, true);
  view.setUint16(6, flags, true);
  view.setUint32(8, shapeHash >>> 0, true);
  view.setUint32(12, payload.byteLength >>> 0, true);
  out.set(payload, ENVELOPE_HEADER_BYTES);

  let crc = 0xffffffff;
  crc = crc32Update(crc, out, 0, 16);
  crc = crc32Update(crc, out, ENVELOPE_HEADER_BYTES, payload.byteLength);
  const checksum = (crc ^ 0xffffffff) >>> 0;
  view.setUint32(16, checksum, true);

  return out;
}

/**
 * Validates and unpacks a binary envelope produced by `packEnvelope`.
 */
export function unpackEnvelope(
  bytes: Uint8Array | ArrayBuffer,
  expected?: UnpackEnvelopeExpectations,
): UnpackedEnvelope {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (raw.byteLength < ENVELOPE_HEADER_BYTES) {
    throw new EnvelopeError(
      'TRUNCATED',
      `Envelope truncated: expected at least ${ENVELOPE_HEADER_BYTES} bytes, got ${raw.byteLength}`,
    );
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = view.getUint32(0, true);
  const expectedMagic = (expected?.magic ?? ENVELOPE_MAGIC) >>> 0;
  if (magic !== expectedMagic) {
    throw new EnvelopeError(
      'BAD_MAGIC',
      `Envelope magic mismatch: got 0x${magic.toString(16)}, expected 0x${expectedMagic.toString(16)}`,
    );
  }

  const version = view.getUint16(4, true);
  const flags = view.getUint16(6, true);
  const shapeHash = view.getUint32(8, true);
  const payloadLength = view.getUint32(12, true);
  const storedChecksum = view.getUint32(16, true);

  if (ENVELOPE_HEADER_BYTES + payloadLength !== raw.byteLength) {
    throw new EnvelopeError(
      'BAD_LENGTH',
      `Envelope payload length mismatch: header declares ${payloadLength} bytes, buffer has ${raw.byteLength - ENVELOPE_HEADER_BYTES}`,
    );
  }

  let crc = 0xffffffff;
  crc = crc32Update(crc, raw, 0, 16);
  crc = crc32Update(crc, raw, ENVELOPE_HEADER_BYTES, payloadLength);
  const computedChecksum = (crc ^ 0xffffffff) >>> 0;
  if (computedChecksum !== storedChecksum) {
    throw new EnvelopeError(
      'BAD_CHECKSUM',
      `Envelope CRC32 mismatch: stored 0x${storedChecksum.toString(16)}, computed 0x${computedChecksum.toString(16)}`,
    );
  }

  if (expected?.version !== undefined && version !== expected.version) {
    throw new EnvelopeError(
      'VERSION_MISMATCH',
      `Envelope version mismatch: got ${version}, expected ${expected.version}`,
    );
  }
  if (expected?.minVersion !== undefined && version < expected.minVersion) {
    throw new EnvelopeError(
      'VERSION_MISMATCH',
      `Envelope version ${version} is older than minimum supported ${expected.minVersion}`,
    );
  }
  if (expected?.maxVersion !== undefined && version > expected.maxVersion) {
    throw new EnvelopeError(
      'VERSION_MISMATCH',
      `Envelope version ${version} is newer than maximum supported ${expected.maxVersion}`,
    );
  }
  if (expected?.shapeHash !== undefined && shapeHash !== (expected.shapeHash >>> 0)) {
    throw new EnvelopeError(
      'SHAPE_MISMATCH',
      `Envelope shapeHash mismatch: got 0x${shapeHash.toString(16)}, expected 0x${(expected.shapeHash >>> 0).toString(16)}`,
    );
  }

  const payload = raw.slice(ENVELOPE_HEADER_BYTES, ENVELOPE_HEADER_BYTES + payloadLength);
  return { magic, version, flags, shapeHash, checksum: storedChecksum, payload };
}

/**
 * Convenience helper: encodes `value` with `field` and packs it into a validated envelope.
 */
export function packFieldEnvelope<T>(
  field: Field<T>,
  value: T,
  version = CODEC_FORMAT_VERSION,
  options?: PackEnvelopeOptions,
): Uint8Array {
  const payload = encodeField(field, value);
  const shapeHash = computeShapeHash(field.shape, version);
  return packEnvelope(version, shapeHash, payload, options);
}

/**
 * Convenience helper: validates envelope + shapeHash and decodes `value` with `field`.
 */
export function unpackFieldEnvelope<T>(
  field: Field<T>,
  bytes: Uint8Array | ArrayBuffer,
  version = CODEC_FORMAT_VERSION,
  options?: { magic?: number },
): T {
  const shapeHash = computeShapeHash(field.shape, version);
  const env = unpackEnvelope(bytes, {
    magic: options?.magic,
    version,
    shapeHash,
  });
  return decodeField(field, env.payload);
}
