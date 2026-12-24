import { assetIdToU32Pair, type AssetId } from './id.ts';

// "expand 32-byte k" in little-endian u32 words (RFC 8439 Section 2.3)
const SIGMA_0 = 0x61707865;
const SIGMA_1 = 0x3320646e;
const SIGMA_2 = 0x79622d32;
const SIGMA_3 = 0x6b206574;

const textEncoder = new TextEncoder();

function rotl32(v: number, bits: number): number {
  return ((v << bits) | (v >>> (32 - bits))) >>> 0;
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  // Perry 0.5.1665 turns an argument of 2 ** 31 or more into 0x7fffffff in `&` unless it is made a u32 first.
  const word = value >>> 0;
  buf[offset] = word & 0xff;
  buf[offset + 1] = (word >>> 8) & 0xff;
  buf[offset + 2] = (word >>> 16) & 0xff;
  buf[offset + 3] = (word >>> 24) & 0xff;
}

function quarterRound(state: Uint32Array, a: number, b: number, c: number, d: number): void {
  let sa = state[a]!;
  let sb = state[b]!;
  let sc = state[c]!;
  let sd = state[d]!;

  sa = (sa + sb) >>> 0;
  sd = rotl32(sd ^ sa, 16);
  sc = (sc + sd) >>> 0;
  sb = rotl32(sb ^ sc, 12);
  sa = (sa + sb) >>> 0;
  sd = rotl32(sd ^ sa, 8);
  sc = (sc + sd) >>> 0;
  sb = rotl32(sb ^ sc, 7);

  state[a] = sa;
  state[b] = sb;
  state[c] = sc;
  state[d] = sd;
}

/**
 * Generates a single 64-byte ChaCha20 keystream block per RFC 8439.
 */
export function chacha20Block(
  key32: Uint8Array,
  counter: number,
  nonce12: Uint8Array,
  out?: Uint8Array,
): Uint8Array {
  if (key32.length !== 32) {
    throw new Error(`ChaCha20 key must be 32 bytes, got ${key32.length}`);
  }
  if (nonce12.length !== 12) {
    throw new Error(`ChaCha20 nonce must be 12 bytes, got ${nonce12.length}`);
  }

  const initial = new Uint32Array(16);
  initial[0] = SIGMA_0;
  initial[1] = SIGMA_1;
  initial[2] = SIGMA_2;
  initial[3] = SIGMA_3;
  for (let i = 0; i < 8; i++) {
    initial[4 + i] = readU32LE(key32, i * 4);
  }
  initial[12] = counter >>> 0;
  initial[13] = readU32LE(nonce12, 0);
  initial[14] = readU32LE(nonce12, 4);
  initial[15] = readU32LE(nonce12, 8);

  const working = new Uint32Array(initial);
  for (let round = 0; round < 10; round++) {
    // Column rounds
    quarterRound(working, 0, 4, 8, 12);
    quarterRound(working, 1, 5, 9, 13);
    quarterRound(working, 2, 6, 10, 14);
    quarterRound(working, 3, 7, 11, 15);
    // Diagonal rounds
    quarterRound(working, 0, 5, 10, 15);
    quarterRound(working, 1, 6, 11, 12);
    quarterRound(working, 2, 7, 8, 13);
    quarterRound(working, 3, 4, 9, 14);
  }

  const result = out ?? new Uint8Array(64);
  if (result.length < 64) {
    throw new Error(`ChaCha20 output block must be at least 64 bytes, got ${result.length}`);
  }
  for (let i = 0; i < 16; i++) {
    writeU32LE(result, i * 4, (working[i]! + initial[i]!) >>> 0);
  }
  return result;
}

/**
 * Encrypts or decrypts `bytes` with RFC 8439 ChaCha20.
 */
export function chacha20Crypt(
  key32: Uint8Array,
  nonce12: Uint8Array,
  counter: number,
  bytes: Uint8Array,
  out?: Uint8Array,
): Uint8Array {
  if (key32.length !== 32) {
    throw new Error(`ChaCha20 key must be 32 bytes, got ${key32.length}`);
  }
  if (nonce12.length !== 12) {
    throw new Error(`ChaCha20 nonce must be 12 bytes, got ${nonce12.length}`);
  }

  const dst = out ?? new Uint8Array(bytes.length);
  if (dst.length < bytes.length) {
    throw new Error(`Output buffer too small: need ${bytes.length}, got ${dst.length}`);
  }

  const block = new Uint8Array(64);
  let blockCounter = counter >>> 0;
  let offset = 0;
  while (offset < bytes.length) {
    chacha20Block(key32, blockCounter, nonce12, block);
    const take = Math.min(64, bytes.length - offset);
    for (let i = 0; i < take; i++) {
      dst[offset + i] = bytes[offset + i]! ^ block[i]!;
    }
    offset += take;
    blockCounter = (blockCounter + 1) >>> 0;
  }
  return dst;
}

/**
 * Derives a unique 12-byte ChaCha20 nonce from a 32-byte build key, 64-bit AssetId, and domain tag.
 * Domain 0 is reserved for the `.pak` directory table; domain 1 is used for entry payloads.
 */
export function deriveEntryNonce(
  buildKey32: Uint8Array,
  assetId: AssetId,
  domain = 1,
): Uint8Array {
  if (buildKey32.length !== 32) {
    throw new Error(`Build key must be 32 bytes, got ${buildKey32.length}`);
  }
  const [lo, hi] = assetIdToU32Pair(assetId);
  const seedNonce = new Uint8Array(12);
  writeU32LE(seedNonce, 0, lo);
  writeU32LE(seedNonce, 4, hi);
  writeU32LE(seedNonce, 8, domain >>> 0);

  // Mix key + (assetId, domain) through one ChaCha20 block at counter 0x504c504b ('PLPK')
  // and xor back the raw assetId/domain words so nonces are strictly key-dependent and distinct.
  const mixed = chacha20Block(buildKey32, 0x504c504b, seedNonce);
  const nonce = new Uint8Array(12);
  for (let i = 0; i < 12; i++) {
    nonce[i] = mixed[i]! ^ seedNonce[i]!;
  }
  return nonce;
}

/**
 * Derives a deterministic 32-byte build key from a passphrase or arbitrary seed bytes.
 */
export function deriveBuildKey(seed: string | Uint8Array): Uint8Array {
  const seedBytes = typeof seed === 'string' ? textEncoder.encode(seed) : seed;
  const key = new Uint8Array(32);
  // Seed initial material with folded bytes
  for (let i = 0; i < 32; i++) {
    key[i] = (0xa5 ^ (i * 17)) & 0xff;
  }
  for (let i = 0; i < seedBytes.length; i++) {
    const idx = i & 31;
    key[idx] = (key[idx]! ^ seedBytes[i]! ^ ((i >>> 5) * 31)) & 0xff;
  }
  // Diffuse through ChaCha20 block
  const nonce = new Uint8Array(12);
  writeU32LE(nonce, 0, seedBytes.length >>> 0);
  writeU32LE(nonce, 4, 0x50454c49); // 'PELI'
  writeU32LE(nonce, 8, 0x43414e31); // 'CAN1'
  const block = chacha20Block(key, 1, nonce);
  return block.subarray(0, 32).slice();
}
