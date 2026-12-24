/** The bodies of the Fetch Standard: `BodyInit`, the `Body` mixin, and the `Blob`, `File` and `FormData` they use. */

import { type FetchHeaders, isToken, splitHeaderValue } from './headers.ts';
import { FetchStream, type ReadableLike, wrapStream } from './stream.ts';

export type FetchBodyInit =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | URLSearchParams
  | FetchBlob
  | FetchFormData
  | ReadableLike<Uint8Array>;

export interface BodyContent {
  readonly stream: FetchStream<Uint8Array>;
  /** The whole body when it is known, so that it can be sent again after a redirect. */
  readonly source: Uint8Array | null;
}

const encoder = new TextEncoder();
// The byte order mark is removed by hand, because the decoder of Perry keeps it.
const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

/** "UTF-8 decode" of the Encoding Standard. */
export function decodeUtf8(bytes: Uint8Array): string {
  const hasMark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return decoder.decode(hasMark ? bytes.subarray(3) : bytes);
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function copyBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof Uint8Array) return data.slice();
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  return new Uint8Array(data).slice();
}

export function streamBytes(bytes: Uint8Array): FetchStream<Uint8Array> {
  return new FetchStream<Uint8Array>(
    {
      pull(controller) {
        if (bytes.length > 0) controller.enqueue(bytes.slice());
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

export type FetchBlobPart = string | ArrayBuffer | ArrayBufferView | FetchBlob;

export class FetchBlob {
  readonly type: string;
  private readonly content: Uint8Array;

  constructor(parts: Iterable<FetchBlobPart> = [], options: { readonly type?: string } = {}) {
    this.content = concatBytes(
      Array.from(parts, (part) => {
        if (part instanceof FetchBlob) return part.content;
        return typeof part === 'string' ? encoder.encode(part) : copyBytes(part);
      }),
    );
    const type = options.type ?? '';
    this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : '';
  }

  get size(): number {
    return this.content.length;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.content.slice().buffer as ArrayBuffer;
  }

  async bytes(): Promise<Uint8Array> {
    return this.content.slice();
  }

  async text(): Promise<string> {
    return decodeUtf8(this.content);
  }

  slice(start = 0, end = this.size, type = ''): FetchBlob {
    return new FetchBlob([this.content.slice(start, end)], { type });
  }

  stream(): FetchStream<Uint8Array> {
    return streamBytes(this.content);
  }

  /** The bytes themselves, for the encoders in this file. */
  peek(): Uint8Array {
    return this.content;
  }
}

export class FetchFile extends FetchBlob {
  readonly name: string;
  readonly lastModified: number;

  constructor(
    parts: Iterable<FetchBlobPart>,
    name: string,
    options: { readonly type?: string; readonly lastModified?: number } = {},
  ) {
    super(parts, options);
    this.name = name;
    this.lastModified = options.lastModified ?? Date.now();
  }
}

export type FetchFormDataValue = string | FetchFile;

function toFormDataValue(value: string | FetchBlob, fileName: string | undefined): FetchFormDataValue {
  if (!(value instanceof FetchBlob)) return String(value);
  if (value instanceof FetchFile && fileName === undefined) return value;
  const lastModified = value instanceof FetchFile ? value.lastModified : undefined;
  return new FetchFile([value], fileName ?? 'blob', { type: value.type, lastModified });
}

export class FetchFormData {
  private list: Array<[name: string, value: FetchFormDataValue]> = [];

  append(name: string, value: string | FetchBlob, fileName?: string): void {
    this.list.push([name, toFormDataValue(value, fileName)]);
  }

  delete(name: string): void {
    this.list = this.list.filter(([other]) => other !== name);
  }

  get(name: string): FetchFormDataValue | null {
    return this.getAll(name)[0] ?? null;
  }

  getAll(name: string): FetchFormDataValue[] {
    return this.list.filter(([other]) => other === name).map(([, value]) => value);
  }

  has(name: string): boolean {
    return this.list.some(([other]) => other === name);
  }

  set(name: string, value: string | FetchBlob, fileName?: string): void {
    const entry: [string, FetchFormDataValue] = [name, toFormDataValue(value, fileName)];
    const index = this.list.findIndex(([other]) => other === name);
    if (index < 0) {
      this.list.push(entry);
      return;
    }
    this.list = this.list.filter(([other], i) => other !== name || i === index);
    this.list[index] = entry;
  }

  forEach(callback: (value: FetchFormDataValue, name: string, formData: FetchFormData) => void): void {
    for (const [name, value] of this) callback(value, name, this);
  }

  *entries(): IterableIterator<[string, FetchFormDataValue]> {
    for (let i = 0; i < this.list.length; i++) yield this.list[i]!;
  }

  *keys(): IterableIterator<string> {
    for (const [name] of this.entries()) yield name;
  }

  *values(): IterableIterator<FetchFormDataValue> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): IterableIterator<[string, FetchFormDataValue]> {
    return this.entries();
  }
}

const normalizeNewlines = (text: string): string => text.replace(/\r\n|\r|\n/g, '\r\n');
const escapeName = (name: string): string =>
  name.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
const unescapeName = (name: string): string =>
  name.replace(/%0A/gi, '\n').replace(/%0D/gi, '\r').replace(/%22/g, '"');

function encodeMultipart(formData: FetchFormData, boundary: string): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const [name, value] of formData) {
    const disposition = `--${boundary}\r\nContent-Disposition: form-data; name="${escapeName(normalizeNewlines(name))}"`;
    if (typeof value === 'string') {
      chunks.push(encoder.encode(`${disposition}\r\n\r\n${normalizeNewlines(value)}\r\n`));
      continue;
    }
    const type = value.type || 'application/octet-stream';
    chunks.push(
      encoder.encode(`${disposition}; filename="${escapeName(value.name)}"\r\nContent-Type: ${type}\r\n\r\n`),
      value.peek(),
      encoder.encode('\r\n'),
    );
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  return concatBytes(chunks);
}

function indexOfBytes(bytes: Uint8Array, search: Uint8Array, from: number): number {
  for (let i = bytes.indexOf(search[0]!, from); i >= 0; i = bytes.indexOf(search[0]!, i + 1)) {
    let length = 1;
    while (length < search.length && bytes[i + length] === search[length]) length++;
    if (length === search.length) return i;
  }
  return -1;
}

function parseMultipart(bytes: Uint8Array, boundary: string): FetchFormData {
  const invalid = (): TypeError => new TypeError('The body is not valid multipart/form-data');
  const formData = new FetchFormData();
  const delimiter = encoder.encode(`\r\n--${boundary}`);
  // The first delimiter may stand at the very start, without the line break.
  const startsAtOnce = indexOfBytes(bytes.subarray(0, delimiter.length - 2), delimiter.subarray(2), 0) === 0;
  let position = startsAtOnce ? delimiter.length - 2 : indexOfBytes(bytes, delimiter, 0) + delimiter.length;
  if (!startsAtOnce && position < delimiter.length) throw invalid();
  for (;;) {
    if (bytes[position] === 0x2d && bytes[position + 1] === 0x2d) return formData;
    while (bytes[position] === 0x20 || bytes[position] === 0x09) position++;
    if (bytes[position] !== 0x0d || bytes[position + 1] !== 0x0a) throw invalid();
    const headersEnd = indexOfBytes(bytes, encoder.encode('\r\n\r\n'), position);
    const end = headersEnd < 0 ? -1 : indexOfBytes(bytes, delimiter, headersEnd + 2);
    if (end < 0) throw invalid();
    const headers = decoder.decode(bytes.subarray(position + 2, headersEnd));
    const disposition = /^content-disposition:[\t ]*form-data[\t ]*;(.*)$/im.exec(headers)?.[1];
    const name = disposition === undefined ? undefined : /(?:^|;)[\t ]*name="([^"]*)"/i.exec(disposition)?.[1];
    if (disposition === undefined || name === undefined) throw invalid();
    const fileName = /;[\t ]*filename="([^"]*)"/i.exec(`;${disposition}`)?.[1];
    // A part without content ends right at the line break of its delimiter.
    const content = bytes.subarray(Math.min(headersEnd + 4, end), end);
    if (fileName === undefined) {
      formData.append(unescapeName(name), decodeUtf8(content));
    } else {
      const type = /^content-type:[\t ]*(.*?)[\t ]*$/im.exec(headers)?.[1] ?? 'text/plain';
      formData.append(unescapeName(name), new FetchFile([content], unescapeName(fileName), { type }));
    }
    position = end + delimiter.length;
  }
}

interface MimeType {
  readonly essence: string;
  readonly parameters: ReadonlyMap<string, string>;
}

function splitParameters(text: string): string[] {
  const parts: string[] = [];
  let part = '';
  let isQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"') isQuoted = !isQuoted;
    if (char === ';' && !isQuoted) {
      parts.push(part);
      part = '';
    } else {
      part += char;
      if (char === '\\' && isQuoted && i + 1 < text.length) part += text.charAt(++i);
    }
  }
  parts.push(part);
  return parts;
}

/** "Parse a MIME type" of the MIME Sniffing Standard. */
function parseMimeType(text: string): MimeType | null {
  const [first = '', ...rest] = splitParameters(text.trim());
  const essence = first.trim().toLowerCase();
  const [type = '', subtype = '', ...more] = essence.split('/');
  if (more.length > 0 || !isToken(type) || !isToken(subtype)) return null;
  const parameters = new Map<string, string>();
  for (const parameter of rest) {
    const equals = parameter.indexOf('=');
    if (equals < 0) continue;
    const name = parameter.slice(0, equals).trimStart().toLowerCase();
    const raw = parameter.slice(equals + 1);
    const isQuoted = raw.startsWith('"');
    const value = isQuoted ? raw.replace(/^"((?:[^"\\]|\\[^])*)[^]*$/, '$1').replace(/\\([^])/g, '$1') : raw.trimEnd();
    const isValid = isToken(name) && /^[\t\x20-\x7e\x80-\xff]*$/.test(value) && (isQuoted || value !== '');
    if (isValid && !parameters.has(name)) parameters.set(name, value);
  }
  return { essence, parameters };
}

function serializeMimeType({ essence, parameters }: MimeType): string {
  const parts = Array.from(parameters, ([name, value]) =>
    isToken(value) ? `;${name}=${value}` : `;${name}="${value.replace(/(["\\])/g, '\\$1')}"`,
  );
  return essence + parts.join('');
}

/** "Extract a MIME type": the last valid one counts, with the charset of an earlier one that has the same essence. */
function extractMimeType(headers: FetchHeaders): MimeType | null {
  const header = headers.get('content-type');
  if (header === null) return null;
  let found = null as MimeType | null;
  let charset: string | undefined;
  for (const value of splitHeaderValue(header)) {
    const candidate = parseMimeType(value);
    if (!candidate || candidate.essence === '*/*') continue;
    const ownCharset = candidate.parameters.get('charset');
    if (candidate.essence !== found?.essence) charset = ownCharset;
    found =
      ownCharset === undefined && charset !== undefined
        ? { essence: candidate.essence, parameters: new Map([...candidate.parameters, ['charset', charset]]) }
        : candidate;
  }
  return found;
}

/** "Extract a body": its content, and the `Content-Type` that goes with it. */
export function extractBody(body: FetchBodyInit, keepalive = false): { content: BodyContent; type: string | null } {
  if (typeof body === 'object' && 'getReader' in body) {
    if (keepalive) throw new TypeError('A request with keepalive cannot have a stream as its body');
    if (body.locked || (body instanceof FetchStream && body.disturbed)) {
      throw new TypeError('The stream has been read already');
    }
    return { content: { stream: body instanceof FetchStream ? body : wrapStream(body), source: null }, type: null };
  }
  let source: Uint8Array;
  let type: string | null = null;
  if (body instanceof FetchBlob) {
    source = body.peek();
    type = body.type || null;
  } else if (body instanceof FetchFormData) {
    const random = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, '0')).join('');
    const boundary = `----PeriBerriFormBoundary${random}`;
    source = encodeMultipart(body, boundary);
    type = `multipart/form-data; boundary=${boundary}`;
  } else if (body instanceof URLSearchParams) {
    source = encoder.encode(body.toString());
    type = 'application/x-www-form-urlencoded;charset=UTF-8';
  } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    source = copyBytes(body);
  } else {
    source = encoder.encode(String(body));
    type = 'text/plain;charset=UTF-8';
  }
  return { content: { stream: streamBytes(source), source }, type };
}

/** How many bytes at the end begin a character that is not complete. */
function countIncompleteBytes(bytes: Uint8Array): number {
  for (let count = 1; count <= Math.min(3, bytes.length); count++) {
    const byte = bytes[bytes.length - count]!;
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 && byte < 0xf5 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc2 ? 2 : 1;
    return byte < 0xf5 && length > count ? count : 0;
  }
  return 0;
}

/** Turns bytes into text, chunk by chunk. */
function decodeStream(bytes: FetchStream<Uint8Array>): FetchStream<string> {
  const reader = bytes.getReader();
  let rest: Uint8Array = new Uint8Array(0);
  let isAtStart = true;
  return new FetchStream<string>(
    {
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read();
          const available = value ? concatBytes([rest, value]) : rest;
          // A byte order mark counts only at the start, and needs all three bytes to be known.
          if (!done && isAtStart && available.length < 3) {
            rest = available;
            continue;
          }
          const complete = available.length - (done ? 0 : countIncompleteBytes(available));
          rest = available.slice(complete);
          const part = available.subarray(0, complete);
          const text = isAtStart ? decodeUtf8(part) : decoder.decode(part);
          isAtStart = false;
          if (text) controller.enqueue(text);
          if (done) controller.close();
          if (done || text) return;
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

/** The `Body` mixin, which requests and responses share. */
export abstract class FetchMessage {
  abstract readonly headers: FetchHeaders;
  protected content: BodyContent | null = null;

  get body(): FetchStream<Uint8Array> | null {
    return this.content?.stream ?? null;
  }

  get bodyUsed(): boolean {
    return this.content?.stream.disturbed ?? false;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await this.bytes();
    const isWholeBuffer = bytes.byteLength === bytes.buffer.byteLength;
    return (isWholeBuffer ? bytes : bytes.slice()).buffer as ArrayBuffer;
  }

  async blob(): Promise<FetchBlob> {
    const mimeType = extractMimeType(this.headers);
    return new FetchBlob([await this.bytes()], { type: mimeType ? serializeMimeType(mimeType) : '' });
  }

  async bytes(): Promise<Uint8Array> {
    this.assertUnused();
    if (!this.content) return new Uint8Array(0);
    const reader = this.content.stream.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return concatBytes(chunks);
      if (!(value instanceof Uint8Array)) throw new TypeError('The stream of a body has to give Uint8Arrays');
      chunks.push(value);
    }
  }

  async formData(): Promise<FetchFormData> {
    const mimeType = extractMimeType(this.headers);
    const bytes = await this.bytes();
    const boundary = mimeType?.parameters.get('boundary');
    if (mimeType?.essence === 'multipart/form-data' && boundary) return parseMultipart(bytes, boundary);
    if (mimeType?.essence === 'application/x-www-form-urlencoded') {
      const formData = new FetchFormData();
      new URLSearchParams(decodeUtf8(bytes)).forEach((value, name) => formData.append(name, value));
      return formData;
    }
    throw new TypeError('The Content-Type is not one of form data');
  }

  async json<T = unknown>(): Promise<T> {
    return JSON.parse(await this.text()) as T;
  }

  async text(): Promise<string> {
    return decodeUtf8(await this.bytes());
  }

  textStream(): FetchStream<string> {
    this.assertUnused();
    return decodeStream(this.content?.stream ?? streamBytes(new Uint8Array(0)));
  }

  protected assertUnused(): void {
    if (this.bodyUsed || this.content?.stream.locked) throw new TypeError('The body has been read already');
  }

  /** The content for a copy of this message, which keeps its own. */
  protected cloneContent(): BodyContent | null {
    this.assertUnused();
    if (!this.content) return null;
    const { source, stream } = this.content;
    const [own, copy] = stream.tee();
    this.content = { stream: own, source };
    return { stream: copy, source };
  }
}
