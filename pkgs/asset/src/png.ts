/**
 * PNG decoding to 8-bit RGBA, for pictures read out of a `.pak` in browsers and native builds alike.
 */

import { MAX_EXPANSION, inflateZlib } from './inflate.ts';

/** Pixels row by row from the top, four bytes each, with straight (not premultiplied) alpha. */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** The longest side decoded. WebGPU guarantees textures this large, and no larger. */
const MAX_SIDE = 8192;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const COLOR_GRAY = 0;
const COLOR_RGB = 2;
const COLOR_PALETTE = 3;
const COLOR_GRAY_ALPHA = 4;
const COLOR_RGBA = 6;

const CHANNELS: Readonly<Record<number, number>> = {
  [COLOR_GRAY]: 1,
  [COLOR_RGB]: 3,
  [COLOR_PALETTE]: 1,
  [COLOR_GRAY_ALPHA]: 2,
  [COLOR_RGBA]: 4,
};

const ALLOWED_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  [COLOR_GRAY]: [1, 2, 4, 8, 16],
  [COLOR_RGB]: [8, 16],
  [COLOR_PALETTE]: [1, 2, 4, 8],
  [COLOR_GRAY_ALPHA]: [8, 16],
  [COLOR_RGBA]: [8, 16],
};

interface Header {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly color: number;
}

function readU32(data: Uint8Array, at: number): number {
  return ((data[at]! << 24) | (data[at + 1]! << 16) | (data[at + 2]! << 8) | data[at + 3]!) >>> 0;
}

function chunkType(data: Uint8Array, at: number): string {
  return String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
}

// One function per filter. Each adds, to the bytes of `row`, what its filter predicts from the same byte of the pixels
// to the left, above, and above to the left.
//
// Optimized for Perry, the compiler of native builds: it writes to a typed array a hundred times slower when it cannot
// tell that the index is an integer. It can for a plain count from 0, but not for `row[x + offset]`. So every neighbour
// is an array of its own that `x` indexes.

function addNeighbour(row: Uint8Array, neighbour: Uint8Array): void {
  for (let x = 0; x < row.length; x++) row[x] = (row[x]! + neighbour[x]!) & 255;
}

function addAverage(row: Uint8Array, left: Uint8Array, above: Uint8Array): void {
  for (let x = 0; x < row.length; x++) row[x] = (row[x]! + ((left[x]! + above[x]!) >> 1)) & 255;
}

function addPaeth(row: Uint8Array, left: Uint8Array, above: Uint8Array, corner: Uint8Array): void {
  for (let x = 0; x < row.length; x++) {
    const a = left[x]!;
    const b = above[x]!;
    const c = corner[x]!;
    // How far each is from a + b - c.
    const toLeft = Math.abs(b - c);
    const toAbove = Math.abs(a - c);
    const toCorner = Math.abs(a + b - c - c);
    const nearest = toLeft <= toAbove && toLeft <= toCorner ? a : toAbove <= toCorner ? b : c;
    row[x] = (row[x]! + nearest) & 255;
  }
}

/** Undoes the per-row filters and returns the rows without their filter bytes. */
function unfilter(raw: Uint8Array, rowBytes: number, height: number, pixelBytes: number): Uint8Array {
  const out = new Uint8Array(rowBytes * height);
  // A pixel of zeros comes before each row, so the row seen from its start is the row of the pixels to the left.
  const left = new Uint8Array(pixelBytes + rowBytes);
  const row = left.subarray(pixelBytes);
  const corner = new Uint8Array(pixelBytes + rowBytes);
  const above = corner.subarray(pixelBytes);
  for (let y = 0; y < height; y++) {
    const start = y * (rowBytes + 1);
    row.set(raw.subarray(start + 1, start + 1 + rowBytes));
    const filter = raw[start]!;
    if (filter === 1) addNeighbour(row, left);
    else if (filter === 2) addNeighbour(row, above);
    else if (filter === 3) addAverage(row, left, above);
    else if (filter === 4) addPaeth(row, left, above, corner);
    else if (filter !== 0) throw new Error(`decodePng: unknown row filter ${filter}`);
    out.set(row, y * rowBytes);
    above.set(row);
  }
  return out;
}

/**
 * Writes the colour of each palette index in `rows`. Optimized for Perry: a whole pixel is written at once, so that the
 * index is a plain count from 0.
 */
function paintPalette(rows: Uint8Array, colors: Uint32Array, pixels: Uint32Array): void {
  for (let i = 0; i < rows.length; i++) pixels[i] = colors[rows[i]!]!;
}

/** Sample `index` of a row of `depth`-bit samples, scaled to 0..255 unless it indexes a palette. */
function sample(rows: Uint8Array, rowStart: number, index: number, depth: number, scale: boolean): number {
  if (depth === 8) return rows[rowStart + index]!;
  if (depth === 16) return rows[rowStart + index * 2]!;
  const bit = index * depth;
  const value = (rows[rowStart + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  return scale ? Math.round((value * 255) / ((1 << depth) - 1)) : value;
}

/** The full-depth value of sample `index`, for comparing with a tRNS colour key. */
function rawSample(rows: Uint8Array, rowStart: number, index: number, depth: number): number {
  if (depth === 16) return (rows[rowStart + index * 2]! << 8) | rows[rowStart + index * 2 + 1]!;
  return sample(rows, rowStart, index, depth, false);
}

/**
 * Decodes a PNG. Every colour type and bit depth of the specification is read. Interlaced PNGs
 * throw, as do files whose chunks are cut short and pictures over 8192 pixels on a side.
 * Colour profiles and gamma are ignored, and the chunk CRCs and the zlib checksum are not checked.
 */
export function decodePng(bytes: Uint8Array): DecodedImage {
  if (bytes.length < SIGNATURE.length || SIGNATURE.some((value, i) => bytes[i] !== value)) {
    throw new Error('decodePng: not a PNG');
  }
  let header: Header | null = null;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const compressed: Uint8Array[] = [];
  let at = SIGNATURE.length;
  while (at + 8 <= bytes.length) {
    const length = readU32(bytes, at);
    const type = chunkType(bytes, at + 4);
    const body = at + 8;
    if (body + length + 4 > bytes.length) throw new Error(`decodePng: the ${type} chunk is cut short`);
    const content = bytes.subarray(body, body + length);
    if (type === 'IHDR') {
      if (content[10] !== 0 || content[11] !== 0) throw new Error('decodePng: unknown compression or filter method');
      if (content[12] !== 0) throw new Error('decodePng: interlaced PNGs are not supported');
      header = { width: readU32(content, 0), height: readU32(content, 4), depth: content[8]!, color: content[9]! };
    } else if (type === 'PLTE') {
      palette = content;
    } else if (type === 'tRNS') {
      transparency = content;
    } else if (type === 'IDAT') {
      compressed.push(content);
    } else if (type === 'IEND') {
      break;
    }
    at = body + length + 4;
  }
  if (!header) throw new Error('decodePng: the IHDR chunk is missing');
  const { width, height, depth, color } = header;
  if (width === 0 || height === 0 || width > MAX_SIDE || height > MAX_SIDE) {
    throw new Error(`decodePng: ${width}x${height} is outside 1..${MAX_SIDE} on a side`);
  }
  const channels = CHANNELS[color];
  if (channels === undefined || !ALLOWED_DEPTHS[color]!.includes(depth)) {
    throw new Error(`decodePng: colour type ${color} with bit depth ${depth} is not valid PNG`);
  }
  if (color === COLOR_PALETTE && !palette) throw new Error('decodePng: the PLTE chunk is missing');
  if (compressed.length === 0) throw new Error('decodePng: there is no IDAT chunk');

  const joined = new Uint8Array(compressed.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of compressed) {
    joined.set(part, offset);
    offset += part.length;
  }
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  const rawLength = (rowBytes + 1) * height;
  // The data could not hold a picture this large, so the header lies and nothing is allocated for it.
  if (rawLength > joined.length * MAX_EXPANSION) throw new Error('decodePng: the image data is too short for its size');
  const raw = inflateZlib(joined, rawLength);
  if (raw.length < rawLength) throw new Error('decodePng: the image data is cut short');
  const rows = unfilter(raw, rowBytes, height, Math.max(1, (channels * depth) >> 3));

  // Optimized for Perry: the usual kinds of picture skip the general loop below, which is slow in native builds.
  if (color === COLOR_RGBA && depth === 8) return { width, height, data: rows };
  const data = new Uint8Array(width * height * 4);
  if (color === COLOR_PALETTE && depth === 8) {
    const colors = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      for (let c = 0; c < 3; c++) colors[i * 4 + c] = palette![i * 3 + c] ?? 0;
      colors[i * 4 + 3] = transparency?.[i] ?? 255;
    }
    paintPalette(rows, new Uint32Array(colors.buffer), new Uint32Array(data.buffer));
    return { width, height, data };
  }
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (color === COLOR_PALETTE) {
        const index = sample(rows, rowStart, x, depth, false);
        data[o] = palette![index * 3] ?? 0;
        data[o + 1] = palette![index * 3 + 1] ?? 0;
        data[o + 2] = palette![index * 3 + 2] ?? 0;
        data[o + 3] = transparency?.[index] ?? 255;
        continue;
      }
      const first = x * channels;
      if (color === COLOR_GRAY || color === COLOR_GRAY_ALPHA) {
        const gray = sample(rows, rowStart, first, depth, true);
        data[o] = gray;
        data[o + 1] = gray;
        data[o + 2] = gray;
      } else {
        data[o] = sample(rows, rowStart, first, depth, true);
        data[o + 1] = sample(rows, rowStart, first + 1, depth, true);
        data[o + 2] = sample(rows, rowStart, first + 2, depth, true);
      }
      if (color === COLOR_GRAY_ALPHA || color === COLOR_RGBA) {
        data[o + 3] = sample(rows, rowStart, first + channels - 1, depth, true);
      } else if (transparency) {
        const keyed =
          color === COLOR_GRAY
            ? rawSample(rows, rowStart, first, depth) === ((transparency[0]! << 8) | transparency[1]!)
            : [0, 1, 2].every(
                (c) => rawSample(rows, rowStart, first + c, depth) === ((transparency![c * 2]! << 8) | transparency![c * 2 + 1]!),
              );
        data[o + 3] = keyed ? 0 : 255;
      } else {
        data[o + 3] = 255;
      }
    }
  }
  return { width, height, data };
}
