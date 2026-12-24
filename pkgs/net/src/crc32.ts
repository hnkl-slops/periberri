/**
 * Standard IEEE 802.3 CRC32 and FNV-1a 32-bit hashing utilities.
 * Pure TypeScript, zero per-call allocations, PerryTS AOT compatible.
 */

const CRC32_TABLE = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Computes IEEE 802.3 CRC32 checksum over `bytes` (optionally a subrange).
 */
export function crc32(bytes: Uint8Array, offset = 0, length = bytes.length - offset): number {
  let crc = 0xffffffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    const b = bytes[i] ?? 0;
    crc = (CRC32_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Incremental CRC32 update helper (pass `seed = 0xffffffff` initially, finish with `(crc ^ 0xffffffff) >>> 0`).
 */
export function crc32Update(crc: number, bytes: Uint8Array, offset = 0, length = bytes.length - offset): number {
  let c = crc >>> 0;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    const b = bytes[i] ?? 0;
    c = (CRC32_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return c >>> 0;
}

/**
 * Deterministic 32-bit FNV-1a hash of an arbitrary string.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Computes a deterministic 32-bit schema shape hash from a `Field.shape` signature
 * and an optional codec format version.
 */
export function computeShapeHash(shape: string, formatVersion = 1): number {
  return fnv1a32(`v${formatVersion}:${shape}`);
}
