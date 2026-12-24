/**
 * Grow-only `Float32Array` that holds one frame of fixed-size GPU instances and is reused every frame.
 */
export class InstanceScratch {
  private buf: Float32Array<ArrayBuffer>;
  private floats = 0;

  constructor(
    readonly instanceFloats: number,
    initialInstances = 256,
  ) {
    this.buf = new Float32Array(initialInstances * instanceFloats);
  }

  get instanceCount(): number {
    return this.floats / this.instanceFloats;
  }

  /** The written part. It stays valid until the next `alloc` or `reset`. */
  get view(): Float32Array<ArrayBuffer> {
    return this.buf.subarray(0, this.floats);
  }

  /** The whole backing array, for writing at an offset returned by `alloc`. */
  get data(): Float32Array<ArrayBuffer> {
    return this.buf;
  }

  reset(): void {
    this.floats = 0;
  }

  /** Reserves one zeroed instance and returns the float offset to write it at. */
  alloc(): number {
    const need = this.floats + this.instanceFloats;
    if (need > this.buf.length) {
      const next = new Float32Array(Math.ceil(Math.max(need, this.buf.length * 1.5)));
      next.set(this.buf.subarray(0, this.floats));
      this.buf = next;
    }
    const offset = this.floats;
    this.buf.fill(0, offset, need);
    this.floats = need;
    return offset;
  }
}
