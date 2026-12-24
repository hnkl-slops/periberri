/** The `Request` and `Response` classes of the Fetch Standard. */

import { type BodyContent, type FetchBodyInit, FetchMessage, extractBody } from './body.ts';
import { FetchHeaders, type FetchHeadersInit, isForbiddenMethod, isToken } from './headers.ts';
import { wrapStream } from './stream.ts';

const MODES = ['cors', 'no-cors', 'same-origin'] as const;
const CREDENTIALS = ['omit', 'same-origin', 'include'] as const;
const CACHE_MODES = ['default', 'no-store', 'reload', 'no-cache', 'force-cache', 'only-if-cached'] as const;
const REDIRECTS = ['follow', 'error', 'manual'] as const;
const PRIORITIES = ['high', 'low', 'auto'] as const;
const REFERRER_POLICIES = [
  '',
  'no-referrer',
  'no-referrer-when-downgrade',
  'same-origin',
  'origin',
  'strict-origin',
  'origin-when-cross-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
] as const;

/** Statuses whose responses have no body. */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface FetchRequestInit {
  readonly method?: string;
  readonly headers?: FetchHeaders | FetchHeadersInit;
  readonly body?: FetchBodyInit | null;
  /** A URL of the same origin, `about:client` for the default, or an empty string to send none. */
  readonly referrer?: string;
  readonly referrerPolicy?: (typeof REFERRER_POLICIES)[number];
  readonly mode?: (typeof MODES)[number];
  readonly credentials?: (typeof CREDENTIALS)[number];
  readonly cache?: (typeof CACHE_MODES)[number];
  readonly redirect?: (typeof REDIRECTS)[number];
  readonly integrity?: string;
  readonly keepalive?: boolean;
  readonly signal?: AbortSignal | null;
  /** Needed when the body is a stream. */
  readonly duplex?: 'half';
  readonly priority?: (typeof PRIORITIES)[number];
  readonly window?: null;
}

export type FetchInput = string | URL | FetchRequest;

function checkOption<T extends string>(name: string, value: T, allowed: readonly T[]): T {
  if (!allowed.includes(value)) throw new TypeError(`${value} is not a value for ${name}`);
  return value;
}

/** The address of the page. Native games have none, and need absolute URLs. */
function pageUrl(): string | undefined {
  return (globalThis as { location?: { href: string } }).location?.href;
}

function parseUrl(url: string): URL {
  const base = pageUrl();
  try {
    // Perry breaks `data:` URLs when the second argument is undefined.
    return base === undefined ? new URL(url) : new URL(url, base);
  } catch {
    throw new TypeError(`${url} is not a valid URL`);
  }
}

function normalizeMethod(method: string): string {
  if (!isToken(method) || isForbiddenMethod(method)) throw new TypeError(`${method} is not a method for a request`);
  return /^(delete|get|head|options|post|put)$/i.test(method) ? method.toUpperCase() : method;
}

function parseReferrer(referrer: string, requestUrl: string): string {
  if (referrer === '') return '';
  const url = parseUrl(referrer);
  // Without a page, a request belongs to the origin that it goes to.
  const { origin } = new URL(pageUrl() ?? requestUrl);
  return url.href === 'about:client' || url.origin !== origin ? 'about:client' : url.href;
}

export class FetchRequest extends FetchMessage {
  readonly method: string;
  readonly url: string;
  readonly headers: FetchHeaders;
  readonly destination = '';
  readonly referrer: string;
  readonly referrerPolicy: (typeof REFERRER_POLICIES)[number];
  readonly mode: (typeof MODES)[number];
  readonly credentials: (typeof CREDENTIALS)[number];
  readonly cache: (typeof CACHE_MODES)[number];
  readonly redirect: (typeof REDIRECTS)[number];
  readonly integrity: string;
  readonly keepalive: boolean;
  readonly isReloadNavigation = false;
  readonly isHistoryNavigation = false;
  readonly signal: AbortSignal;
  readonly duplex = 'half';
  /** Not a part of the standard class, which hides it. */
  readonly priority: (typeof PRIORITIES)[number];

  constructor(input: FetchInput, init: FetchRequestInit = {}) {
    super();
    const base = input instanceof FetchRequest ? input : null;
    if (base) {
      this.url = base.url;
    } else {
      const url = parseUrl(typeof input === 'string' ? input : (input as URL).href);
      if (url.username || url.password) throw new TypeError('The URL of a request cannot have a password');
      this.url = url.href;
    }
    if (init.window !== undefined && init.window !== null) throw new TypeError('window can only be null');

    const keepsReferrer = base !== null && Object.keys(init).length === 0;
    this.referrer =
      init.referrer !== undefined
        ? parseReferrer(init.referrer, this.url)
        : keepsReferrer
          ? base.referrer
          : 'about:client';
    this.referrerPolicy = checkOption(
      'referrerPolicy',
      init.referrerPolicy ?? (keepsReferrer ? base.referrerPolicy : ''),
      REFERRER_POLICIES,
    );
    this.mode = checkOption('mode', init.mode ?? base?.mode ?? 'cors', MODES);
    this.credentials = checkOption('credentials', init.credentials ?? base?.credentials ?? 'same-origin', CREDENTIALS);
    this.cache = checkOption('cache', init.cache ?? base?.cache ?? 'default', CACHE_MODES);
    if (this.cache === 'only-if-cached' && this.mode !== 'same-origin') {
      throw new TypeError('The cache mode only-if-cached needs the mode same-origin');
    }
    this.redirect = checkOption('redirect', init.redirect ?? base?.redirect ?? 'follow', REDIRECTS);
    this.integrity = init.integrity ?? base?.integrity ?? '';
    this.keepalive = init.keepalive ?? base?.keepalive ?? false;
    this.priority = checkOption('priority', init.priority ?? base?.priority ?? 'auto', PRIORITIES);
    if (init.duplex !== undefined) checkOption('duplex', init.duplex, ['half']);
    this.method = init.method === undefined ? (base?.method ?? 'GET') : normalizeMethod(init.method);
    const signal = init.signal === undefined ? base?.signal : init.signal;
    this.signal = signal ? AbortSignal.any([signal]) : new AbortController().signal;

    if (this.mode === 'no-cors' && !/^(GET|HEAD|POST)$/.test(this.method)) {
      throw new TypeError(`The mode no-cors does not allow the method ${this.method}`);
    }
    const guard = this.mode === 'no-cors' ? 'request-no-cors' : 'request';
    this.headers = FetchHeaders.withGuard(guard, init.headers ?? base?.headers);

    const hasOwnBody = init.body !== undefined && init.body !== null;
    if ((hasOwnBody || base?.content) && (this.method === 'GET' || this.method === 'HEAD')) {
      throw new TypeError(`A request with the method ${this.method} cannot have a body`);
    }
    if (hasOwnBody) {
      const { content, type } = extractBody(init.body, this.keepalive);
      if (content.source === null && init.duplex === undefined) {
        throw new TypeError("A stream as the body needs duplex: 'half'");
      }
      if (type !== null && !this.headers.has('content-type')) this.headers.append('content-type', type);
      this.content = content;
    } else if (base) {
      this.content = base.handOverContent();
    }
    if (this.content?.source === null && this.mode === 'no-cors') {
      throw new TypeError('The mode no-cors does not allow a stream as the body');
    }
  }

  clone(): FetchRequest {
    const content = this.cloneContent();
    // The method refuses a body that the constructor would take from this request.
    const copy = new FetchRequest(this.url, {
      method: this.method,
      headers: this.headers,
      referrerPolicy: this.referrerPolicy,
      mode: this.mode,
      credentials: this.credentials,
      cache: this.cache,
      redirect: this.redirect,
      integrity: this.integrity,
      keepalive: this.keepalive,
      signal: this.signal,
      priority: this.priority,
      referrer: this.referrer,
    });
    copy.content = content;
    return copy;
  }

  /** The body when it is known as a whole. For the transports, which send the stream otherwise. */
  get bodySource(): Uint8Array | null {
    return this.content?.source ?? null;
  }

  /** The content for the request that is made from this one, which has none to read after that. */
  private handOverContent(): BodyContent | null {
    this.assertUnused();
    if (!this.content) return null;
    const { stream, source } = this.content;
    const handedOver = { stream: wrapStream(stream), source };
    stream.markDisturbed();
    return handedOver;
  }
}

export interface FetchResponseInit {
  readonly status?: number;
  readonly statusText?: string;
  readonly headers?: FetchHeaders | FetchHeadersInit;
}

export type FetchResponseType = 'basic' | 'cors' | 'default' | 'error' | 'opaque' | 'opaqueredirect';

/** What a transport knows about a response. */
export interface ReceivedResponse {
  readonly type: FetchResponseType;
  readonly url: string;
  readonly redirected: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly headers: FetchHeadersInit;
  readonly body: BodyContent['stream'] | null;
}

type ResponseHead = Omit<ReceivedResponse, 'headers' | 'body'> & { readonly headers: FetchHeaders };

export class FetchResponse extends FetchMessage {
  private head: ResponseHead;

  constructor(body: FetchBodyInit | null = null, init: FetchResponseInit = {}) {
    super();
    const status = init.status ?? 200;
    const statusText = init.statusText ?? '';
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new RangeError(`${status} is not a status from 200 to 599`);
    }
    if (!/^[\t\x20-\x7e\x80-\xff]*$/.test(statusText)) throw new TypeError('The status text has a line break');
    const headers = FetchHeaders.withGuard('response', init.headers);
    if (body !== null) {
      if (NULL_BODY_STATUSES.has(status)) throw new TypeError(`A response with the status ${status} has no body`);
      const { content, type } = extractBody(body);
      if (type !== null && !headers.has('content-type')) headers.append('content-type', type);
      this.content = content;
    }
    this.head = { type: 'default', url: '', redirected: false, status, statusText, headers };
  }

  static error(): FetchResponse {
    return FetchResponse.fromNetwork({
      type: 'error',
      url: '',
      redirected: false,
      status: 0,
      statusText: '',
      headers: [],
      body: null,
    });
  }

  static redirect(url: string | URL, status = 302): FetchResponse {
    const target = parseUrl(typeof url === 'string' ? url : url.href).href;
    if (!REDIRECT_STATUSES.has(status)) throw new RangeError(`${status} is not the status of a redirect`);
    return FetchResponse.fromNetwork({
      type: 'default',
      url: '',
      redirected: false,
      status,
      statusText: '',
      headers: [['location', target]],
      body: null,
    });
  }

  static json(data: unknown, init: FetchResponseInit = {}): FetchResponse {
    const text = JSON.stringify(data);
    if (text === undefined) throw new TypeError('The value has no form in JSON');
    const headers = FetchHeaders.withGuard('response', init.headers);
    if (!headers.has('content-type')) headers.append('content-type', 'application/json');
    return new FetchResponse(text, { status: init.status, statusText: init.statusText, headers });
  }

  /** For the transports. */
  static fromNetwork(received: ReceivedResponse): FetchResponse {
    const response = new FetchResponse();
    const { type, url, redirected, status, statusText, body } = received;
    const headers = FetchHeaders.withGuard('immutable', received.headers);
    response.head = { type, url, redirected, status, statusText, headers };
    response.content = body && { stream: body, source: null };
    return response;
  }

  get type(): FetchResponseType {
    return this.head.type;
  }

  get url(): string {
    return this.head.url;
  }

  get redirected(): boolean {
    return this.head.redirected;
  }

  get status(): number {
    return this.head.status;
  }

  get ok(): boolean {
    return this.status >= 200 && this.status <= 299;
  }

  get statusText(): string {
    return this.head.statusText;
  }

  get headers(): FetchHeaders {
    return this.head.headers;
  }

  clone(): FetchResponse {
    const content = this.cloneContent();
    const copy = new FetchResponse();
    const guard = this.type === 'default' ? 'response' : 'immutable';
    copy.head = { ...this.head, headers: FetchHeaders.withGuard(guard, this.headers) };
    copy.content = content;
    return copy;
  }
}
