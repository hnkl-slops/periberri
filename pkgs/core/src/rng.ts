/**
 * Deterministic PRNG (mulberry32). Never uses `Math.random()`.
 */

/**
 * Creates a deterministic mulberry32 generator yielding floats in `[0, 1)`.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Serializable deterministic random number generator backed by mulberry32.
 */
export class Rng {
  readonly initialSeed: number;
  private state: number;

  constructor(seed: number) {
    this.initialSeed = seed >>> 0;
    this.state = this.initialSeed;
  }

  getState(): number {
    return this.state;
  }

  setState(state: number): void {
    this.state = state >>> 0;
  }

  reset(): void {
    this.state = this.initialSeed;
  }

  /** Returns a uniform uint32 in `[0, 0xffffffff]`. */
  nextU32(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  /** Returns a uniform float in `[0, 1)`. */
  next(): number {
    return this.nextU32() / 4294967296;
  }

  /** Returns a uniform float in `[min, max)`. */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Returns a uniform integer in `[min, maxInclusive]`. */
  int(min: number, maxInclusive: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(maxInclusive);
    if (hi <= lo) return lo;
    const span = hi - lo + 1;
    return lo + (this.nextU32() % span);
  }

  /** Returns `true` with given probability in `[0, 1]`. */
  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  /** Picks one element from `items` (or `undefined` if empty). */
  pick<T>(items: readonly T[]): T | undefined {
    if (items.length === 0) return undefined;
    return items[this.nextU32() % items.length];
  }

  /** Shuffles `items` in place using Fisher-Yates. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.nextU32() % (i + 1);
      const tmp = items[i]!;
      items[i] = items[j]!;
      items[j] = tmp;
    }
    return items;
  }

  /** Derives an independent deterministic child `Rng` without perturbing callers unexpectedly. */
  fork(salt = 0x9e3779b9): Rng {
    return new Rng((this.nextU32() ^ (salt >>> 0)) >>> 0);
  }
}
