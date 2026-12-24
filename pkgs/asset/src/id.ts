export type AssetId = bigint;

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const MASK_32 = 0xffffffffn;

const FNV32_OFFSET = 0x811c9dc5;
const FNV32_PRIME = 0x01000193;

const textEncoder = new TextEncoder();

/**
 * Normalizes a logical asset path into canonical forward-slash form without leading `./` or `/`.
 */
export function normalizeAssetPath(logicalPath: string): string {
  let normalized = logicalPath.trim().replaceAll('\\', '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  normalized = normalized.replace(/\/{2,}/g, '/');
  return normalized;
}

/**
 * Computes a deterministic 64-bit FNV-1a AssetId from a logical path.
 * Raw filenames are stripped from release `.pak` containers and replaced with this 64-bit hash.
 */
export function hashAssetId(logicalPath: string): AssetId {
  const canonical = normalizeAssetPath(logicalPath);
  const bytes = textEncoder.encode(canonical);
  let hash = FNV64_OFFSET;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]!);
    hash = (hash * FNV64_PRIME) & MASK_64;
  }
  return hash;
}

/**
 * Computes a deterministic unsigned 32-bit FNV-1a hash (used for StringId / content hashes).
 */
export function fnv1a32(input: string | Uint8Array): number {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  let hash = FNV32_OFFSET;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, FNV32_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Formats a 64-bit AssetId as a fixed 16-character lowercase hex string.
 */
export function assetIdToHex(id: AssetId): string {
  return (id & MASK_64).toString(16).padStart(16, '0');
}

/**
 * Parses a hex string (with or without `0x` prefix) into a 64-bit AssetId.
 */
export function hexToAssetId(hex: string): AssetId {
  const cleaned = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{1,16}$/.test(cleaned)) {
    throw new Error(`Invalid AssetId hex string: "${hex}"`);
  }
  return BigInt(`0x${cleaned}`) & MASK_64;
}

/**
 * Splits a 64-bit AssetId into an unsigned 32-bit `[low, high]` pair.
 */
export function assetIdToU32Pair(id: AssetId): readonly [lo: number, hi: number] {
  const masked = id & MASK_64;
  const lo = Number(masked & MASK_32) >>> 0;
  const hi = Number((masked >> 32n) & MASK_32) >>> 0;
  return [lo, hi] as const;
}

/**
 * Combines an unsigned 32-bit `[low, high]` pair back into a 64-bit AssetId.
 */
export function u32PairToAssetId(lo: number, hi: number): AssetId {
  return ((BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0)) & MASK_64;
}
