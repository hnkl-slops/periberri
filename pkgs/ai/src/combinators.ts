/**
 * Decision combinators:
 * - `scoreBest`: utility selector with sticky hysteresis bonus
 * - `fsm`: debounced & timeout-aware finite state machine with `onInterrupt`
 * - `priority`: first-matching tactic selector with pluggable `Objective` interface
 */

// ---------------------------------------------------------------------------
// Utility Selector (`scoreBest`)
// ---------------------------------------------------------------------------

export interface ScoreBestOptions<T, Id = string | number> {
  /** Currently active/locked candidate ID to receive `stickyBonus`. */
  readonly currentId?: Id | null;
  /** Extracts candidate identity for sticky hysteresis comparison. */
  readonly getId?: (item: T) => Id;
  /** Additive bonus applied to the candidate matching `currentId`. Default `0`. */
  readonly stickyBonus?: number;
  /** Minimum acceptable total score (strictly lower scores are rejected). Default `-Infinity`. */
  readonly minScore?: number;
}

export interface ScoredPick<T> {
  readonly item: T;
  /** Final score including `stickyBonus` if applied. */
  readonly score: number;
  /** Raw score returned by `scorer` before hysteresis. */
  readonly rawScore: number;
  readonly stickyApplied: boolean;
}

/**
 * Selects the highest-scoring candidate from `candidates`, applying an optional
 * hysteresis (`stickyBonus`) to the currently active candidate (`currentId`) to
 * eliminate target thrashing.
 */
export function scoreBest<T, Id = string | number>(
  candidates: readonly T[],
  scorer: (item: T, index: number) => number,
  options?: ScoreBestOptions<T, Id>,
): ScoredPick<T> | undefined {
  if (candidates.length === 0) return undefined;

  const currentId = options?.currentId;
  const getId = options?.getId;
  const stickyBonus = options?.stickyBonus ?? 0;
  const minScore = options?.minScore ?? -Infinity;

  let bestItem: T | undefined;
  let bestScore = -Infinity;
  let bestRaw = -Infinity;
  let bestSticky = false;

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i]!;
    const raw = scorer(item, i);
    if (!Number.isFinite(raw)) continue;

    const isSticky =
      currentId !== undefined &&
      currentId !== null &&
      getId !== undefined &&
      getId(item) === currentId;
    const total = isSticky ? raw + stickyBonus : raw;
    if (total < minScore) continue;

    if (bestItem === undefined || total > bestScore) {
      bestItem = item;
      bestScore = total;
      bestRaw = raw;
      bestSticky = isSticky;
    }
  }

  if (bestItem === undefined) return undefined;
  return {
    item: bestItem,
    score: bestScore,
    rawScore: bestRaw,
    stickyApplied: bestSticky,
  };
}

// ---------------------------------------------------------------------------
// Debounced & Timeout-Aware FSM (`fsm`)
// ---------------------------------------------------------------------------

const TIME_EPS = 1e-9;

export interface FsmTransition<S extends string, Ctx> {
  readonly to: S;
  /** Condition predicate. When omitted alongside `afterSeconds`, fires purely on timeout. */
  readonly when?: (ctx: Ctx) => boolean;
  /** Automatic timeout: fires once the state has been active for `>= afterSeconds`. */
  readonly afterSeconds?: number;
  /**
   * Condition debounce: `when(ctx)` must stay continuously true for `holdSeconds`
   * before transitioning. Overrides FSM-level `debounceSeconds` for this transition.
   */
  readonly holdSeconds?: number;
}

export interface FsmStateDef<S extends string, Ctx, Out = void> {
  readonly enter?: (ctx: Ctx, prevState: S | null) => void;
  readonly tick: (ctx: Ctx, elapsed: number) => Out;
  readonly exit?: (ctx: Ctx, nextState: S) => void;
  /**
   * Fired immediately when this state is externally preempted (e.g. Channel Override).
   * May optionally return a state name to transition into upon cleanup.
   */
  readonly onInterrupt?: (ctx: Ctx, reason?: string) => S | void;
  readonly transitions?: readonly FsmTransition<S, Ctx>[];
}

export interface FsmConfig<S extends string, Ctx, Out = void> {
  readonly id?: string;
  readonly initial: S;
  /** Default debounce duration for `when`-guarded transitions without `holdSeconds` or `afterSeconds`. */
  readonly debounceSeconds?: number;
  readonly states: Record<S, FsmStateDef<S, Ctx, Out>>;
}

export interface FsmDebugState<S extends string = string> {
  readonly id?: string;
  readonly state: S;
  readonly elapsed: number;
  readonly interrupted: boolean;
}

export interface FsmInstance<S extends string, Ctx, Out = void> {
  readonly id?: string;
  readonly state: S;
  readonly elapsed: number;
  readonly interrupted: boolean;
  tick(ctx: Ctx, dt: number): Out;
  transitionTo(to: S, ctx: Ctx): void;
  interrupt(ctx: Ctx, reason?: string): void;
  reset(): void;
  debugState(): FsmDebugState<S>;
  clone(): FsmInstance<S, Ctx, Out>;
}

/**
 * Creates a debounced, timeout-aware finite state machine.
 */
export function fsm<S extends string, Ctx, Out = void>(
  config: FsmConfig<S, Ctx, Out>,
): FsmInstance<S, Ctx, Out> {
  let current: S = config.initial;
  let entered = false;
  let elapsed = 0;
  let isInterrupted = false;
  let holdTimers: number[] = [];

  const ensureTimers = (len: number): void => {
    if (holdTimers.length !== len) {
      holdTimers = new Array<number>(len).fill(0);
    }
  };

  const switchState = (to: S, ctx: Ctx): void => {
    const prev = current;
    const prevDef = config.states[prev];
    if (entered) {
      prevDef.exit?.(ctx, to);
    }
    current = to;
    elapsed = 0;
    isInterrupted = false;
    holdTimers.fill(0);
    entered = true;
    config.states[current].enter?.(ctx, prev);
  };

  return {
    get id(): string | undefined {
      return config.id;
    },
    get state(): S {
      return current;
    },
    get elapsed(): number {
      return elapsed;
    },
    get interrupted(): boolean {
      return isInterrupted;
    },

    tick(ctx: Ctx, dt: number): Out {
      isInterrupted = false;
      if (!entered) {
        entered = true;
        config.states[current].enter?.(ctx, null);
      }

      if (dt > 0) {
        elapsed += dt;
      }

      const def = config.states[current];
      const transitions = def.transitions;
      if (transitions && transitions.length > 0) {
        ensureTimers(transitions.length);
        for (let i = 0; i < transitions.length; i++) {
          const tr = transitions[i]!;
          const timeReady =
            tr.afterSeconds === undefined || elapsed + TIME_EPS >= tr.afterSeconds;
          const condReady = tr.when ? tr.when(ctx) : true;

          // Determine required continuous hold duration
          const holdReq =
            tr.holdSeconds !== undefined
              ? tr.holdSeconds
              : tr.when !== undefined && tr.afterSeconds === undefined
                ? (config.debounceSeconds ?? 0)
                : 0;

          if (timeReady && condReady) {
            if (holdReq > 0) {
              holdTimers[i] = (holdTimers[i] ?? 0) + Math.max(0, dt);
              if (holdTimers[i]! + TIME_EPS >= holdReq) {
                switchState(tr.to, ctx);
                break;
              }
            } else {
              switchState(tr.to, ctx);
              break;
            }
          } else {
            holdTimers[i] = 0;
          }
        }
      }

      return config.states[current].tick(ctx, elapsed);
    },

    transitionTo(to: S, ctx: Ctx): void {
      switchState(to, ctx);
    },

    interrupt(ctx: Ctx, reason?: string): void {
      if (!entered) return;
      isInterrupted = true;
      holdTimers.fill(0);
      const next = config.states[current].onInterrupt?.(ctx, reason);
      if (next !== undefined && next !== current) {
        switchState(next, ctx);
        isInterrupted = true;
      }
    },

    reset(): void {
      current = config.initial;
      entered = false;
      elapsed = 0;
      isInterrupted = false;
      holdTimers.length = 0;
    },

    debugState(): FsmDebugState<S> {
      return {
        id: config.id,
        state: current,
        elapsed,
        interrupted: isInterrupted,
      };
    },

    clone(): FsmInstance<S, Ctx, Out> {
      return fsm(config);
    },
  };
}

// ---------------------------------------------------------------------------
// Priority Tactic Selector & Pluggable External Objective Slot
// ---------------------------------------------------------------------------

/**
 * Pluggable external objective (e.g. Hostage Rescue, Capture Stand, Villager Daily Schedule,
 * Boss Phase Plan) injected into an agent without coupling the core AI to any game mode.
 */
export interface Objective<Ctx = unknown, Plan = unknown> {
  readonly id: string;
  evaluate(ctx: Ctx): Plan | undefined;
  onRespawn?(): void;
  onInterrupt?(ctx: Ctx, reason?: string): void;
}

export interface Tactic<Ctx, Out = unknown> {
  readonly name: string;
  /** Optional precondition; if omitted, tactic matches when `run(ctx)` returns a non-undefined value. */
  readonly when?: (ctx: Ctx) => boolean;
  readonly run: (ctx: Ctx) => Out | undefined;
  readonly onInterrupt?: (ctx: Ctx, reason?: string) => void;
}

export interface PriorityResult<Out> {
  readonly matched: string | null;
  readonly value: Out | undefined;
}

export interface PrioritySelector<Ctx, Out = unknown> {
  readonly activeName: string | null;
  tick(ctx: Ctx): PriorityResult<Out>;
  interrupt(ctx: Ctx, reason?: string): void;
  reset(): void;
}

/**
 * First-matching tactic selector. Automatically invokes `onInterrupt` on the previously
 * active tactic when preempted by a higher-priority tactic or an external Channel Override.
 */
export function priority<Ctx, Out = unknown>(
  tactics: readonly Tactic<Ctx, Out>[],
): PrioritySelector<Ctx, Out> {
  let activeIndex = -1;

  return {
    get activeName(): string | null {
      return activeIndex >= 0 ? (tactics[activeIndex]?.name ?? null) : null;
    },

    tick(ctx: Ctx): PriorityResult<Out> {
      for (let i = 0; i < tactics.length; i++) {
        const tactic = tactics[i]!;
        if (tactic.when && !tactic.when(ctx)) continue;

        if (activeIndex !== -1 && activeIndex !== i) {
          tactics[activeIndex]!.onInterrupt?.(ctx, `preempted:${tactic.name}`);
        }

        const value = tactic.run(ctx);
        if (tactic.when !== undefined || value !== undefined) {
          activeIndex = i;
          return { matched: tactic.name, value };
        }
      }

      if (activeIndex !== -1) {
        tactics[activeIndex]!.onInterrupt?.(ctx, 'inactive');
        activeIndex = -1;
      }
      return { matched: null, value: undefined };
    },

    interrupt(ctx: Ctx, reason?: string): void {
      if (activeIndex >= 0) {
        tactics[activeIndex]!.onInterrupt?.(ctx, reason);
        activeIndex = -1;
      }
    },

    reset(): void {
      activeIndex = -1;
    },
  };
}
