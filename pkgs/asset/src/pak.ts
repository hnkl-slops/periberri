import { chacha20Crypt, deriveEntryNonce } from './chacha20.ts';
import { hashAssetId, type AssetId } from './id.ts';
import { isValidAssetKind, type AssetKind } from './kind.ts';

export const PAK_MAGIC = 0x4b504c50; // "PLPK" in little-endian
export const PAK_VERSION = 1;
export const PAK_HEADER_SIZE = 16;
export const PAK_DIR_ENTRY_SIZE = 32;
export const PAK_ALIGNMENT = 16;

export const PAK_FLAG_ENCRYPTED = 1 << 0;
export const PAK_ENTRY_FLAG_ENCRYPTED = 1 << 0;

const DIR_DOMAIN = 0;
const PAYLOAD_DOMAIN = 1;

export interface PakInputEntry {
  id?: AssetId;
  logicalPath?: string;
  kind: AssetKind;
  data: Uint8Array;
  flags?: number;
  uncompressedSize?: number;
  reserved?: bigint;
}

export interface BuildPakOptions {
  key?: Uint8Array;
}

export interface PakHeader {
  version: number;
  flags: number;
  encrypted: boolean;
  entryCount: number;
}

export interface PakEntryInfo {
  id: AssetId;
  offset: number;
  size: number;
  kind: AssetKind;
  flags: number;
  uncompressedSize: number;
  reserved: bigint;
}

function align16(offset: number): number {
  return (offset + (PAK_ALIGNMENT - 1)) & ~(PAK_ALIGNMENT - 1);
}

function resolveEntryId(entry: PakInputEntry): AssetId {
  if (entry.id !== undefined) return entry.id & 0xffffffffffffffffn;
  if (entry.logicalPath !== undefined) return hashAssetId(entry.logicalPath);
  throw new Error('PakInputEntry must provide either `id` or `logicalPath`');
}

/**
 * Packs entries into a binary `.pak` container (`PLPK` v1).
 * Raw logical paths are never written to the output; only 64-bit `AssetId` hashes are stored.
 * Payloads are 16-byte aligned. When `options.key` (32 bytes) is supplied, both directory and
 * per-entry payloads are encrypted with ChaCha20 using unique derived nonces.
 */
export function buildPak(entries: readonly PakInputEntry[], options?: BuildPakOptions): Uint8Array {
  const key = options?.key;
  if (key !== undefined && key.length !== 32) {
    throw new Error(`PAK encryption key must be 32 bytes, got ${key.length}`);
  }
  const encrypted = key !== undefined;

  const resolved = entries.map((entry) => ({
    id: resolveEntryId(entry),
    kind: entry.kind,
    data: entry.data,
    flags: (entry.flags ?? 0) | (encrypted ? PAK_ENTRY_FLAG_ENCRYPTED : 0),
    uncompressedSize: entry.uncompressedSize ?? entry.data.byteLength,
    reserved: entry.reserved ?? 0n,
  }));

  // Sort ascending by unsigned 64-bit AssetId for deterministic output and binary search
  resolved.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (let i = 1; i < resolved.length; i++) {
    if (resolved[i]!.id === resolved[i - 1]!.id) {
      throw new Error(`Duplicate AssetId in .pak: 0x${resolved[i]!.id.toString(16)}`);
    }
  }

  const dirOffset = PAK_HEADER_SIZE;
  const dirByteLength = resolved.length * PAK_DIR_ENTRY_SIZE;
  let cursor = align16(dirOffset + dirByteLength);

  const offsets: number[] = new Array(resolved.length);
  for (let i = 0; i < resolved.length; i++) {
    offsets[i] = cursor;
    cursor = align16(cursor + resolved[i]!.data.byteLength);
  }

  const totalSize = cursor;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);

  // 16-byte header
  output[0] = 0x50; // 'P'
  output[1] = 0x4c; // 'L'
  output[2] = 0x50; // 'P'
  output[3] = 0x4b; // 'K'
  view.setUint16(4, PAK_VERSION, true);
  view.setUint16(6, encrypted ? PAK_FLAG_ENCRYPTED : 0, true);
  view.setUint32(8, resolved.length, true);
  view.setUint32(12, 0, true);

  // 32-byte directory entries
  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i]!;
    const base = dirOffset + i * PAK_DIR_ENTRY_SIZE;
    view.setBigUint64(base + 0, item.id, true);
    view.setUint32(base + 8, offsets[i]!, true);
    view.setUint32(base + 12, item.data.byteLength, true);
    view.setUint16(base + 16, item.kind, true);
    view.setUint16(base + 18, item.flags, true);
    view.setUint32(base + 20, item.uncompressedSize, true);
    view.setBigUint64(base + 24, item.reserved, true);
  }

  if (encrypted && key) {
    const dirSlice = output.subarray(dirOffset, dirOffset + dirByteLength);
    const dirNonce = deriveEntryNonce(key, 0n, DIR_DOMAIN);
    chacha20Crypt(key, dirNonce, 0, dirSlice, dirSlice);
  }

  // 16-byte aligned payloads
  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i]!;
    const off = offsets[i]!;
    if (encrypted && key) {
      const nonce = deriveEntryNonce(key, item.id, PAYLOAD_DOMAIN);
      chacha20Crypt(key, nonce, 1, item.data, output.subarray(off, off + item.data.byteLength));
    } else {
      output.set(item.data, off);
    }
  }

  return output;
}

export interface PakReaderOptions {
  /** Defaults to the key of `setPakKey`. */
  key?: Uint8Array;
}

let defaultKey: Uint8Array | undefined;

/** Sets the key for every encrypted pack that is opened without one. The start code of a release calls it. */
export function setPakKey(key: Uint8Array | undefined): void {
  defaultKey = key;
}

/**
 * Zero-parse binary `.pak` container reader.
 * For unencrypted packs, `getSlice` returns a zero-copy subarray directly over the backing buffer.
 * For encrypted packs, entries are decrypted on demand with ChaCha20 using the build key.
 */
export class PakReader {
  readonly header: PakHeader;
  private readonly buffer: Uint8Array;
  private readonly key?: Uint8Array;
  private readonly entriesById = new Map<AssetId, PakEntryInfo>();
  private readonly entriesList: PakEntryInfo[] = [];

  constructor(data: Uint8Array | ArrayBuffer, options?: PakReaderOptions) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength < PAK_HEADER_SIZE) {
      throw new Error(`Invalid .pak: truncated header (${bytes.byteLength} bytes)`);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== PAK_MAGIC) {
      throw new Error(`Invalid .pak magic: expected "PLPK", got 0x${magic.toString(16)}`);
    }

    const version = view.getUint16(4, true);
    if (version !== PAK_VERSION) {
      throw new Error(`Unsupported .pak version: ${version}`);
    }

    const flags = view.getUint16(6, true);
    const encrypted = (flags & PAK_FLAG_ENCRYPTED) !== 0;
    const entryCount = view.getUint32(8, true);

    const dirByteLength = entryCount * PAK_DIR_ENTRY_SIZE;
    const dirEnd = PAK_HEADER_SIZE + dirByteLength;
    if (dirEnd > bytes.byteLength) {
      throw new Error(`Invalid .pak: directory exceeds buffer bounds`);
    }

    const key = options?.key ?? defaultKey;
    if (encrypted) {
      if (!key) {
        throw new Error('Encrypted .pak requires a 32-byte decryption key');
      }
      if (key.length !== 32) {
        throw new Error(`PAK decryption key must be 32 bytes, got ${key.length}`);
      }
    }

    this.buffer = bytes;
    this.key = key;
    this.header = { version, flags, encrypted, entryCount };

    let dirBytes = bytes.subarray(PAK_HEADER_SIZE, dirEnd);
    if (encrypted && key) {
      const dirNonce = deriveEntryNonce(key, 0n, DIR_DOMAIN);
      dirBytes = chacha20Crypt(key, dirNonce, 0, dirBytes);
    }

    const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
    for (let i = 0; i < entryCount; i++) {
      const base = i * PAK_DIR_ENTRY_SIZE;
      const id = dirView.getBigUint64(base + 0, true);
      const offset = dirView.getUint32(base + 8, true);
      const size = dirView.getUint32(base + 12, true);
      const rawKind = dirView.getUint16(base + 16, true);
      const entryFlags = dirView.getUint16(base + 18, true);
      const uncompressedSize = dirView.getUint32(base + 20, true);
      const reserved = dirView.getBigUint64(base + 24, true);

      if (offset < dirEnd || offset + size > bytes.byteLength || (offset & (PAK_ALIGNMENT - 1)) !== 0) {
        throw new Error(
          `Invalid .pak directory entry ${i}: corrupted bounds or wrong decryption key`,
        );
      }
      if (!isValidAssetKind(rawKind)) {
        throw new Error(
          `Invalid .pak directory entry ${i}: unknown AssetKind ${rawKind} (possibly wrong decryption key)`,
        );
      }

      const info: PakEntryInfo = {
        id,
        offset,
        size,
        kind: rawKind,
        flags: entryFlags,
        uncompressedSize,
        reserved,
      };
      this.entriesById.set(id, info);
      this.entriesList.push(info);
    }
  }

  has(id: AssetId): boolean {
    return this.entriesById.has(id);
  }

  getEntry(id: AssetId): PakEntryInfo | undefined {
    return this.entriesById.get(id);
  }

  getSlice(id: AssetId): Uint8Array | undefined {
    const info = this.entriesById.get(id);
    if (!info) return undefined;
    const raw = this.buffer.subarray(info.offset, info.offset + info.size);
    if (this.header.encrypted && (info.flags & PAK_ENTRY_FLAG_ENCRYPTED) !== 0 && this.key) {
      const nonce = deriveEntryNonce(this.key, info.id, PAYLOAD_DOMAIN);
      return chacha20Crypt(this.key, nonce, 1, raw);
    }
    return raw;
  }

  getView(id: AssetId): DataView | undefined {
    const slice = this.getSlice(id);
    if (!slice) return undefined;
    return new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  }

  listEntries(): PakEntryInfo[] {
    return this.entriesList.slice();
  }
}
