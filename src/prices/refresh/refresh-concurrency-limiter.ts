/**
 * Bounded-concurrency scheduler for market-price refresh work (#1619).
 *
 * - A global limit caps in-flight upstream calls across every provider.
 * - A per-provider limit (with optional overrides) caps in-flight calls to a
 *   single provider, so one slow or saturated provider cannot consume the
 *   whole global budget.
 * - Work beyond those limits is deferred into a bounded FIFO queue. When a
 *   slot frees up, the oldest queued task whose provider has spare capacity is
 *   dispatched, so a saturated provider never blocks another provider's work
 *   (no head-of-line blocking).
 * - Excess work is rejected with {@link RefreshBackpressureError} when the
 *   global queue or the provider's share of it is full, or when a task waits
 *   longer than the queue timeout. Every deferral and rejection is counted
 *   and reported through {@link RefreshConcurrencyLimiter.getStats} and the
 *   optional `onBackpressure` hook.
 */

export interface RefreshConcurrencyOptions {
  /** Maximum in-flight tasks across all providers. */
  globalLimit: number;
  /** Default maximum in-flight tasks per provider. */
  perProviderLimit: number;
  /** Per-provider overrides of `perProviderLimit`, keyed by provider name. */
  providerLimits?: Record<string, number>;
  /** Maximum tasks waiting in the queue across all providers. */
  maxQueueSize: number;
  /** Maximum tasks waiting in the queue for one provider. Defaults to `maxQueueSize`. */
  maxQueuePerProvider?: number;
  /** How long a task may wait in the queue before it is rejected. */
  queueTimeoutMs: number;
}

export type BackpressureReason =
  | 'queue_full'
  | 'provider_queue_full'
  | 'queue_timeout';

export interface BackpressureEvent {
  provider: string;
  /** `deferred`: queued for later; `rejected`: not run at all. */
  action: 'deferred' | 'rejected';
  reason?: BackpressureReason;
  globalActive: number;
  globalQueued: number;
  providerActive: number;
  providerQueued: number;
}

export class RefreshBackpressureError extends Error {
  constructor(
    readonly provider: string,
    readonly reason: BackpressureReason,
  ) {
    super(`Market-price refresh for provider "${provider}" rejected: ${reason}`);
    this.name = 'RefreshBackpressureError';
  }
}

export interface ProviderConcurrencyStats {
  provider: string;
  limit: number;
  active: number;
  queued: number;
  maxObservedActive: number;
  started: number;
  completed: number;
  failed: number;
  deferred: number;
  rejected: number;
}

export interface RefreshConcurrencyStats {
  global: {
    limit: number;
    active: number;
    queued: number;
    maxQueueSize: number;
    maxQueuePerProvider: number;
    queueTimeoutMs: number;
    maxObservedActive: number;
    deferred: number;
    rejected: number;
  };
  providers: ProviderConcurrencyStats[];
}

interface QueuedTask {
  provider: string;
  start: () => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ProviderState {
  active: number;
  queued: number;
  maxObservedActive: number;
  started: number;
  completed: number;
  failed: number;
  deferred: number;
  rejected: number;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer (got ${value})`);
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer (got ${value})`);
  }
}

export function validateRefreshConcurrencyOptions(
  options: RefreshConcurrencyOptions,
): void {
  assertPositiveInteger('globalLimit', options.globalLimit);
  assertPositiveInteger('perProviderLimit', options.perProviderLimit);
  assertNonNegativeInteger('maxQueueSize', options.maxQueueSize);
  if (options.maxQueuePerProvider !== undefined) {
    assertNonNegativeInteger('maxQueuePerProvider', options.maxQueuePerProvider);
  }
  assertPositiveInteger('queueTimeoutMs', options.queueTimeoutMs);
  for (const [provider, limit] of Object.entries(options.providerLimits ?? {})) {
    assertPositiveInteger(`providerLimits.${provider}`, limit);
  }
}

export class RefreshConcurrencyLimiter {
  private readonly queue: QueuedTask[] = [];
  private readonly providers = new Map<string, ProviderState>();
  private readonly maxQueuePerProvider: number;
  private globalActive = 0;
  private globalMaxObservedActive = 0;
  private globalDeferred = 0;
  private globalRejected = 0;

  constructor(
    private readonly options: RefreshConcurrencyOptions,
    private readonly onBackpressure?: (event: BackpressureEvent) => void,
  ) {
    validateRefreshConcurrencyOptions(options);
    this.maxQueuePerProvider =
      options.maxQueuePerProvider ?? options.maxQueueSize;
  }

  /** In-flight limit that applies to `provider`. */
  limitFor(provider: string): number {
    return this.options.providerLimits?.[provider] ?? this.options.perProviderLimit;
  }

  /**
   * Runs `task` once a global and a provider slot are free. Rejects with
   * {@link RefreshBackpressureError} if the task cannot be queued or waits
   * longer than the queue timeout; in that case `task` is never invoked.
   */
  run<T>(provider: string, task: () => Promise<T>): Promise<T> {
    const state = this.state(provider);

    if (this.hasCapacity(provider)) {
      return this.execute(provider, task);
    }

    if (this.queue.length >= this.options.maxQueueSize) {
      return Promise.reject(this.reject(provider, 'queue_full'));
    }
    if (state.queued >= this.maxQueuePerProvider) {
      return Promise.reject(this.reject(provider, 'provider_queue_full'));
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueuedTask = {
        provider,
        start: () => {
          this.execute(provider, task).then(resolve, reject);
        },
        timer: setTimeout(() => {
          const index = this.queue.indexOf(entry);
          if (index === -1) return;
          this.queue.splice(index, 1);
          state.queued--;
          reject(this.reject(provider, 'queue_timeout'));
        }, this.options.queueTimeoutMs),
      };
      entry.timer.unref?.();

      this.queue.push(entry);
      state.queued++;
      state.deferred++;
      this.globalDeferred++;
      this.emit(provider, 'deferred');
    });
  }

  getStats(): RefreshConcurrencyStats {
    return {
      global: {
        limit: this.options.globalLimit,
        active: this.globalActive,
        queued: this.queue.length,
        maxQueueSize: this.options.maxQueueSize,
        maxQueuePerProvider: this.maxQueuePerProvider,
        queueTimeoutMs: this.options.queueTimeoutMs,
        maxObservedActive: this.globalMaxObservedActive,
        deferred: this.globalDeferred,
        rejected: this.globalRejected,
      },
      providers: [...this.providers.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([provider, state]) => ({
          provider,
          limit: this.limitFor(provider),
          active: state.active,
          queued: state.queued,
          maxObservedActive: state.maxObservedActive,
          started: state.started,
          completed: state.completed,
          failed: state.failed,
          deferred: state.deferred,
          rejected: state.rejected,
        })),
    };
  }

  private hasCapacity(provider: string): boolean {
    return (
      this.globalActive < this.options.globalLimit &&
      this.state(provider).active < this.limitFor(provider)
    );
  }

  private async execute<T>(provider: string, task: () => Promise<T>): Promise<T> {
    const state = this.state(provider);
    this.globalActive++;
    state.active++;
    state.started++;
    this.globalMaxObservedActive = Math.max(this.globalMaxObservedActive, this.globalActive);
    state.maxObservedActive = Math.max(state.maxObservedActive, state.active);

    try {
      const result = await task();
      state.completed++;
      return result;
    } catch (error) {
      state.failed++;
      throw error;
    } finally {
      this.globalActive--;
      state.active--;
      this.drain();
    }
  }

  /** Dispatches the oldest queued tasks whose provider has spare capacity. */
  private drain(): void {
    for (let i = 0; i < this.queue.length && this.globalActive < this.options.globalLimit; ) {
      const entry = this.queue[i];
      if (!this.hasCapacity(entry.provider)) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      clearTimeout(entry.timer);
      this.state(entry.provider).queued--;
      entry.start();
    }
  }

  private reject(provider: string, reason: BackpressureReason): RefreshBackpressureError {
    this.state(provider).rejected++;
    this.globalRejected++;
    this.emit(provider, 'rejected', reason);
    return new RefreshBackpressureError(provider, reason);
  }

  private emit(
    provider: string,
    action: BackpressureEvent['action'],
    reason?: BackpressureReason,
  ): void {
    if (!this.onBackpressure) return;
    const state = this.state(provider);
    try {
      this.onBackpressure({
        provider,
        action,
        reason,
        globalActive: this.globalActive,
        globalQueued: this.queue.length,
        providerActive: state.active,
        providerQueued: state.queued,
      });
    } catch {
      // Observability hooks must never break refresh scheduling.
    }
  }

  private state(provider: string): ProviderState {
    let state = this.providers.get(provider);
    if (!state) {
      state = {
        active: 0,
        queued: 0,
        maxObservedActive: 0,
        started: 0,
        completed: 0,
        failed: 0,
        deferred: 0,
        rejected: 0,
      };
      this.providers.set(provider, state);
    }
    return state;
  }
}
