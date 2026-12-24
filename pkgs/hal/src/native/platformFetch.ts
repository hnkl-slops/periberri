/** `NetTransport.fetch` over the global `fetch` of browsers and Node. */

import {
  type RequestInfo,
  Request,
  type RequestInit,
  Response,
  type ReadableStream,
  wrapStream,
} from '@periberri/fetch';

function toPlatformStream(stream: ReadableStream<Uint8Array>): globalThis.ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  return new globalThis.ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

export async function fetchWithPlatform(input: RequestInfo, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const { method, referrer, referrerPolicy, mode, credentials, cache, redirect, integrity, keepalive, priority } = request;
  const options: globalThis.RequestInit & { duplex?: 'half' } = {
    method,
    headers: [...request.headers],
    referrer,
    referrerPolicy,
    mode,
    credentials,
    cache,
    redirect,
    integrity,
    keepalive,
    priority,
    signal: request.signal,
  };
  if (request.bodySource) {
    options.body = new Uint8Array(request.bodySource);
  } else if (request.body) {
    options.body = toPlatformStream(request.body);
    options.duplex = 'half';
  }
  const response = await globalThis.fetch(request.url, options);
  return Response.fromNetwork({
    type: response.type,
    url: response.url,
    redirected: response.redirected,
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    // Browsers and Node only give `Uint8Array`s, which the types of the DOM leave open.
    body: response.body && wrapStream<Uint8Array>(response.body as globalThis.ReadableStream<Uint8Array>),
  });
}
