/** The part of `ReadableStream` in the Streams Standard that request and response bodies need. */

export type StreamResult<T> = { done: false; value: T } | { done: true; value: undefined };

export interface FetchStreamController<T> {
  enqueue(chunk: T): void;
  close(): void;
  error(reason: unknown): void;
}

export interface FetchStreamSource<T> {
  start?(controller: FetchStreamController<T>): void | Promise<void>;
  /** Called when the stream has less than it should hold. Not called again before the promise resolves. */
  pull?(controller: FetchStreamController<T>): void | Promise<void>;
  cancel?(reason: unknown): void | Promise<void>;
}

/** What `FetchStream` and the `ReadableStream` of browsers have in common. */
export interface ReadableLike<T> {
  readonly locked: boolean;
  getReader(): {
    read(): Promise<{ done: boolean; value?: T | undefined }>;
    cancel(reason?: unknown): Promise<void>;
  };
}

interface PendingRead<T> {
  resolve(result: StreamResult<T>): void;
  reject(reason: unknown): void;
}

export class FetchStreamReader<T> {
  readonly closed: Promise<void>;
  private stream: FetchStream<T> | null;
  private settleClosed: { resolve(): void; reject(reason: unknown): void };

  /** Call `getReader` of the stream instead. */
  constructor(stream: FetchStream<T>) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.stream = stream;
    this.closed = promise;
    this.settleClosed = { resolve, reject };
    // A reader that nobody asks about `closed` must not report an unhandled rejection.
    promise.catch(() => {});
  }

  read(): Promise<StreamResult<T>> {
    if (!this.stream) return Promise.reject(new TypeError('The reader has released its stream'));
    return this.stream.readChunk();
  }

  cancel(reason?: unknown): Promise<void> {
    if (!this.stream) return Promise.reject(new TypeError('The reader has released its stream'));
    return this.stream.cancelSource(reason);
  }

  releaseLock(): void {
    const stream = this.stream;
    this.stream = null;
    stream?.release(new TypeError('The reader has released its stream'));
    this.settleClosed.reject(new TypeError('The reader has released its stream'));
  }

  /** For the stream, when it ends. */
  settle(failure: { reason: unknown } | null): void {
    if (failure) this.settleClosed.reject(failure.reason);
    else this.settleClosed.resolve();
  }
}

export class FetchStream<T = Uint8Array> implements ReadableLike<T> {
  private readonly source: FetchStreamSource<T>;
  private readonly highWaterMark: number;
  private readonly controller: FetchStreamController<T>;
  private reader: FetchStreamReader<T> | null = null;
  private queue: T[] = [];
  private pendingReads: Array<PendingRead<T>> = [];
  private failure: { reason: unknown } | null = null;
  private isClosing = false;
  private isClosed = false;
  /** Also true until `start` has finished. */
  private isPulling = true;
  private isDisturbed = false;

  constructor(source: FetchStreamSource<T> = {}, strategy: { readonly highWaterMark?: number } = {}) {
    this.source = source;
    this.highWaterMark = strategy.highWaterMark ?? 1;
    this.controller = {
      enqueue: (chunk) => this.enqueue(chunk),
      close: () => this.close(),
      error: (reason) => this.fail(reason),
    };
    const started = source.start?.(this.controller);
    Promise.resolve(started).then(
      () => {
        this.isPulling = false;
        this.pullIfNeeded();
      },
      (reason: unknown) => this.fail(reason),
    );
  }

  get locked(): boolean {
    return this.reader !== null;
  }

  /** Whether something has read from the stream or canceled it. */
  get disturbed(): boolean {
    return this.isDisturbed;
  }

  /** For a body whose content went to another message without being read. */
  markDisturbed(): void {
    this.isDisturbed = true;
  }

  getReader(): FetchStreamReader<T> {
    if (this.reader) throw new TypeError('The stream already has a reader');
    const reader = new FetchStreamReader<T>(this);
    this.reader = reader;
    if (this.isClosed || this.failure) reader.settle(this.failure);
    return reader;
  }

  cancel(reason?: unknown): Promise<void> {
    if (this.reader) return Promise.reject(new TypeError('The stream has a reader, which has to cancel it'));
    return this.cancelSource(reason);
  }

  /** Two streams with the same chunks. Bytes are copied, so that a change to one does not reach the other. */
  tee(): [FetchStream<T>, FetchStream<T>] {
    const reader = this.getReader();
    const canceled: [boolean, boolean] = [false, false];
    const controllers: Array<FetchStreamController<T>> = [];
    const finished = Promise.withResolvers<void>();
    let reading: Promise<void> | null = null;

    const readNext = async (): Promise<void> => {
      try {
        const result = await reader.read();
        reading = null;
        controllers.forEach((controller, index) => {
          if (canceled[index]) return;
          if (result.done) controller.close();
          else controller.enqueue(index === 1 && result.value instanceof Uint8Array ? (result.value.slice() as T) : result.value);
        });
        if (result.done) finished.resolve();
      } catch (error) {
        controllers.forEach((controller, index) => {
          if (!canceled[index]) controller.error(error);
        });
        finished.resolve();
      }
    };
    const branch = (index: 0 | 1): FetchStream<T> =>
      new FetchStream<T>(
        {
          start: (controller) => void controllers.push(controller),
          pull: () => (reading ??= readNext()),
          cancel: async (reason) => {
            canceled[index] = true;
            if (canceled[0] && canceled[1]) {
              await reader.cancel(reason);
              finished.resolve();
            }
            await finished.promise;
          },
        },
        { highWaterMark: 0 },
      );
    return [branch(0), branch(1)];
  }

  /** Reads to the end. Leaving the loop early cancels the stream, unless `preventCancel` is true. */
  async *values(options: { readonly preventCancel?: boolean } = {}): AsyncGenerator<T, void, undefined> {
    const reader = this.getReader();
    let isFinished = false;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) {
          isFinished = true;
          return;
        }
        yield result.value;
      }
    } catch (error) {
      isFinished = true;
      throw error;
    } finally {
      if (!isFinished && !options.preventCancel) await reader.cancel();
      reader.releaseLock();
    }
  }

  [Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    return this.values();
  }

  /** For the reader. */
  readChunk(): Promise<StreamResult<T>> {
    this.isDisturbed = true;
    if (this.queue.length > 0) {
      const value = this.queue.shift() as T;
      if (this.queue.length === 0 && this.isClosing) this.finishClosing();
      else this.pullIfNeeded();
      return Promise.resolve({ done: false, value });
    }
    if (this.failure) return Promise.reject(this.failure.reason);
    if (this.isClosed) return Promise.resolve({ done: true, value: undefined });
    const { promise, resolve, reject } = Promise.withResolvers<StreamResult<T>>();
    this.pendingReads.push({ resolve, reject });
    this.pullIfNeeded();
    return promise;
  }

  /** For the reader. */
  release(reason: unknown): void {
    this.reader = null;
    const reads = this.pendingReads;
    this.pendingReads = [];
    for (const read of reads) read.reject(reason);
  }

  /** `cancel` without the check for a reader, which is the one that calls it. */
  async cancelSource(reason: unknown): Promise<void> {
    this.isDisturbed = true;
    if (this.failure) throw this.failure.reason;
    if (this.isClosed) return;
    this.queue = [];
    this.finishClosing();
    await this.source.cancel?.(reason);
  }

  private enqueue(chunk: T): void {
    if (this.isClosing || this.isClosed || this.failure) throw new TypeError('The stream has ended');
    const read = this.pendingReads.shift();
    if (read) read.resolve({ done: false, value: chunk });
    else this.queue.push(chunk);
    this.pullIfNeeded();
  }

  private close(): void {
    if (this.isClosing || this.isClosed || this.failure) throw new TypeError('The stream has ended');
    this.isClosing = true;
    if (this.queue.length === 0) this.finishClosing();
  }

  private finishClosing(): void {
    this.isClosed = true;
    const reads = this.pendingReads;
    this.pendingReads = [];
    for (const read of reads) read.resolve({ done: true, value: undefined });
    this.reader?.settle(null);
  }

  private fail(reason: unknown): void {
    if (this.isClosed || this.failure) return;
    this.failure = { reason };
    this.queue = [];
    this.reader?.settle(this.failure);
    const reads = this.pendingReads;
    this.pendingReads = [];
    for (const read of reads) read.reject(reason);
  }

  private pullIfNeeded(): void {
    if (this.isPulling || this.isClosing || this.isClosed || this.failure || !this.source.pull) return;
    if (this.pendingReads.length === 0 && this.queue.length >= this.highWaterMark) return;
    this.isPulling = true;
    this.pull().then(
      () => {
        this.isPulling = false;
        this.pullIfNeeded();
      },
      (reason: unknown) => this.fail(reason),
    );
  }

  private async pull(): Promise<void> {
    await this.source.pull?.(this.controller);
  }
}

/** A stream with the chunks of another one, which is locked from now on. */
export function wrapStream<T>(stream: ReadableLike<T>): FetchStream<T> {
  const reader = stream.getReader();
  return new FetchStream<T>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value as T);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}
