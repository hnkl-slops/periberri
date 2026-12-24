/**
 * Ping-Pong ArrayBuffer WorkerPool HAL (IN_FLIGHT = 2).
 *
 * Preallocates `IN_FLIGHT` buffers so main thread and worker exchange ownership
 * with zero per-frame allocations (compatible with Web Worker Transferables and
 * PerryTS / Rust OS thread pools).
 */

export const WORKER_IN_FLIGHT = 2;

export interface WorkerResponse {
  readonly jobId: number;
  readonly buffer: ArrayBuffer;
  readonly byteLength: number;
}

/**
 * Pure job handler receiving input bytes and writing result into `output`.
 * Returns the number of output bytes written.
 */
export type InlineWorkerHandler = (
  input: Uint8Array,
  output: Uint8Array,
  jobId: number,
) => number;

export interface WorkerPool {
  readonly inFlightLimit: number;
  readonly bufferByteLength: number;
  readonly pendingCount: number;

  /** Acquires one of the preallocated ping-pong buffers, or `null` if all `IN_FLIGHT` slots are busy. */
  acquireBuffer(): ArrayBuffer | null;
  /** Submits a job transferring ownership of `buffer`. Returns a monotonically increasing `jobId`. */
  submit(buffer: ArrayBuffer, byteLength: number): number;
  /** Drains all completed responses ready for consumption. Caller must call `releaseBuffer` when done. */
  pollResponses(): readonly WorkerResponse[];
  /** Returns a completed response's `ArrayBuffer` back to the ping-pong pool. */
  releaseBuffer(buffer: ArrayBuffer): void;
  destroy(): void;
}

/**
 * Deterministic single-thread / headless `WorkerPool` honoring the exact `IN_FLIGHT = 2`
 * ping-pong ownership protocol with zero per-frame allocations.
 */
export class InlineWorkerPool implements WorkerPool {
  readonly inFlightLimit: number;
  readonly bufferByteLength: number;

  private readonly freeBuffers: ArrayBuffer[] = [];
  private readonly outputScratch: ArrayBuffer;
  private readonly responses: WorkerResponse[] = [];
  private readonly drainedResponses: WorkerResponse[] = [];
  private readonly handler: InlineWorkerHandler;
  private nextJobId = 1;
  private inFlight = 0;

  constructor(
    handler: InlineWorkerHandler,
    bufferByteLength = 64 * 1024,
    inFlightLimit = WORKER_IN_FLIGHT,
  ) {
    this.handler = handler;
    this.bufferByteLength = bufferByteLength;
    this.inFlightLimit = inFlightLimit;
    this.outputScratch = new ArrayBuffer(bufferByteLength);
    for (let i = 0; i < inFlightLimit; i++) {
      this.freeBuffers.push(new ArrayBuffer(bufferByteLength));
    }
  }

  get pendingCount(): number {
    return this.inFlight;
  }

  acquireBuffer(): ArrayBuffer | null {
    return this.freeBuffers.pop() ?? null;
  }

  submit(buffer: ArrayBuffer, byteLength: number): number {
    if (this.inFlight >= this.inFlightLimit) {
      throw new Error(`WorkerPool IN_FLIGHT limit (${this.inFlightLimit}) exceeded`);
    }
    const jobId = this.nextJobId++;
    this.inFlight += 1;

    const inputView = new Uint8Array(buffer, 0, byteLength);
    const outView = new Uint8Array(this.outputScratch);
    const outLen = this.handler(inputView, outView, jobId);

    // Copy result back into the transferred ping-pong buffer so no new ArrayBuffer is allocated.
    const targetView = new Uint8Array(buffer);
    targetView.set(outView.subarray(0, outLen), 0);

    this.responses.push({ jobId, buffer, byteLength: outLen });
    return jobId;
  }

  pollResponses(): readonly WorkerResponse[] {
    this.drainedResponses.length = 0;
    for (let i = 0; i < this.responses.length; i++) {
      this.drainedResponses.push(this.responses[i]!);
    }
    this.responses.length = 0;
    this.inFlight -= this.drainedResponses.length;
    return this.drainedResponses;
  }

  releaseBuffer(buffer: ArrayBuffer): void {
    if (this.freeBuffers.length < this.inFlightLimit) {
      this.freeBuffers.push(buffer);
    }
  }

  destroy(): void {
    this.freeBuffers.length = 0;
    this.responses.length = 0;
    this.drainedResponses.length = 0;
    this.inFlight = 0;
  }
}
