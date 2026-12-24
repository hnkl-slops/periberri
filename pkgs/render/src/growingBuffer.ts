import type { GpuBufferHandle, GpuDevice } from '@periberri/hal';

/** A GPU buffer that is written anew each frame and replaced by a larger one when the data no longer fits. */
export class GrowingBuffer {
  private readonly gpu: GpuDevice;
  private readonly label: string;
  private readonly usage: number;
  private handle: GpuBufferHandle | null = null;
  private capacity = 0;

  constructor(gpu: GpuDevice, label: string, usage: number) {
    this.gpu = gpu;
    this.label = label;
    this.usage = usage;
  }

  /** Uploads `data` and returns the buffer, which grows by half again when it is too small. */
  upload(data: Float32Array): GpuBufferHandle {
    if (this.handle === null || this.capacity < data.byteLength) {
      this.destroy();
      // The size of a buffer is a multiple of 4.
      this.capacity = Math.ceil((data.byteLength * 1.5) / 4) * 4;
      this.handle = this.gpu.createBuffer({
        label: this.label,
        size: this.capacity,
        usage: this.usage,
      });
    }
    this.gpu.writeBuffer(this.handle, data);
    return this.handle;
  }

  destroy(): void {
    if (this.handle !== null) this.gpu.destroyBuffer(this.handle);
    this.handle = null;
  }
}
