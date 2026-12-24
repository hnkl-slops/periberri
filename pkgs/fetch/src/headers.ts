/** The `Headers` class of the Fetch Standard. */

export type FetchHeadersInit = Iterable<readonly [string, string]> | Readonly<Record<string, string>>;

/** Which changes a `FetchHeaders` allows, as the "headers guard" of the standard. */
export type HeadersGuard = 'none' | 'request' | 'request-no-cors' | 'response' | 'immutable';

const FORBIDDEN_REQUEST_HEADERS = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);
const METHOD_OVERRIDE_HEADERS = new Set(['x-http-method', 'x-http-method-override', 'x-method-override']);
const SAFELISTED_CONTENT_TYPES = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
]);

export const isToken = (text: string): boolean => /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(text);
export const isForbiddenMethod = (method: string): boolean => /^(connect|trace|track)$/i.test(method);

/** "Get, decode, and split" of the standard: the parts between commas that are not inside quotes. */
export function splitHeaderValue(value: string): string[] {
  const parts: string[] = [];
  let part = '';
  let isQuoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value.charAt(i);
    if (char === ',' && !isQuoted) {
      parts.push(part);
      part = '';
      continue;
    }
    part += char;
    if (char === '"') isQuoted = !isQuoted;
    else if (char === '\\' && isQuoted && i + 1 < value.length) part += value.charAt(++i);
  }
  parts.push(part);
  return parts.map((text) => text.replace(/^[\t ]+|[\t ]+$/g, ''));
}

function isForbiddenRequestHeader(name: string, value: string): boolean {
  if (FORBIDDEN_REQUEST_HEADERS.has(name) || name.startsWith('proxy-') || name.startsWith('sec-')) return true;
  return METHOD_OVERRIDE_HEADERS.has(name) && splitHeaderValue(value).some(isForbiddenMethod);
}

/** Whether a request in the mode `no-cors` may have the header. */
function isNoCorsSafelisted(name: string, value: string): boolean {
  if (value.length > 128) return false;
  const hasUnsafeByte = /[\x00-\x08\x0a-\x1f"():<>?@[\\\]{}\x7f]/.test(value);
  switch (name) {
    case 'accept':
      return !hasUnsafeByte;
    case 'accept-language':
    case 'content-language':
      return /^[0-9A-Za-z *,\-.;=]*$/.test(value);
    case 'content-type':
      return !hasUnsafeByte && SAFELISTED_CONTENT_TYPES.has(value.split(';', 1)[0]!.trim().toLowerCase());
    default:
      return false;
  }
}

export class FetchHeaders {
  private list: Array<[name: string, value: string]> = [];
  private guard: HeadersGuard = 'none';

  constructor(init?: FetchHeadersInit) {
    if (init) this.fill(init);
  }

  /** Headers that only allow what `guard` does from now on. `init` has to follow it too, unless it is `immutable`. */
  static withGuard(guard: HeadersGuard, init?: FetchHeadersInit): FetchHeaders {
    const headers = new FetchHeaders();
    if (guard !== 'immutable') headers.guard = guard;
    if (init) headers.fill(init);
    headers.guard = guard;
    return headers;
  }

  append(name: string, value: string): void {
    const normalized = this.normalize(value);
    const key = this.check(name, normalized);
    if (key === undefined) return;
    if (this.guard === 'request-no-cors') {
      const current = this.get(key);
      if (!isNoCorsSafelisted(key, current === null ? normalized : `${current}, ${normalized}`)) return;
    }
    this.list.push([key, normalized]);
  }

  delete(name: string): void {
    const key = this.check(name, '');
    if (key === undefined) return;
    if (this.guard === 'request-no-cors' && key !== 'range' && !isNoCorsSafelisted(key, '') && key !== 'content-type') {
      return;
    }
    this.list = this.list.filter(([other]) => other !== key);
  }

  get(name: string): string | null {
    const values = this.valuesOf(name);
    return values.length > 0 ? values.join(', ') : null;
  }

  getSetCookie(): string[] {
    return this.valuesOf('set-cookie');
  }

  has(name: string): boolean {
    return this.valuesOf(name).length > 0;
  }

  set(name: string, value: string): void {
    const normalized = this.normalize(value);
    const key = this.check(name, normalized);
    if (key === undefined) return;
    if (this.guard === 'request-no-cors' && !isNoCorsSafelisted(key, normalized)) return;
    const index = this.list.findIndex(([other]) => other === key);
    if (index < 0) {
      this.list.push([key, normalized]);
      return;
    }
    this.list = this.list.filter(([other], i) => other !== key || i === index);
    this.list[index] = [key, normalized];
  }

  forEach(callback: (value: string, name: string, headers: FetchHeaders) => void): void {
    for (const [name, value] of this) callback(value, name, this);
  }

  /** The headers by name. The values of one name are joined, except those of `Set-Cookie`. */
  *entries(): IterableIterator<[string, string]> {
    // Sorted again for each step, because the caller may change the headers in between.
    for (let i = 0; ; i++) {
      const entry = this.sortAndCombine()[i];
      if (!entry) return;
      yield entry;
    }
  }

  *keys(): IterableIterator<string> {
    for (const [name] of this.entries()) yield name;
  }

  *values(): IterableIterator<string> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.entries();
  }

  private fill(init: FetchHeadersInit): void {
    if (Symbol.iterator in init) {
      for (const pair of init as Iterable<readonly string[]>) {
        if (pair.length !== 2) throw new TypeError('A header needs a name and a value');
        this.append(pair[0]!, pair[1]!);
      }
      return;
    }
    for (const [name, value] of Object.entries(init)) this.append(name, value);
  }

  private valuesOf(name: string): string[] {
    if (!isToken(name)) throw new TypeError(`${name} is not a header name`);
    const key = name.toLowerCase();
    return this.list.filter(([other]) => other === key).map(([, value]) => value);
  }

  private normalize(value: string): string {
    return String(value).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
  }

  /** The name in lower case, or undefined when the guard ignores the header. */
  private check(name: string, value: string): string | undefined {
    if (!isToken(name)) throw new TypeError(`${name} is not a header name`);
    if (/[\0\n\r]|[^\x00-\xff]/.test(value)) throw new TypeError(`The value of the header ${name} has a character that is not allowed`);
    if (this.guard === 'immutable') throw new TypeError('These headers cannot be changed');
    const key = name.toLowerCase();
    if (this.guard.startsWith('request') && isForbiddenRequestHeader(key, value)) return undefined;
    if (this.guard === 'response' && (key === 'set-cookie' || key === 'set-cookie2')) return undefined;
    return key;
  }

  private sortAndCombine(): Array<[string, string]> {
    const names = [...new Set(this.list.map(([name]) => name))].sort();
    return names.flatMap((name): Array<[string, string]> => {
      const values = this.valuesOf(name);
      return name === 'set-cookie' ? values.map((value) => [name, value]) : [[name, values.join(', ')]];
    });
  }
}
