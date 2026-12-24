/** The `PLLT` tables in `lang-<locale>.pak`, which hold the text of a game in one language. The builder writes them, and games read them. */

import { computeStringId } from './compiler.ts';

export const LOCALE_TABLE_MAGIC = 0x544c4c50; // "PLLT" in little-endian
export const LOCALE_TABLE_VERSION = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Encodes a locale string map (`lineId -> text`) into a compact zero-parse binary `PLLT` table
 * keyed by `StringId (uint32)` for inclusion inside `lang-<locale>.pak`.
 */
export function encodeLocaleTable(
  entries: ReadonlyMap<string, string> | readonly { id: string; text: string }[],
): Uint8Array {
  const pairs: Array<{ stringId: number; bytes: Uint8Array }> = [];
  const list: ReadonlyArray<{ id: string; text: string }> = Array.isArray(entries)
    ? entries
    : Array.from((entries as ReadonlyMap<string, string>).entries()).map(([id, text]) => ({
        id,
        text,
      }));

  for (const item of list) {
    pairs.push({
      stringId: computeStringId(item.id),
      bytes: textEncoder.encode(item.text),
    });
  }

  // Sort by stringId for deterministic binary output
  pairs.sort((a, b) => a.stringId - b.stringId);

  let totalBytes = 12; // magic(4) + version(2) + reserved(2) + count(4)
  for (const p of pairs) {
    totalBytes += 8 + p.bytes.byteLength; // stringId(4) + byteLen(4) + utf8
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  out[0] = 0x50; // 'P'
  out[1] = 0x4c; // 'L'
  out[2] = 0x4c; // 'L'
  out[3] = 0x54; // 'T'
  view.setUint16(4, LOCALE_TABLE_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, pairs.length, true);

  let offset = 12;
  for (const p of pairs) {
    view.setUint32(offset, p.stringId >>> 0, true);
    view.setUint32(offset + 4, p.bytes.byteLength, true);
    out.set(p.bytes, offset + 8);
    offset += 8 + p.bytes.byteLength;
  }

  return out;
}

/**
 * Decodes a binary `PLLT` locale table back into a `Map<StringId, string>` suitable for
 * `DialogueRunner`'s `localeResolver`.
 */
export function decodeLocaleTable(bytes: Uint8Array): Map<number, string> {
  if (bytes.byteLength < 12) {
    throw new Error(`Invalid locale table: truncated header (${bytes.byteLength} bytes)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== LOCALE_TABLE_MAGIC) {
    throw new Error(`Invalid locale table magic: expected "PLLT", got 0x${magic.toString(16)}`);
  }
  const version = view.getUint16(4, true);
  if (version !== LOCALE_TABLE_VERSION) {
    throw new Error(`Unsupported locale table version: ${version}`);
  }
  const count = view.getUint32(8, true);
  const map = new Map<number, string>();

  let offset = 12;
  for (let i = 0; i < count; i++) {
    const stringId = view.getUint32(offset, true);
    const len = view.getUint32(offset + 4, true);
    const text = textDecoder.decode(bytes.subarray(offset + 8, offset + 8 + len));
    map.set(stringId, text);
    offset += 8 + len;
  }

  return map;
}
