import { deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inflateRaw, inflateZlib } from './inflate.ts';
import { decodePng } from './png.ts';

function u32(value: number): number[] {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function chunk(type: string, content: readonly number[] | Uint8Array): number[] {
  // The CRC is left zero: the decoder does not check it.
  return [...u32(content.length), ...[...type].map((c) => c.charCodeAt(0)), ...content, 0, 0, 0, 0];
}

interface PngSpec {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly color: number;
  /** Unfiltered rows, each `filter` applied before compression. */
  readonly rows: readonly (readonly number[])[];
  readonly filters?: readonly number[];
  readonly palette?: readonly number[];
  readonly transparency?: readonly number[];
  readonly level?: number;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function encodePng(spec: PngSpec, pixelBytes: number): Uint8Array {
  const raw: number[] = [];
  spec.rows.forEach((row, y) => {
    const filter = spec.filters?.[y] ?? 0;
    const above = y > 0 ? spec.rows[y - 1]! : row.map(() => 0);
    raw.push(filter);
    row.forEach((value, x) => {
      const left = x >= pixelBytes ? row[x - pixelBytes]! : 0;
      const corner = x >= pixelBytes ? above[x - pixelBytes]! : 0;
      const predicted = [0, left, above[x]!, (left + above[x]!) >> 1, paeth(left, above[x]!, corner)][filter]!;
      raw.push((value - predicted) & 255);
    });
  });
  const header = [...u32(spec.width), ...u32(spec.height), spec.depth, spec.color, 0, 0, 0];
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', header),
    ...(spec.palette ? chunk('PLTE', spec.palette) : []),
    ...(spec.transparency ? chunk('tRNS', spec.transparency) : []),
    ...chunk('IDAT', deflateSync(new Uint8Array(raw), { level: spec.level ?? 6 })),
    ...chunk('IEND', []),
  ]);
}

describe('inflate', () => {
  it('reads stored, fixed and dynamic blocks as zlib writes them', () => {
    const text = new TextEncoder().encode('periberri '.repeat(2000) + Array.from({ length: 3000 }, (_, i) => String.fromCharCode(32 + ((i * 7919) % 90))).join(''));
    for (const level of [0, 1, 9]) {
      expect(inflateZlib(deflateSync(text, { level }))).toEqual(text);
      expect(inflateRaw(deflateRawSync(text, { level }))).toEqual(text);
    }
    expect(inflateRaw(deflateRawSync(new Uint8Array([1, 2, 3]), { strategy: 4 }))).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('refuses data that is not zlib', () => {
    expect(() => inflateZlib(new Uint8Array([0, 0, 0]))).toThrow(/not a zlib/);
  });
});

describe('decodePng', () => {
  it('undoes every row filter of an RGBA picture', () => {
    const rows = [
      [255, 0, 0, 255, 0, 255, 0, 128],
      [0, 0, 255, 255, 10, 20, 30, 40],
      [200, 100, 50, 0, 1, 2, 3, 4],
      [9, 8, 7, 6, 250, 240, 230, 220],
      [128, 128, 128, 255, 64, 64, 64, 64],
    ];
    const png = encodePng({ width: 2, height: 5, depth: 8, color: 6, rows, filters: [0, 1, 2, 3, 4] }, 4);
    expect(decodePng(png)).toEqual({ width: 2, height: 5, data: new Uint8Array(rows.flat()) });
  });

  it('expands a 2-bit palette with tRNS alpha and a 16-bit grey with a colour key', () => {
    const palette = decodePng(
      encodePng(
        {
          width: 3,
          height: 1,
          depth: 2,
          color: 3,
          rows: [[0b00_01_10_00]],
          palette: [255, 0, 0, 0, 255, 0, 0, 0, 255],
          transparency: [255, 0],
        },
        1,
      ),
    );
    expect([...palette.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 255]);

    const gray = decodePng(
      encodePng({ width: 2, height: 1, depth: 16, color: 0, rows: [[0x12, 0x34, 0xff, 0xff]], transparency: [0x12, 0x34] }, 2),
    );
    expect([...gray.data]).toEqual([0x12, 0x12, 0x12, 0, 255, 255, 255, 255]);
  });

  it('scales 1-bit grey and reads 8-bit RGB as opaque', () => {
    const bits = decodePng(encodePng({ width: 3, height: 1, depth: 1, color: 0, rows: [[0b101_00000]] }, 1));
    expect([...bits.data]).toEqual([255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const rgb = decodePng(encodePng({ width: 1, height: 1, depth: 8, color: 2, rows: [[1, 2, 3]] }, 3));
    expect([...rgb.data]).toEqual([1, 2, 3, 255]);
  });

  it('refuses a header whose size the data could not hold, before allocating for it', () => {
    const forged = (width: number, height: number) => {
      const png = encodePng({ width: 1, height: 1, depth: 8, color: 6, rows: [[1, 2, 3, 4]] }, 4);
      png.set([(width >>> 24) & 255, (width >>> 16) & 255, (width >>> 8) & 255, width & 255], 16);
      png.set([(height >>> 24) & 255, (height >>> 16) & 255, (height >>> 8) & 255, height & 255], 20);
      return png;
    };
    expect(() => decodePng(forged(30000, 30000))).toThrow(/outside 1\.\.8192/);
    expect(() => decodePng(forged(8000, 8000))).toThrow(/too short for its size/);
  });

  it('stops inflating past the length asked for', () => {
    const zeros = deflateSync(new Uint8Array(100000));
    expect(() => inflateZlib(zeros, 1000)).toThrow(/past 1000 bytes/);
    expect(inflateZlib(zeros, 100000)).toHaveLength(100000);
  });

  it('refuses interlaced and malformed files', () => {
    const png = encodePng({ width: 1, height: 1, depth: 8, color: 2, rows: [[1, 2, 3]] }, 3);
    const interlaced = png.slice();
    interlaced[8 + 8 + 12] = 1;
    expect(() => decodePng(interlaced)).toThrow(/interlaced/);
    expect(() => decodePng(png.subarray(0, 30))).toThrow(/cut short/);
    expect(() => decodePng(new Uint8Array(16))).toThrow(/not a PNG/);
  });
});
