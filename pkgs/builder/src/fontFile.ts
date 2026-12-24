/** Reads from a font file what a text needs to name it. */

/** The endings of the font files that games load. Browsers and `native/periberri-gui` both read them. */
export const FONT_FILE_FORMATS: readonly string[] = ['.ttf', '.otf'];

export interface FontInfo {
  readonly family: string;
  /** As in the `font-weight` of CSS: one weight, or the lightest and the heaviest of a variable font. */
  readonly weight: string;
  readonly style: 'normal' | 'italic';
  /** The license in the file forbids to ship the font with other software. */
  readonly isRestricted: boolean;
}

/** `FontInfo` with the path of the file from the root of the project. */
export interface ProjectFont extends FontInfo {
  readonly path: string;
}

export function isFontFile(path: string): boolean {
  return FONT_FILE_FORMATS.some((format) => path.toLowerCase().endsWith(format));
}

const TRUETYPE = 0x00010000;
const APPLE_TRUETYPE = 0x74727565;
const OPENTYPE_CFF = 0x4f54544f;
const FAMILY = 1;
/** The family without the weight in it, which a font has when `FAMILY` does not say the same. */
const TYPOGRAPHIC_FAMILY = 16;
const WINDOWS = 3;
const ENGLISH_US = 0x409;
const EMBEDDING_BITS = 0xf;
const RESTRICTED_LICENSE = 0x2;
const ITALIC = 0x1;

function readFamily(name: DataView): string | null {
  const count = name.getUint16(2);
  const storage = name.getUint16(4);
  let best: { rank: number; text: string } | null = null;
  for (let i = 0; i < count; i += 1) {
    const record = 6 + i * 12;
    const platform = name.getUint16(record);
    const id = name.getUint16(record + 6);
    if (id !== FAMILY && id !== TYPOGRAPHIC_FAMILY) continue;
    const isEnglish = platform === WINDOWS ? name.getUint16(record + 4) === ENGLISH_US : name.getUint16(record + 4) === 0;
    const rank = (id === TYPOGRAPHIC_FAMILY ? 4 : 0) + (isEnglish ? 2 : 0) + (platform === WINDOWS ? 1 : 0);
    if (best && best.rank >= rank) continue;
    const bytes = new Uint8Array(name.buffer, name.byteOffset + storage + name.getUint16(record + 10), name.getUint16(record + 8));
    // The old names of the Mac are in an encoding of their own, which is like Latin 1 for the names of fonts.
    const text = new TextDecoder(platform === 1 ? 'latin1' : 'utf-16be').decode(bytes);
    if (text !== '') best = { rank, text };
  }
  return best?.text ?? null;
}

/** The lightest and the heaviest weight of a variable font, or null for one that has a single weight. */
function readWeightRange(fvar: DataView): string | null {
  const axes = fvar.getUint16(4);
  const count = fvar.getUint16(8);
  const size = fvar.getUint16(10);
  for (let at = axes; at < axes + count * size; at += size) {
    const tag = String.fromCharCode(...new Uint8Array(fvar.buffer, fvar.byteOffset + at, 4));
    if (tag === 'wght') return `${fvar.getInt32(at + 4) / 65536} ${fvar.getInt32(at + 12) / 65536}`;
  }
  return null;
}

/** Reads a `.ttf` or `.otf` file. Returns null for anything else, and for a font without a name. */
export function readFontInfo(file: Uint8Array): FontInfo | null {
  try {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    if (![TRUETYPE, APPLE_TRUETYPE, OPENTYPE_CFF].includes(view.getUint32(0))) return null;
    const tables = new Map<string, DataView>();
    for (let i = 0; i < view.getUint16(4); i += 1) {
      const record = 12 + i * 16;
      const tag = String.fromCharCode(...file.subarray(record, record + 4));
      tables.set(tag, new DataView(file.buffer, file.byteOffset + view.getUint32(record + 8), view.getUint32(record + 12)));
    }
    const name = tables.get('name');
    const family = name ? readFamily(name) : null;
    if (family === null) return null;
    const os2 = tables.get('OS/2');
    const fvar = tables.get('fvar');
    return {
      family,
      weight: (fvar && readWeightRange(fvar)) ?? String(os2?.getUint16(4) ?? 400),
      style: os2 && os2.getUint16(62) & ITALIC ? 'italic' : 'normal',
      isRestricted: os2 !== undefined && (os2.getUint16(8) & EMBEDDING_BITS) === RESTRICTED_LICENSE,
    };
  } catch (err) {
    // The file ends before what its tables point at.
    if (err instanceof RangeError) return null;
    throw err;
  }
}
