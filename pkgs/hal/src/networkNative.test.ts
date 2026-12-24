import { ReadableStream } from '@periberri/fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeFetchBindings } from './native/index.ts';
import { connectWebSocket, fetchHttp } from './native/network.native.ts';

const text = (value: string): number[] => Array.from(new TextEncoder().encode(value));

function fakeSocket() {
  const events: number[][] = [];
  const sent: Array<[isText: number, data: number[]]> = [];
  const closed: Array<[code: number, reason: string]> = [];
  const ffi: Partial<NativeFetchBindings> = {
    periberri_ws_connect: (url) => (new TextDecoder().decode(url).startsWith('ws') ? 1 : 0),
    periberri_ws_next_event: (_handle, out) => {
      const event = events[0];
      if (!event) return 0;
      if (event.length <= out.length) {
        out.set(event);
        events.shift();
      }
      return event.length;
    },
    periberri_ws_send: (_handle, isText, data) => void sent.push([isText, Array.from(data)]),
    periberri_ws_close: (_handle, code, reason) => void closed.push([code, new TextDecoder().decode(reason)]),
  };
  return { events, sent, closed, ffi };
}

describe('connectWebSocket of native games', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('hands over messages in order, also those longer than the buffer', () => {
    const { events, sent, ffi } = fakeSocket();
    const channel = connectWebSocket('ws://localhost/room', undefined, ffi);
    const received: Array<Uint8Array | string> = [];
    channel.onMessage((data) => received.push(data));
    expect(channel.readyState).toBe('connecting');
    expect(() => channel.send('early')).toThrow('not connected yet');

    const long = Array.from({ length: 5000 }, (_, i) => i % 256);
    events.push([1], [2, ...text('こんにちは')], [3, ...long], [3, 9]);
    vi.advanceTimersByTime(20);

    expect(channel.readyState).toBe('open');
    expect(received).toEqual(['こんにちは', Uint8Array.from(long), Uint8Array.of(9)]);
    channel.send('hi');
    channel.send(Uint8Array.of(1, 2));
    expect(sent).toEqual([[1, text('hi')], [0, [1, 2]]]);
  });

  it('reports the close once and then stops polling', () => {
    const { events, closed, ffi } = fakeSocket();
    const channel = connectWebSocket('ws://localhost/room', undefined, ffi);
    const log: string[] = [];
    channel.onError((error) => log.push(error.message));
    channel.onClose((code, reason) => log.push(`${code} ${reason}`));
    events.push([1]);
    vi.advanceTimersByTime(20);
    channel.close(4001, 'left');
    channel.close();
    expect(channel.readyState).toBe('closing');
    expect(closed).toEqual([[4001, 'left']]);

    events.push([5, ...text('lost')], [4, 0xa1, 0x0f, ...text('left')]);
    vi.advanceTimersByTime(20);
    expect(log).toEqual(['WebSocket error on ws://localhost/room: lost', '4001 left']);
    expect(channel.readyState).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses an address that is not a WebSocket one', () => {
    expect(() => connectWebSocket('https://localhost/', undefined, fakeSocket().ffi)).toThrow('not a WebSocket address');
  });
});

describe('fetchHttp of native games', () => {
  const ENDED = 0x7fffffff;
  const FAILED = 0x7ffffffe;

  /** `reads` are what `periberri_http_read` gives one after the other. A string is a chunk of the body. */
  function fakeHttp(head: string, reads: Array<string | number> = [], failure = '') {
    const log: string[] = [];
    const decoder = new TextDecoder();
    const write = (value: string, out: Uint8Array): number => {
      const encoded = new TextEncoder().encode(value);
      if (encoded.length <= out.length) out.set(encoded);
      return encoded.length;
    };
    const server = { head, waiting: 0 };
    const ffi: Partial<NativeFetchBindings> = {
      periberri_http_send: (requestHead, body) => {
        log.push(decoder.decode(requestHead), `body ${decoder.decode(body)}`);
        return 1;
      },
      periberri_http_write: (_handle, data) => {
        if (data.length > 0) log.push(`write ${decoder.decode(data)}`);
        return server.waiting;
      },
      periberri_http_end_body: () => void log.push('end'),
      periberri_http_head: (_handle, out) => write(server.head, out),
      periberri_http_read: (_handle, out) => {
        const next = reads.shift() ?? 0;
        return typeof next === 'string' ? write(next, out) : next;
      },
      periberri_http_failure: (_handle, out) => write(failure, out),
      periberri_http_close: () => void log.push('close'),
    };
    return { log, server, ffi };
  }

  it('sends the request and hands over the response', async () => {
    const long = 'x'.repeat(5000);
    const head = `basic\n201\nMade\nhttps://localhost/b\n1\n1\nset-cookie: a=1\nset-cookie: b=2\nx-long: ${long}\nx-latin: caf\u00e9`;
    const { log, ffi } = fakeHttp(head, ['{"ok"', 0, ':42}', ENDED]);
    const res = await fetchHttp(
      'https://localhost/a',
      { method: 'post', headers: { 'X-A': 'b' }, body: 'hi', credentials: 'include', integrity: 'sha256-a\nsha256-b' },
      ffi,
    );
    expect(log).toEqual([
      'POST\nhttps://localhost/a\ncors include default follow - bytes\n\nsha256-a sha256-b\n' +
        'content-type: text/plain;charset=UTF-8\nx-a: b',
      'body hi',
    ]);
    expect([res.type, res.status, res.statusText, res.ok, res.url, res.redirected]).toEqual([
      'basic',
      201,
      'Made',
      true,
      'https://localhost/b',
      true,
    ]);
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect([res.headers.get('X-Long'), res.headers.get('x-latin')]).toEqual([long, 'caf\u00e9']);
    expect(await res.json()).toEqual({ ok: 42 });
    expect(log.at(-1)).toBe('close');
  });

  it('rejects with a TypeError that says why the request failed', async () => {
    const { log, ffi } = fakeHttp('error\noffline');
    const failure = await fetchHttp('https://localhost/', undefined, ffi).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe('Cannot fetch https://localhost/: offline');
    expect(log.at(-1)).toBe('close');
    await expect(fetchHttp('/relative', undefined, ffi)).rejects.toBeInstanceOf(TypeError);
  });

  it('reports a response that breaks off to whoever reads it', async () => {
    const { ffi } = fakeHttp('basic\n200\nOK\nhttps://localhost/\n0\n1', ['half', FAILED], 'connection reset');
    const res = await fetchHttp('https://localhost/', undefined, ffi);
    const reader = res.body!.getReader();
    expect(await reader.read()).toEqual({ done: false, value: Uint8Array.from(text('half')) });
    await expect(reader.read()).rejects.toThrow(new TypeError('Cannot read the response of https://localhost/: connection reset'));
  });

  it('aborts before the request, before the response and while its body arrives', async () => {
    const unsent = fakeHttp('');
    await expect(fetchHttp('https://localhost/', { signal: AbortSignal.abort('no') }, unsent.ffi)).rejects.toBe('no');
    expect(unsent.log).toEqual([]);

    const waiting = fakeHttp('');
    const first = new AbortController();
    const request = fetchHttp('https://localhost/', { signal: first.signal }, waiting.ffi);
    first.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(waiting.log.at(-1)).toBe('close');

    const arriving = fakeHttp('basic\n200\nOK\nhttps://localhost/\n0\n1', ['half']);
    const second = new AbortController();
    const res = await fetchHttp('https://localhost/', { signal: second.signal }, arriving.ffi);
    const body = res.text();
    setTimeout(() => second.abort(), 10);
    await expect(body).rejects.toMatchObject({ name: 'AbortError' });
    expect(arriving.log.filter((entry) => entry === 'close')).toHaveLength(1);
  });

  it('closes the request when the game cancels the body, and when there is none', async () => {
    const { log, ffi } = fakeHttp('basic\n200\nOK\nhttps://localhost/\n0\n1');
    await (await fetchHttp('https://localhost/', undefined, ffi)).body!.cancel();
    expect(log.at(-1)).toBe('close');
    const empty = fakeHttp('basic\n204\nNo Content\nhttps://localhost/\n0\n0');
    expect((await fetchHttp('https://localhost/', undefined, empty.ffi)).body).toBeNull();
    expect(empty.log.at(-1)).toBe('close');
  });

  it('sends a stream as the server takes it', async () => {
    const { log, server, ffi } = fakeHttp('');
    server.waiting = 100_000;
    const chunks = ['one', 'two'];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(Uint8Array.from(text(chunk)));
        else controller.close();
      },
    });
    const request = fetchHttp('https://localhost/', { method: 'POST', body, duplex: 'half' }, ffi);
    await vi.waitFor(() => expect(log.at(-1)).toBe('write one'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(log.at(-1)).toBe('write one');
    server.waiting = 0;
    await vi.waitFor(() => expect(log.slice(-2)).toEqual(['write two', 'end']));
    expect(log[0]).toContain(' stream\n');
    server.head = 'basic\n204\nNo Content\nhttps://localhost/\n0\n0';
    expect((await request).status).toBe(204);
  });

  it('fails when the stream of the request body does', async () => {
    const { log, ffi } = fakeHttp('');
    const cause = new Error('disk');
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw cause;
      },
    });
    const request = fetchHttp('https://localhost/', { method: 'POST', body, duplex: 'half' }, ffi);
    await expect(request).rejects.toMatchObject({ name: 'TypeError', cause });
    expect(log.at(-1)).toBe('close');
  });
});
