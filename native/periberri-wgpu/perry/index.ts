/**
 * `NativeFfiBindings` backed by this crate. Perry links the functions declared here from
 * `perry/` as listed in `package.json`; the file only works in a Perry build.
 */

import type { NativeFfiBindings } from '@periberri/hal/native';

declare function periberri_window_open(width: number, height: number, aspectRatio: number, letterboxColor: number, titleBarInset: number, title: Uint8Array): number;
declare function periberri_window_pump(waitMs: number): number;
declare function periberri_window_metrics(out: Uint8Array): void;
declare function periberri_window_set_title(title: Uint8Array): void;
declare function periberri_window_set_fullscreen(fullscreen: number): void;
declare function periberri_window_is_fullscreen(): number;
declare function periberri_window_set_title_bar(isShown: number, area: Uint8Array): void;
declare function periberri_window_title_bar(out: Uint8Array): void;
declare function periberri_window_close(): void;
declare function periberri_input_snapshot(out: Uint8Array): void;
declare function periberri_input_keys(out: Uint8Array): number;
declare function periberri_input_events(out: Uint8Array): number;
declare function periberri_input_touches(out: Uint8Array): number;
declare function periberri_input_set_pointer_lock(locked: number): void;
declare function periberri_input_set_text_input(kind: number, x: number, y: number, width: number, height: number): void;
declare function periberri_gpu_preferred_format(): number;
declare function periberri_gpu_create_buffer(size: number, usage: number): number;
declare function periberri_gpu_write_buffer(handle: number, offset: number, data: Uint8Array): void;
declare function periberri_gpu_destroy_buffer(handle: number): void;
declare function periberri_gpu_create_texture(descJson: Uint8Array): number;
declare function periberri_gpu_write_texture(handle: number, data: Uint8Array, width: number, height: number, bytesPerRow: number, mipLevel: number): void;
declare function periberri_gpu_destroy_texture(handle: number): void;
declare function periberri_gpu_create_sampler(descJson: Uint8Array): number;
declare function periberri_gpu_destroy_sampler(handle: number): void;
declare function periberri_gpu_create_shader(code: Uint8Array): number;
declare function periberri_gpu_create_bind_group_layout(descJson: Uint8Array): number;
declare function periberri_gpu_create_pipeline(descJson: Uint8Array): number;
declare function periberri_gpu_create_bind_group(descJson: Uint8Array): number;
declare function periberri_gpu_destroy_bind_group(handle: number): void;
declare function periberri_gpu_acquire(): number;
declare function periberri_gpu_submit(stream: Uint8Array): number;
declare function periberri_gpu_draw_over_window(backdrop: number): number;
declare function periberri_gpu_present(): void;
declare function periberri_gpu_resize(width: number, height: number): void;

// Perry links a declared function only at a direct call site, so each one is wrapped.
export const periberriWgpuBindings: NativeFfiBindings = {
  periberri_window_open: (width, height, aspectRatio, letterboxColor, titleBarInset, title) => periberri_window_open(width, height, aspectRatio, letterboxColor, titleBarInset, title),
  periberri_window_pump: (waitMs) => periberri_window_pump(waitMs),
  periberri_window_metrics: (out) => periberri_window_metrics(out),
  periberri_window_set_title: (title) => periberri_window_set_title(title),
  periberri_window_set_fullscreen: (fullscreen) => periberri_window_set_fullscreen(fullscreen),
  periberri_window_is_fullscreen: () => periberri_window_is_fullscreen(),
  periberri_window_set_title_bar: (isShown, area) => periberri_window_set_title_bar(isShown, area),
  periberri_window_title_bar: (out) => periberri_window_title_bar(out),
  periberri_window_close: () => periberri_window_close(),
  periberri_input_snapshot: (out) => periberri_input_snapshot(out),
  periberri_input_keys: (out) => periberri_input_keys(out),
  periberri_input_events: (out) => periberri_input_events(out),
  periberri_input_touches: (out) => periberri_input_touches(out),
  periberri_input_set_pointer_lock: (locked) => periberri_input_set_pointer_lock(locked),
  periberri_input_set_text_input: (kind, x, y, width, height) => periberri_input_set_text_input(kind, x, y, width, height),
  periberri_gpu_preferred_format: () => periberri_gpu_preferred_format(),
  periberri_gpu_create_buffer: (size, usage) => periberri_gpu_create_buffer(size, usage),
  periberri_gpu_write_buffer: (handle, offset, data) => periberri_gpu_write_buffer(handle, offset, data),
  periberri_gpu_destroy_buffer: (handle) => periberri_gpu_destroy_buffer(handle),
  periberri_gpu_create_texture: (descJson) => periberri_gpu_create_texture(descJson),
  periberri_gpu_write_texture: (handle, data, width, height, bytesPerRow, mipLevel) => periberri_gpu_write_texture(handle, data, width, height, bytesPerRow, mipLevel),
  periberri_gpu_destroy_texture: (handle) => periberri_gpu_destroy_texture(handle),
  periberri_gpu_create_sampler: (descJson) => periberri_gpu_create_sampler(descJson),
  periberri_gpu_destroy_sampler: (handle) => periberri_gpu_destroy_sampler(handle),
  periberri_gpu_create_shader: (code) => periberri_gpu_create_shader(code),
  periberri_gpu_create_bind_group_layout: (descJson) => periberri_gpu_create_bind_group_layout(descJson),
  periberri_gpu_create_pipeline: (descJson) => periberri_gpu_create_pipeline(descJson),
  periberri_gpu_create_bind_group: (descJson) => periberri_gpu_create_bind_group(descJson),
  periberri_gpu_destroy_bind_group: (handle) => periberri_gpu_destroy_bind_group(handle),
  periberri_gpu_acquire: () => periberri_gpu_acquire(),
  periberri_gpu_submit: (stream) => periberri_gpu_submit(stream),
  periberri_gpu_draw_over_window: (backdrop) => periberri_gpu_draw_over_window(backdrop),
  periberri_gpu_present: () => periberri_gpu_present(),
  periberri_gpu_resize: (width, height) => periberri_gpu_resize(width, height),
};
