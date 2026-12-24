/**
 * SceneArena: slab `ArrayBuffer` page allocator for `'scene'` and `'ephemeral'` SoA columns.
 *
 * Rewinds its bump pointer to 0 on scene unload so subsequent scenes reuse physical pages
 * with zero `ArrayBuffer` GC churn, while trimming oversized or excess pages beyond `retainPages`.
 */

export interface SceneArenaOptions {
  /** Byte size of each standard slab page. Default 256 KiB. */
  readonly pageSize?: number;
  /** Maximum number of standard pages retained across `reset()`. Default 4. */
  readonly retainPages?: number;
}

const DEFAULT_PAGE_SIZE = 256 * 1024;
const DEFAULT_RETAIN_PAGES = 4;

function alignUp(offset: number, align: number): number {
  const mask = align - 1;
  return (offset + mask) & ~mask;
}

export class SceneArena {
  readonly pageSize: number;
  readonly retainPages: number;

  private readonly pages: ArrayBuffer[] = [];
  private readonly oversizedPages: ArrayBuffer[] = [];
  private currentPageIndex = 0;
  private offset = 0;
  private _usedBytes = 0;
  private _highWaterBytes = 0;
  private _pageAllocationCount = 0;

  constructor(options?: SceneArenaOptions) {
    this.pageSize = Math.max(4096, alignUp(options?.pageSize ?? DEFAULT_PAGE_SIZE, 8));
    this.retainPages = Math.max(1, options?.retainPages ?? DEFAULT_RETAIN_PAGES);
  }

  get pageCount(): number {
    return this.pages.length + this.oversizedPages.length;
  }

  get retainedPageCount(): number {
    return this.pages.length;
  }

  get usedBytes(): number {
    return this._usedBytes;
  }

  get highWaterBytes(): number {
    return this._highWaterBytes;
  }

  /** Total number of `new ArrayBuffer(...)` allocations performed across the arena's lifetime. */
  get pageAllocationCount(): number {
    return this._pageAllocationCount;
  }

  private allocSlice(byteLength: number, alignment: number): { buffer: ArrayBuffer; byteOffset: number } {
    if (byteLength <= 0) {
      if (this.pages.length === 0) {
        this.pages.push(new ArrayBuffer(this.pageSize));
        this._pageAllocationCount += 1;
      }
      return { buffer: this.pages[0]!, byteOffset: 0 };
    }

    // Oversized allocation larger than a single slab page gets a dedicated transient page
    // that will be reclaimed on `reset()`.
    if (byteLength > this.pageSize) {
      const buf = new ArrayBuffer(byteLength);
      this.oversizedPages.push(buf);
      this._pageAllocationCount += 1;
      this._usedBytes += byteLength;
      if (this._usedBytes > this._highWaterBytes) {
        this._highWaterBytes = this._usedBytes;
      }
      return { buffer: buf, byteOffset: 0 };
    }

    if (this.pages.length === 0) {
      this.pages.push(new ArrayBuffer(this.pageSize));
      this._pageAllocationCount += 1;
    }

    let aligned = alignUp(this.offset, alignment);
    if (aligned + byteLength > this.pageSize) {
      this.currentPageIndex += 1;
      this.offset = 0;
      aligned = 0;
      if (this.currentPageIndex >= this.pages.length) {
        this.pages.push(new ArrayBuffer(this.pageSize));
        this._pageAllocationCount += 1;
      }
    }

    const buffer = this.pages[this.currentPageIndex]!;
    this.offset = aligned + byteLength;
    this._usedBytes += byteLength;
    if (this._usedBytes > this._highWaterBytes) {
      this._highWaterBytes = this._usedBytes;
    }
    return { buffer, byteOffset: aligned };
  }

  allocF32(length: number): Float32Array {
    const slice = this.allocSlice(length * 4, 4);
    const out = new Float32Array(slice.buffer, slice.byteOffset, length);
    out.fill(0);
    return out;
  }

  allocF64(length: number): Float64Array {
    const slice = this.allocSlice(length * 8, 8);
    const out = new Float64Array(slice.buffer, slice.byteOffset, length);
    out.fill(0);
    return out;
  }

  allocI32(length: number): Int32Array {
    const slice = this.allocSlice(length * 4, 4);
    const out = new Int32Array(slice.buffer, slice.byteOffset, length);
    out.fill(0);
    return out;
  }

  allocU32(length: number): Uint32Array {
    const slice = this.allocSlice(length * 4, 4);
    const out = new Uint32Array(slice.buffer, slice.byteOffset, length);
    out.fill(0);
    return out;
  }

  allocU8(length: number): Uint8Array {
    const slice = this.allocSlice(length, 1);
    const out = new Uint8Array(slice.buffer, slice.byteOffset, length);
    out.fill(0);
    return out;
  }

  /**
   * Rewinds the arena bump pointer to 0 in O(1) so retained pages are reused immediately
   * with zero GC churn. Drops oversized transient pages and trims excess standard pages
   * above `retainPages`.
   */
  reset(): void {
    this.currentPageIndex = 0;
    this.offset = 0;
    this._usedBytes = 0;
    this.oversizedPages.length = 0;
    if (this.pages.length > this.retainPages) {
      this.pages.length = this.retainPages;
    }
  }
}
