import { describe, expect, it } from 'vitest';
import {
  Blob,
  File,
  FormData,
  Headers,
  Request,
  type RequestInit,
  Response,
  ReadableStream,
} from './index.ts';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

function streamOf<T>(...chunks: T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

describe('Headers', () => {
  it('joins repeated headers, except Set-Cookie', () => {
    const headers = new Headers([
      ['X-B', ' 1 '],
      ['Set-Cookie', 'a=1'],
      ['x-b', '2'],
      ['Set-Cookie', 'b=2'],
      ['Accept', 'text/plain'],
    ]);
    expect([...headers]).toEqual([
      ['accept', 'text/plain'],
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
      ['x-b', '1, 2'],
    ]);
    expect(headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    headers.set('X-B', '3');
    headers.delete('accept');
    expect([headers.get('x-b'), headers.has('Accept'), headers.get('accept')]).toEqual(['3', false, null]);
  });

  it('refuses names and values that would break the message', () => {
    const headers = new Headers();
    expect(() => headers.append('a b', '1')).toThrow(TypeError);
    expect(() => headers.append('a', '1\r\nb: 2')).toThrow(TypeError);
    expect(() => headers.append('a', '\u3042')).toThrow(TypeError);
    expect(() => new Headers([['a']] as unknown as Array<[string, string]>)).toThrow(TypeError);
  });

  it('leaves out what a request may not set', () => {
    const forbidden = { Host: 'a', Cookie: 'a=1', 'Sec-Fetch-Mode': 'cors', 'X-HTTP-Method': 'GET, trace' };
    const request = new Request('https://a.test/', { headers: { ...forbidden, 'X-HTTP-Method-Override': 'PATCH' } });
    expect([...request.headers.keys()]).toEqual(['x-http-method-override']);
    const noCors = new Request('https://a.test/', {
      mode: 'no-cors',
      headers: { 'X-A': '1', Accept: 'a/b', 'Content-Type': 'application/json' },
    });
    expect([...noCors.headers.keys()]).toEqual(['accept']);
    expect(() => Response.error().headers.append('a', 'b')).toThrow(TypeError);
  });
});

describe('Request', () => {
  it('has the defaults of the standard', () => {
    const { method, url, mode, credentials, cache, redirect, referrer, referrerPolicy, integrity, keepalive, duplex, body } =
      new Request('https://a.test/x y');
    expect([method, url, mode, credentials, cache, redirect]).toEqual([
      'GET',
      'https://a.test/x%20y',
      'cors',
      'same-origin',
      'default',
      'follow',
    ]);
    expect([referrer, referrerPolicy, integrity, keepalive, duplex, body]).toEqual(['about:client', '', '', false, 'half', null]);
  });

  it.each<[string, RequestInit]>([
    ['relative', {}],
    ['https://user:secret@a.test/', {}],
    ['https://a.test/', { method: 'TRACE' }],
    ['https://a.test/', { method: 'a b' }],
    ['https://a.test/', { body: 'x' }],
    ['https://a.test/', { cache: 'only-if-cached' }],
    ['https://a.test/', { mode: 'navigate' as 'cors' }],
    ['https://a.test/', { mode: 'no-cors', method: 'PUT' }],
    ['https://a.test/', { method: 'POST', body: streamOf(bytes(1)) }],
    ['https://a.test/', { method: 'POST', body: streamOf(bytes(1)), duplex: 'half', keepalive: true }],
  ])('refuses %s with %o', (url, init) => {
    expect(() => new Request(url, init)).toThrow(TypeError);
  });

  it('takes over another request together with its body', async () => {
    const first = new Request('https://a.test/', { method: 'put', body: 'hello', headers: { 'X-A': '1' } });
    expect(first.method).toBe('PUT');
    const copy = first.clone();
    const second = new Request(first, { headers: { 'X-B': '2' } });
    expect([second.method, second.headers.has('x-a'), second.headers.get('x-b')]).toEqual(['PUT', false, '2']);
    expect([first.bodyUsed, second.bodyUsed, copy.bodyUsed]).toEqual([true, false, false]);
    expect([await second.text(), await copy.text()]).toEqual(['hello', 'hello']);
    await expect(first.text()).rejects.toThrow(TypeError);
    expect(() => new Request(first)).toThrow(TypeError);
  });

  it('aborts with the signal of the request it was made from', () => {
    const controller = new AbortController();
    const request = new Request(new Request('https://a.test/', { signal: controller.signal }));
    controller.abort('later');
    expect([request.signal.aborted, request.signal.reason, request.clone().signal.aborted]).toEqual([true, 'later', true]);
  });

  it('keeps a referrer of the same origin only', () => {
    const referrer = (value: string): string => new Request('https://a.test/', { referrer: value }).referrer;
    expect([referrer(''), referrer('https://a.test/p'), referrer('https://b.test/p')]).toEqual([
      '',
      'https://a.test/p',
      'about:client',
    ]);
  });
});

describe('Response', () => {
  it('checks its status and has the type of its body', async () => {
    const response = new Response(new URLSearchParams({ a: '1 2' }), { status: 201, statusText: 'Made' });
    expect([response.type, response.status, response.ok, response.statusText]).toEqual(['default', 201, true, 'Made']);
    expect(response.headers.get('content-type')).toBe('application/x-www-form-urlencoded;charset=UTF-8');
    expect((await response.formData()).get('a')).toBe('1 2');
    expect(() => new Response(null, { status: 101 })).toThrow(RangeError);
    expect(() => new Response('', { status: 204 })).toThrow(TypeError);
    expect(() => new Response(null, { statusText: 'a\nb' })).toThrow(TypeError);
  });

  it('makes errors, redirects and JSON', async () => {
    expect([Response.error().type, Response.error().status]).toEqual(['error', 0]);
    const redirect = Response.redirect('https://a.test/b', 307);
    expect([redirect.status, redirect.headers.get('location')]).toEqual([307, 'https://a.test/b']);
    expect(() => Response.redirect('https://a.test/', 200)).toThrow(RangeError);
    const json = Response.json({ a: 1 }, { status: 202 });
    expect([json.status, json.headers.get('content-type'), await json.json()]).toEqual([202, 'application/json', { a: 1 }]);
    expect(() => Response.json(undefined)).toThrow(TypeError);
  });

  it('can be cloned until it is read', async () => {
    const response = new Response(streamOf(encode('one '), encode('two')));
    const copy = response.clone();
    expect(await response.text()).toBe('one two');
    expect(() => response.clone()).toThrow(TypeError);
    expect(await copy.text()).toBe('one two');
  });
});

describe('the body of a message', () => {
  it('reads as text without the byte order mark, and as a blob with its type', async () => {
    expect(await new Response(bytes(0xef, 0xbb, 0xbf, 0x61, 0xff)).text()).toBe('a\ufffd');
    const blob = await new Response('hi', { headers: { 'Content-Type': 'Text/HTML; Charset="utf-8"' } }).blob();
    expect([blob.type, blob.size, await blob.slice(1).text()]).toEqual(['text/html;charset=utf-8', 2, 'i']);
    await expect(new Response('{').json()).rejects.toThrow(SyntaxError);
    await expect(new Response('{').formData()).rejects.toThrow(TypeError);
  });

  it('streams text without breaking characters', async () => {
    const all = encode('\ufeffaあ😀');
    const chunks = Array.from(all, (byte) => bytes(byte));
    const received: string[] = [];
    for await (const part of new Response(streamOf(...chunks, bytes(0xe3))).textStream()) received.push(part);
    expect(received).toEqual(['a', 'あ', '😀', '\ufffd']);
  });

  it('carries form data with files through multipart', async () => {
    const form = new FormData();
    form.append('na"me\n', 'line\nbreak');
    form.append('file', new File([bytes(0, 13, 10, 45, 45)], 'a"b.bin', { type: 'image/png' }));
    form.append('blob', new Blob(['']));
    form.append('empty', '');
    const request = new Request('https://a.test/', { method: 'POST', body: form });
    expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
    const parsed = await request.formData();
    expect([...parsed.keys()]).toEqual(['na"me\r\n', 'file', 'blob', 'empty']);
    expect([parsed.get('na"me\r\n'), parsed.get('empty')]).toEqual(['line\r\nbreak', '']);
    const file = parsed.get('file') as File;
    expect([file.name, file.type, await file.bytes()]).toEqual(['a"b.bin', 'image/png', bytes(0, 13, 10, 45, 45)]);
    const blob = parsed.get('blob') as File;
    expect([blob.name, blob.type, blob.size]).toEqual(['blob', 'application/octet-stream', 0]);
  });

  it('writes and reads the same multipart as Node', async () => {
    const own = new FormData();
    own.append('a', 'あ');
    own.append('f', new File(['x'], 'f.txt', { type: 'text/plain' }));
    const sent = new Request('https://a.test/', { method: 'POST', body: own });
    const headers = { 'Content-Type': sent.headers.get('content-type')! };
    const byNode = await new globalThis.Response(new Uint8Array(await sent.bytes()), { headers }).formData();
    expect([byNode.get('a'), (byNode.get('f') as globalThis.File).name]).toEqual(['あ', 'f.txt']);

    const platform = new globalThis.Response(byNode);
    const init = { headers: { 'Content-Type': platform.headers.get('content-type')! } };
    const back = await new Response(await platform.arrayBuffer(), init).formData();
    expect([back.get('a'), await (back.get('f') as File).text()]).toEqual(['あ', 'x']);
  });
});

describe('ReadableStream', () => {
  it('pulls no more than is asked for, and passes on a cancel', async () => {
    let pulls = 0;
    const canceled: unknown[] = [];
    const stream = new ReadableStream<number>(
      { pull: (controller) => controller.enqueue(pulls++), cancel: (reason) => void canceled.push(reason) },
      { highWaterMark: 0 },
    );
    const reader = stream.getReader();
    expect([stream.locked, pulls]).toEqual([true, 0]);
    expect([await reader.read(), await reader.read(), pulls]).toEqual([{ done: false, value: 0 }, { done: false, value: 1 }, 2]);
    await expect(stream.cancel()).rejects.toThrow(TypeError);
    await reader.cancel('enough');
    expect([canceled, await reader.read()]).toEqual([['enough'], { done: true, value: undefined }]);
    await reader.closed;
    reader.releaseLock();
    await expect(reader.read()).rejects.toThrow(TypeError);
  });

  it('cancels when a loop ends early, and gives both branches of a tee everything', async () => {
    const canceled: unknown[] = [];
    const endless = new ReadableStream<number>({
      pull: (controller) => controller.enqueue(1),
      cancel: () => void canceled.push('canceled'),
    });
    for await (const value of endless) if (value) break;
    expect([canceled, endless.locked]).toEqual([['canceled'], false]);

    const [left, right] = streamOf(bytes(1), bytes(2)).tee();
    const collect = (stream: ReadableStream<Uint8Array>): Promise<Uint8Array> => new Response(stream).bytes();
    expect(await Promise.all([collect(left), collect(right)])).toEqual([bytes(1, 2), bytes(1, 2)]);

    const failing = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error('broken')) }).tee();
    await expect(collect(failing[0])).rejects.toThrow('broken');
    await expect(collect(failing[1])).rejects.toThrow('broken');
  });
});
