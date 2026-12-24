/**
 * Yoga solver backed by `native/periberri-gui`. `stageNativeProject.mjs` puts this file in place of
 * `yogaSolver.ts`, whose WebAssembly build of Yoga does not run in a PerryTS program.
 */

import { requireNativeGui } from './native.ts';
import { BOX_FLOATS, NODE_FLOATS, type SolveLayout } from './yogaSpec.ts';

/** Floats per known text size: node index, width mode, offered width, width, height. */
const MEASURE_FLOATS = 5;
/** Floats per text size the native side asks for: node index, width mode, offered width. */
const MISS_FLOATS = 3;

let measures = new Float32Array(MEASURE_FLOATS * 64);

function bytes(floats: Float32Array, count: number): Uint8Array {
  return new Uint8Array(floats.buffer, floats.byteOffset, count * 4);
}

export const solveLayout: SolveLayout = (spec, viewportWidth, viewportHeight, measure, boxes, nodeCount) => {
  const native = requireNativeGui();
  const specBytes = bytes(spec, nodeCount * NODE_FLOATS);
  const out = bytes(boxes, nodeCount * BOX_FLOATS);
  let known = 0;
  // Rust cannot call the measure callback, so it reports the sizes it lacks and is run again with them.
  for (;;) {
    const missing = native.periberri_gui_layout(
      specBytes,
      nodeCount,
      viewportWidth,
      viewportHeight,
      bytes(measures, known * MEASURE_FLOATS),
      out,
    );
    if (missing === 0) return;
    if ((known + missing) * MEASURE_FLOATS > measures.length) {
      const grown = new Float32Array(Math.ceil((known + missing) * MEASURE_FLOATS * 1.5));
      grown.set(measures);
      measures = grown;
    }
    for (let i = 0; i < missing; i++) {
      const index = boxes[i * MISS_FLOATS]!;
      const widthMode = boxes[i * MISS_FLOATS + 1]!;
      const width = boxes[i * MISS_FLOATS + 2]!;
      const size = measure(index, width, widthMode);
      measures.set([index, widthMode, width, size.width, size.height], known * MEASURE_FLOATS);
      known++;
    }
  }
};
