/**
 * zlib (RFC 1950) and DEFLATE (RFC 1951) decompression in plain TypeScript, so a PNG decodes the
 * same in browsers, in Node and in a native Perry build, none of which share a built-in inflater.
 */

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** Order in which a dynamic block lists the code lengths of the code-length alphabet. */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Codes of up to this many bits are looked up in one step. Longer ones are rare and decoded bit by bit. */
const FAST_BITS = 9;
const FAST_MASK = (1 << FAST_BITS) - 1;

interface Huffman {
  /** For the next `FAST_BITS` bits, `symbol << 4 | length`, or 0 when the code is longer or invalid. */
  readonly fast: Uint16Array;
  /** How many codes each length has. */
  readonly counts: Uint16Array;
  /** The symbols in code order. */
  readonly symbols: Uint16Array;
}

function buildHuffman(lengths: ArrayLike<number>): Huffman {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]!]!++;
  counts[0] = 0;
  const offsets = new Uint16Array(16);
  const nextCode = new Uint16Array(16);
  for (let length = 1; length < 16; length++) {
    offsets[length] = offsets[length - 1]! + counts[length - 1]!;
    nextCode[length] = (nextCode[length - 1]! + counts[length - 1]!) << 1;
  }
  const symbols = new Uint16Array(lengths.length);
  const fast = new Uint16Array(1 << FAST_BITS);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol]!;
    if (length === 0) continue;
    symbols[offsets[length]!++] = symbol;
    const code = nextCode[length]!++;
    if (length > FAST_BITS) continue;
    // The stream holds a code from its highest bit, and the bits are read from the lowest.
    let reversed = 0;
    for (let bit = 0; bit < length; bit++) reversed |= ((code >> bit) & 1) << (length - 1 - bit);
    for (let at = reversed; at < fast.length; at += 1 << length) fast[at] = (symbol << 4) | length;
  }
  return { fast, counts, symbols };
}

/** Decodes a code longer than `FAST_BITS` from the low bits of `bits`, as `symbol << 4 | length`. */
function decodeLongCode(code: Huffman, bits: number): number {
  let value = 0;
  let first = 0;
  let index = 0;
  for (let length = 1; length < 16; length++) {
    value |= (bits >> (length - 1)) & 1;
    const count = code.counts[length]!;
    if (value - first < count) return (code.symbols[index + value - first]! << 4) | length;
    index += count;
    first = (first + count) << 1;
    value <<= 1;
  }
  throw new Error('inflate: invalid Huffman code');
}

const FIXED_LITERALS = buildHuffman(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
const FIXED_DISTANCES = buildHuffman(new Array<number>(30).fill(5));

class BitReader {
  readonly data: Uint8Array;
  position: number;
  bitBuffer = 0;
  bitCount = 0;

  constructor(data: Uint8Array, start: number) {
    this.data = data;
    this.position = start;
  }

  bits(count: number): number {
    while (this.bitCount < count) {
      if (this.position >= this.data.length) throw new Error('inflate: the data ends inside a block');
      this.bitBuffer |= this.data[this.position++]! << this.bitCount;
      this.bitCount += 8;
    }
    const value = this.bitBuffer & ((1 << count) - 1);
    this.bitBuffer >>>= count;
    this.bitCount -= count;
    return value;
  }

  /** Drops the bits left in the current byte and returns where the next byte starts. */
  alignToByte(): number {
    this.position -= this.bitCount >> 3;
    this.bitBuffer = 0;
    this.bitCount = 0;
    return this.position;
  }

  skipBytes(count: number): void {
    this.position += count;
  }

  /** Reads a symbol of the short codes that a dynamic block describes its lengths with. */
  decodeShort(code: Huffman): number {
    while (this.bitCount < FAST_BITS && this.position < this.data.length) {
      this.bitBuffer |= this.data[this.position++]! << this.bitCount;
      this.bitCount += 8;
    }
    const entry = code.fast[this.bitBuffer & FAST_MASK]!;
    if (entry === 0) throw new Error('inflate: invalid Huffman code');
    this.bits(entry & 15);
    return entry >> 4;
  }
}

/** The most a DEFLATE stream can expand: a 258-byte match costs at least two bits. */
export const MAX_EXPANSION = 1032;

class Output {
  private readonly maxLength: number;
  buffer: Uint8Array;
  length = 0;

  constructor(maxLength: number, capacity: number) {
    this.maxLength = maxLength;
    this.buffer = new Uint8Array(Math.min(maxLength, Math.max(1024, capacity)));
  }

  /** Makes room for `extra` more bytes, in a new `buffer` if the present one is too small. */
  reserve(extra: number): void {
    if (this.length + extra <= this.buffer.length) return;
    if (this.length + extra > this.maxLength) throw new Error(`inflate: the output grows past ${this.maxLength} bytes`);
    const next = new Uint8Array(Math.min(this.maxLength, Math.max(this.length + extra, this.buffer.length * 2)));
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }

  append(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  result(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

// Where `inflateSymbols` keeps its state between calls.
const POSITION = 0;
const BITS = 1;
const BIT_COUNT = 2;
const WRITTEN = 3;

/**
 * Decompresses symbols of a block into `out` until the block ends, which returns 0, or until `out` lacks the room it
 * returns for the next symbol.
 *
 * Optimized for Perry, the compiler of native builds, because this loop runs for every byte. Perry reads typed arrays
 * that come as parameters and numbers in local variables many times faster than the properties of an object. That is why
 * the steps of `BitReader` are written out here, and why the copy at the end counts from 0.
 */
function inflateSymbols(
  data: Uint8Array,
  out: Uint8Array,
  state: Int32Array,
  literals: Huffman,
  fastLiterals: Uint16Array,
  distances: Huffman,
  fastDistances: Uint16Array,
): number {
  const end = data.length;
  const room = out.length;
  let position = state[POSITION]!;
  let bits = state[BITS]!;
  /** Past the end of the data zeros follow, and this falls below 0 once they are used. */
  let bitCount = state[BIT_COUNT]!;
  let written = state[WRITTEN]!;
  for (;;) {
    state[POSITION] = position;
    state[BITS] = bits;
    state[BIT_COUNT] = bitCount;
    state[WRITTEN] = written;

    // Each of these leaves at least 17 bits, more than the longest code or extra field.
    while (bitCount <= 16 && position < end) {
      bits |= data[position++]! << bitCount;
      bitCount += 8;
    }
    let entry = fastLiterals[bits & FAST_MASK]!;
    if (entry === 0) entry = decodeLongCode(literals, bits);
    bits >>>= entry & 15;
    bitCount -= entry & 15;
    if (bitCount < 0) throw new Error('inflate: the data ends inside a block');
    const symbol = entry >> 4;
    if (symbol < 256) {
      if (written >= room) return 1;
      out[written++] = symbol;
      continue;
    }
    if (symbol === 256) {
      state[POSITION] = position;
      state[BITS] = bits;
      state[BIT_COUNT] = bitCount;
      return 0;
    }

    const lengthIndex = symbol - 257;
    if (lengthIndex >= LENGTH_BASE.length) throw new Error('inflate: invalid length symbol');
    while (bitCount <= 16 && position < end) {
      bits |= data[position++]! << bitCount;
      bitCount += 8;
    }
    const lengthBits = LENGTH_EXTRA[lengthIndex]!;
    const length = LENGTH_BASE[lengthIndex]! + (bits & ((1 << lengthBits) - 1));
    bits >>>= lengthBits;
    bitCount -= lengthBits;

    while (bitCount <= 16 && position < end) {
      bits |= data[position++]! << bitCount;
      bitCount += 8;
    }
    entry = fastDistances[bits & FAST_MASK]!;
    if (entry === 0) entry = decodeLongCode(distances, bits);
    bits >>>= entry & 15;
    bitCount -= entry & 15;
    const distanceIndex = entry >> 4;
    if (distanceIndex >= DISTANCE_BASE.length) throw new Error('inflate: invalid distance symbol');
    while (bitCount <= 16 && position < end) {
      bits |= data[position++]! << bitCount;
      bitCount += 8;
    }
    const distanceBits = DISTANCE_EXTRA[distanceIndex]!;
    const distance = DISTANCE_BASE[distanceIndex]! + (bits & ((1 << distanceBits) - 1));
    bits >>>= distanceBits;
    bitCount -= distanceBits;
    if (bitCount < 0) throw new Error('inflate: the data ends inside a block');

    if (distance > written) throw new Error('inflate: a back reference reaches before the start');
    if (written + length > room) return length;
    // Byte by byte, because a copy may overlap the bytes it produces.
    const from = written - distance;
    for (let i = 0; i < length; i++) out[written + i] = out[from + i]!;
    written += length;
  }
}

function inflateBlock(reader: BitReader, out: Output, literals: Huffman, distances: Huffman): void {
  const state = new Int32Array([reader.position, reader.bitBuffer, reader.bitCount, out.length]);
  for (;;) {
    const missing = inflateSymbols(reader.data, out.buffer, state, literals, literals.fast, distances, distances.fast);
    out.length = state[WRITTEN]!;
    if (missing === 0) break;
    out.reserve(missing);
  }
  reader.position = state[POSITION]!;
  reader.bitBuffer = state[BITS]!;
  reader.bitCount = state[BIT_COUNT]!;
}

function readDynamicCodes(reader: BitReader): [Huffman, Huffman] {
  const literalCount = reader.bits(5) + 257;
  const distanceCount = reader.bits(5) + 1;
  const codeLengthCount = reader.bits(4) + 4;
  const codeLengthLengths = new Uint8Array(19);
  for (let i = 0; i < codeLengthCount; i++) codeLengthLengths[CODE_LENGTH_ORDER[i]!] = reader.bits(3);
  const codeLengths = buildHuffman(codeLengthLengths);

  const lengths = new Uint8Array(literalCount + distanceCount);
  for (let i = 0; i < lengths.length; ) {
    const symbol = reader.decodeShort(codeLengths);
    if (symbol < 16) {
      lengths[i++] = symbol;
      continue;
    }
    let repeat: number;
    let value = 0;
    if (symbol === 16) {
      if (i === 0) throw new Error('inflate: a repeat with no length before it');
      value = lengths[i - 1]!;
      repeat = 3 + reader.bits(2);
    } else if (symbol === 17) {
      repeat = 3 + reader.bits(3);
    } else {
      repeat = 11 + reader.bits(7);
    }
    if (i + repeat > lengths.length) throw new Error('inflate: code lengths overrun their table');
    lengths.fill(value, i, i + repeat);
    i += repeat;
  }
  return [buildHuffman(lengths.subarray(0, literalCount)), buildHuffman(lengths.subarray(literalCount))];
}

/**
 * Decompresses a raw DEFLATE stream starting at `start`. The output may not grow past
 * `maxLength`; when it is known, the output is allocated at that size once.
 */
export function inflateRaw(data: Uint8Array, start = 0, maxLength = Infinity): Uint8Array {
  const reader = new BitReader(data, start);
  // No stream of this length can produce more than its expansion limit, whatever the caller expects.
  const capacity = Number.isFinite(maxLength) ? Math.min(maxLength, (data.length - start) * MAX_EXPANSION) : data.length * 4;
  const out = new Output(maxLength, capacity);
  let last = false;
  while (!last) {
    last = reader.bits(1) === 1;
    const type = reader.bits(2);
    if (type === 0) {
      const at = reader.alignToByte();
      if (at + 4 > data.length) throw new Error('inflate: the data ends inside a block header');
      const length = data[at]! | (data[at + 1]! << 8);
      const check = data[at + 2]! | (data[at + 3]! << 8);
      if ((length ^ 0xffff) !== check) throw new Error('inflate: a stored block has a corrupt length');
      if (at + 4 + length > data.length) throw new Error('inflate: the data ends inside a stored block');
      out.append(data.subarray(at + 4, at + 4 + length));
      reader.skipBytes(4 + length);
    } else if (type === 1) {
      inflateBlock(reader, out, FIXED_LITERALS, FIXED_DISTANCES);
    } else if (type === 2) {
      const [literals, distances] = readDynamicCodes(reader);
      inflateBlock(reader, out, literals, distances);
    } else {
      throw new Error('inflate: invalid block type');
    }
  }
  return out.result();
}

/**
 * Decompresses a zlib stream, at most `maxLength` bytes of it. The Adler-32 checksum at its end
 * is not checked.
 */
export function inflateZlib(data: Uint8Array, maxLength?: number): Uint8Array {
  if (data.length < 2) throw new Error('inflate: the zlib header is missing');
  const cmf = data[0]!;
  const flags = data[1]!;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flags) % 31 !== 0) throw new Error('inflate: not a zlib DEFLATE stream');
  if (flags & 0x20) throw new Error('inflate: zlib preset dictionaries are not supported');
  return inflateRaw(data, 2, maxLength);
}
