/**
 * HTTP and WebSocket of games compiled with PerryTS, over `native/periberri-fetch`. `stageNativeProject.mjs` puts this
 * file in place of `network.ts`. The README of `periberri-fetch` says why.
 */

import {
  Request,
  Response,
  type ResponseType,
  ReadableStream,
  type ReadableStreamDefaultController,
  type ReadableStreamDefaultReader,
} from '@periberri/fetch';
import type { WebSocketReadyState } from '../index.ts';
import type { ConnectWebSocket, FetchHttp } from './index.ts';

/** How often to look for events and responses. Shorter than a frame, so that a message waits for one frame at most. */
const POLL_INTERVAL_MS = 8;

// First byte of an event, as `SocketEvent::encode` writes it.
const EVENT_OPEN = 1;
const EVENT_TEXT = 2;
const EVENT_BINARY = 3;
const EVENT_CLOSE = 4;
const EVENT_ERROR = 5;

const NORMAL_CLOSURE = 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** How much of a streamed request body may wait in Rust. The rest stays with the game. */
const UPLOAD_LIMIT = 64 * 1024;

// What `periberri_http_read` returns instead of a length.
const BODY_ENDED = 0x7fffffff;
const BODY_FAILED = 0x7ffffffe;

const NO_BYTES = new Uint8Array(0);
/** For all responses, because what arrives is copied out of it at once. */
const readBuffer = new Uint8Array(64 * 1024);

const sleep = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

/** What `Request::parse` in `native/periberri-fetch` reads. */
function encodeRequest(request: Request): Uint8Array {
  const { mode, credentials, cache, redirect } = request;
  const body = request.bodySource ? 'bytes' : request.body ? 'stream' : 'none';
  const lines = [
    request.method,
    request.url,
    [mode, credentials, cache, redirect, request.referrerPolicy || '-', body].join(' '),
    // A native game has no page whose address it could send by default.
    request.referrer === 'about:client' ? '' : request.referrer,
    request.integrity.replace(/\s+/g, ' '),
  ];
  for (const [name, value] of request.headers) lines.push(`${name}: ${value}`);
  return encoder.encode(lines.join('\n'));
}

/** Calls `write` with a buffer that is long enough, and returns the text it has written, or null when there is none. */
function readText(write: (out: Uint8Array) => number): string | null {
  let buffer = new Uint8Array(4096);
  let length = write(buffer);
  if (length > buffer.length) {
    buffer = new Uint8Array(length);
    length = write(buffer);
  }
  return length === 0 ? null : decoder.decode(buffer.subarray(0, length));
}

export const fetchHttp: FetchHttp = async (input, init, ffi) => {
  if (
    !ffi?.periberri_http_send ||
    !ffi.periberri_http_write ||
    !ffi.periberri_http_end_body ||
    !ffi.periberri_http_head ||
    !ffi.periberri_http_read ||
    !ffi.periberri_http_failure ||
    !ffi.periberri_http_close
  ) {
    throw new Error('The HTTP functions of native/periberri-fetch are not linked');
  }
  const {
    periberri_http_write: writeBody,
    periberri_http_end_body: endBody,
    periberri_http_head: readHead,
    periberri_http_read: readBody,
    periberri_http_failure: readFailure,
    periberri_http_close: closeRequest,
  } = ffi;
  const request = new Request(input, init);
  const { signal, url } = request;
  if (signal.aborted) {
    await request.body?.cancel(signal.reason);
    throw signal.reason;
  }
  const handle = ffi.periberri_http_send(encodeRequest(request), request.bodySource ?? NO_BYTES);
  if (handle === 0) throw new TypeError(`Cannot fetch ${url}: it is not a valid request`);

  let isOpen = true;
  let upload: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let responseController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stopped = Promise.withResolvers<never>();
  // The caller hears of it from the response when that has started already.
  stopped.promise.catch(() => {});

  const close = (): void => {
    if (!isOpen) return;
    isOpen = false;
    signal.removeEventListener('abort', abort);
    closeRequest(handle);
  };
  const stop = (reason: unknown): void => {
    if (!isOpen) return;
    close();
    stopped.reject(reason);
    responseController?.error(reason);
    upload?.cancel(reason).catch(() => {});
  };
  function abort(): void {
    stop(signal.reason);
  }
  signal.addEventListener('abort', abort);

  const sendStream = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> => {
    try {
      while (isOpen) {
        const { done, value } = await reader.read();
        if (!isOpen) return;
        if (done) {
          endBody(handle);
          return;
        }
        if (!(value instanceof Uint8Array)) throw new TypeError('The stream of a body has to give Uint8Arrays');
        if (value.length === 0) continue;
        let waiting = writeBody(handle, value);
        while (waiting > UPLOAD_LIMIT) {
          await sleep();
          if (!isOpen) return;
          waiting = writeBody(handle, NO_BYTES);
        }
      }
    } catch (cause) {
      const isAbort = cause instanceof DOMException && cause.name === 'AbortError';
      stop(isAbort ? cause : new TypeError(`Cannot fetch ${url}: its body failed`, { cause }));
    }
  };
  if (!request.bodySource && request.body) {
    upload = request.body.getReader();
    void sendStream(upload);
  }

  const waitForHead = async (): Promise<string> => {
    while (isOpen) {
      const head = readText((out) => readHead(handle, out));
      if (head !== null) return head;
      await sleep();
    }
    return stopped.promise;
  };
  const head = await Promise.race([waitForHead(), stopped.promise]);
  const [type, status, ...rest] = head.split('\n');
  if (type === 'error') {
    const failure = new TypeError(`Cannot fetch ${url}: ${status}`);
    stop(failure);
    throw failure;
  }
  const [statusText = '', responseUrl = '', redirected, hasBody, ...headerLines] = rest;
  let body: ReadableStream<Uint8Array> | null = null;
  if (hasBody === '1') {
    body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          responseController = controller;
        },
        async pull(controller) {
          while (isOpen) {
            const length = readBody(handle, readBuffer);
            if (length === BODY_FAILED) {
              const reason = readText((out) => readFailure(handle, out));
              stop(new TypeError(`Cannot read the response of ${url}: ${reason}`));
            } else if (length === BODY_ENDED) {
              close();
              controller.close();
            } else if (length > 0) {
              controller.enqueue(readBuffer.slice(0, length));
              return;
            } else {
              await sleep();
            }
          }
        },
        cancel: close,
      },
      { highWaterMark: 0 },
    );
  } else {
    close();
  }
  return Response.fromNetwork({
    type: type as ResponseType,
    url: responseUrl,
    redirected: redirected === '1',
    status: Number(status),
    statusText,
    headers: headerLines.map((line): [string, string] => {
      const colon = line.indexOf(': ');
      return [line.slice(0, colon), line.slice(colon + 2)];
    }),
    body,
  });
};

export const connectWebSocket: ConnectWebSocket = (url, protocols, ffi) => {
  if (!ffi?.periberri_ws_connect || !ffi.periberri_ws_next_event || !ffi.periberri_ws_send || !ffi.periberri_ws_close) {
    throw new Error('The WebSocket functions of native/periberri-fetch are not linked');
  }
  const { periberri_ws_next_event: nextEvent, periberri_ws_send: sendMessage, periberri_ws_close: closeSocket } = ffi;
  const handle = ffi.periberri_ws_connect(encoder.encode(url), encoder.encode((protocols ?? []).join(',')));
  if (handle === 0) throw new Error(`${url} is not a WebSocket address`);

  const openListeners = new Set<() => void>();
  const messageListeners = new Set<(data: Uint8Array | string) => void>();
  const closeListeners = new Set<(code: number, reason: string) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  let readyState: WebSocketReadyState = 'connecting';
  let buffer = new Uint8Array(4096);

  const dispatch = (event: Uint8Array): void => {
    const content = event.subarray(1);
    switch (event[0]) {
      case EVENT_OPEN:
        if (readyState === 'connecting') readyState = 'open';
        for (const cb of openListeners) cb();
        return;
      case EVENT_TEXT: {
        const text = decoder.decode(content);
        for (const cb of messageListeners) cb(text);
        return;
      }
      case EVENT_BINARY: {
        // `content` is a view of the buffer that the next event overwrites.
        const data = content.slice();
        for (const cb of messageListeners) cb(data);
        return;
      }
      case EVENT_CLOSE: {
        readyState = 'closed';
        const code = content[0]! | (content[1]! << 8);
        const reason = decoder.decode(content.subarray(2));
        for (const cb of closeListeners) cb(code, reason);
        return;
      }
      case EVENT_ERROR: {
        const error = new Error(`WebSocket error on ${url}: ${decoder.decode(content)}`);
        for (const cb of errorListeners) cb(error);
      }
    }
  };

  const poll = (): void => {
    // Set first, so that a listener that throws does not end the connection.
    setTimeout(() => {
      if (readyState !== 'closed') poll();
    }, POLL_INTERVAL_MS);
    let length = nextEvent(handle, buffer);
    while (length > 0) {
      if (length > buffer.length) buffer = new Uint8Array(length);
      else dispatch(buffer.subarray(0, length));
      length = nextEvent(handle, buffer);
    }
  };
  setTimeout(poll, 0);

  return {
    url,
    get readyState(): WebSocketReadyState {
      return readyState;
    },
    send(data) {
      if (readyState === 'connecting') throw new Error(`${url} is not connected yet`);
      if (typeof data === 'string') sendMessage(handle, 1, encoder.encode(data));
      else sendMessage(handle, 0, data);
    },
    onOpen(cb) {
      openListeners.add(cb);
      return () => openListeners.delete(cb);
    },
    onMessage(cb) {
      messageListeners.add(cb);
      return () => messageListeners.delete(cb);
    },
    onClose(cb) {
      closeListeners.add(cb);
      return () => closeListeners.delete(cb);
    },
    onError(cb) {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    },
    close(code = NORMAL_CLOSURE, reason = '') {
      if (readyState === 'closing' || readyState === 'closed') return;
      readyState = 'closing';
      closeSocket(handle, code, encoder.encode(reason));
    },
  };
};
