/** HTTP and WebSocket of `@periberri/hal/native` under Node, over the global `fetch` and `WebSocket`. */

import type { WebSocketReadyState } from '../index.ts';
import type { ConnectWebSocket, FetchHttp } from './index.ts';
import { fetchWithPlatform } from './platformFetch.ts';

export const fetchHttp: FetchHttp = fetchWithPlatform;

export const connectWebSocket: ConnectWebSocket = (url, protocols) => {
  const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const openListeners = new Set<() => void>();
  const messageListeners = new Set<(data: Uint8Array | string) => void>();
  const closeListeners = new Set<(code: number, reason: string) => void>();
  const errorListeners = new Set<(error: Error) => void>();

  ws.onopen = () => {
    for (const cb of openListeners) cb();
  };
  ws.onmessage = (ev: MessageEvent) => {
    const payload = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : String(ev.data);
    for (const cb of messageListeners) cb(payload);
  };
  ws.onclose = (ev: CloseEvent) => {
    for (const cb of closeListeners) cb(ev.code, ev.reason);
  };
  ws.onerror = () => {
    const err = new Error(`Native WebSocket error on ${url}`);
    for (const cb of errorListeners) cb(err);
  };

  return {
    url,
    get readyState(): WebSocketReadyState {
      switch (ws.readyState) {
        case WebSocket.CONNECTING:
          return 'connecting';
        case WebSocket.OPEN:
          return 'open';
        case WebSocket.CLOSING:
          return 'closing';
        default:
          return 'closed';
      }
    },
    send(data: Uint8Array | string): void {
      ws.send(typeof data === 'string' ? data : new Uint8Array(data).buffer);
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
    close(code, reason) {
      ws.close(code, reason);
    },
  };
};
