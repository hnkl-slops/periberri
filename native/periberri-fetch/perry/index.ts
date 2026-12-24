/**
 * The network functions of `NativeFfiBindings` backed by this crate. Perry links the functions declared here from
 * `perry/` as listed in `package.json`; the file only works in a Perry build.
 */

import type { NativeFetchBindings } from '@periberri/hal/native';

declare function periberri_http_send(head: Uint8Array, body: Uint8Array): number;
declare function periberri_http_write(handle: number, data: Uint8Array): number;
declare function periberri_http_end_body(handle: number): void;
declare function periberri_http_head(handle: number, out: Uint8Array): number;
declare function periberri_http_read(handle: number, out: Uint8Array): number;
declare function periberri_http_failure(handle: number, out: Uint8Array): number;
declare function periberri_http_close(handle: number): void;
declare function periberri_ws_connect(url: Uint8Array, protocols: Uint8Array): number;
declare function periberri_ws_next_event(handle: number, out: Uint8Array): number;
declare function periberri_ws_send(handle: number, isText: number, data: Uint8Array): void;
declare function periberri_ws_close(handle: number, code: number, reason: Uint8Array): void;

// Perry links a declared function only at a direct call site, so each one is wrapped.
export const periberriFetchBindings: NativeFetchBindings = {
  periberri_http_send: (head, body) => periberri_http_send(head, body),
  periberri_http_write: (handle, data) => periberri_http_write(handle, data),
  periberri_http_end_body: (handle) => periberri_http_end_body(handle),
  periberri_http_head: (handle, out) => periberri_http_head(handle, out),
  periberri_http_read: (handle, out) => periberri_http_read(handle, out),
  periberri_http_failure: (handle, out) => periberri_http_failure(handle, out),
  periberri_http_close: (handle) => periberri_http_close(handle),
  periberri_ws_connect: (url, protocols) => periberri_ws_connect(url, protocols),
  periberri_ws_next_event: (handle, out) => periberri_ws_next_event(handle, out),
  periberri_ws_send: (handle, isText, data) => periberri_ws_send(handle, isText, data),
  periberri_ws_close: (handle, code, reason) => periberri_ws_close(handle, code, reason),
};
