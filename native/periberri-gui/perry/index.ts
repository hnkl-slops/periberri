/**
 * `NativeGuiBindings` backed by this crate. Perry links the functions declared here from
 * `perry/` as listed in `package.json`; the file only works in a Perry build.
 */

import type { NativeGuiBindings } from '@periberri/gui';

declare function periberri_gui_layout(
  spec: Uint8Array,
  nodeCount: number,
  viewportWidth: number,
  viewportHeight: number,
  measures: Uint8Array,
  out: Uint8Array,
): number;
declare function periberri_gui_text_measure(request: Uint8Array): number;
declare function periberri_gui_text_rasterize(request: Uint8Array, info: Uint8Array): number;
declare function periberri_gui_text_bitmap(out: Uint8Array): void;
declare function periberri_gui_add_font(file: Uint8Array): number;

// Perry links a declared function only at a direct call site, so each one is wrapped.
export const periberriGuiBindings: NativeGuiBindings = {
  periberri_gui_layout: (spec, nodeCount, viewportWidth, viewportHeight, measures, out) =>
    periberri_gui_layout(spec, nodeCount, viewportWidth, viewportHeight, measures, out),
  periberri_gui_text_measure: (request) => periberri_gui_text_measure(request),
  periberri_gui_text_rasterize: (request, info) => periberri_gui_text_rasterize(request, info),
  periberri_gui_text_bitmap: (out) => periberri_gui_text_bitmap(out),
  periberri_gui_add_font: (file) => periberri_gui_add_font(file),
};
