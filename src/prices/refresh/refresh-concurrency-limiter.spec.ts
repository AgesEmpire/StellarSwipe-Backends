import {
  BackpressureEvent,
  RefreshBackpressureError,
  RefreshConcurrencyLimiter,
  RefreshConcurrencyOptions,
} from './refresh-concurrency-limiter';
import {
  parseProviderLimits,
  PRICE_REFRESH_BACKPRESSURE_EVENT,
  PriceRefreshConcurrencyService,
  resolvePriceRefreshConcurrencyOptions,
} from './price-refresh-concurrency.service';

/** A task whose completion the test controls. */
function gate<T = string>(value?: T) {
  let release!: () => void;
  let fail!: (e: Error) => void;
  let started = false;
  const done = new Promise<T>((resolve, reject) => {
    release = () => resolve(value as T);
    fail = reject;
  });
  return {
    task: () => {
      started = true;
      return done;
    },
    release,
    fail,
    get started() {
      return started;
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

const baseOptions: RefreshConcurrencyOptions = {
  globalLimit: 4,
  perProviderLimit: 2,
  maxQueueSize: 10,
  queueTimeoutMs: 60_000,
};

describe('RefreshConcurrencyLimiter (#1619)', () => {
  describe('limits', () => {
    it('never exceeds the per-provider limit under overload', async () => {
      const limiter = new RefreshConcurrencyLimiter(baseOptions);
      let active = 0;
      let peak = 0;
      const task = async () => {
        active++;
        peak = Math.max(peak, active);
        await flush();
        active--;
        return 'ok';
      };

      const results = await Promise.all(
        Array.from({ length: 10 }, () => limiter.run('sdex', task)),
      );

      expect(results).toHaveLength(10);
      expect(peak).toBe(2);
      const sdex = limiter.getStats().providers.find((p) => p.provider === 'sdex')!;
      expect(sdex.maxObservedActive).toBe(2);
      expect(sdex.completed).toBe(10);
      expect(sdex.deferred).toBe(8);
      expect(sdex.active).toBe(0);
      expect(sdex.queued).toBe(0);
    });

    it('never exceeds the global limit across providers', async () => {
      const limiter = new RefreshConcurrencyLimiter({ ...baseOptions, globalLimit: 3 });
      let active = 0;
      let peak = 0;
      const task = async () => {
        active++;
        peak = Math.max(peak, active);
        await flush();
        active--;
      };

      await Promise.all(
        ['a', 'b', 'c', 'd'].flatMap((p) => [limiter.run(p, task), limiter.run(p, task)]),
      );

      expect(peak).toBe(3);
      expect(limiter.getStats().global.maxObservedActive).toBe(3);
    });

    it('applies per-provider overrides', async () => {
      const limiter = new RefreshConcurrencyLimiter({
        ...baseOptions,
        providerLimits: { coingecko: 1 },
      });
      const first = gate();
      const second = gate();

      const p1 = limiter.run('coingecko', first.task);
      const p2 = limiter.run('coingecko', second.task);
      await flush();

      expect(first.started).toBe(true);
      expect(second.started).toBe(false);
      expect(limiter.limitFor('coingecko')).toBe(1);
      expect(limiter.limitFor('sdex')).toBe(2);

      first.release();
      await p1;
      await flush();
      expect(second.started).toBe(true);
      second.release();
      await p2;
    });

    it('frees the slot when a task fails', async () => {
      const limiter = new RefreshConcurrencyLimiter({ ...baseOptions, perProviderLimit: 1 });
      const failing = gate();
      const next = gate('next');

      const p1 = limiter.run('sdex', failing.task);
      const p2 = limiter.run('sdex', next.task);
      failing.fail(new Error('upstream 500'));

      await expect(p1).rejects.toThrow('upstream 500');
      await flush();
      expect(next.started).toBe(true);
      next.release();
      await expect(p2).resolves.toBe('next');

      const stats = limiter.getStats().providers[0];
      expect(stats.failed).toBe(1);
      expect(stats.completed).toBe(1);
    });
  });

  describe('queueing and backpressure', () => {
    it('rejects work once the global queue is full, without invoking it', async () => {
      const events: BackpressureEvent[] = [];
      const limiter = new RefreshConcurrencyLimiter(
        { ...baseOptions, globalLimit: 1, perProviderLimit: 1, maxQueueSize: 2 },
        (e) => events.push(e),
      );
      const running = gate();
      const p1 = limiter.run('sdex', running.task);
      const p2 = limiter.run('sdex', async () => 'q1');
      const p3 = limiter.run('coingecko', async () => 'q2');
      const overflow = jest.fn(async () => 'never');

      await expect(limiter.run('stellar-expert', overflow)).rejects.toMatchObject({
        name: 'RefreshBackpressureError',
        provider: 'stellar-expert',
        reason: 'queue_full',
      });
      expect(overflow).not.toHaveBeenCalled();

      const stats = limiter.getStats();
      expect(stats.global).toMatchObject({ active: 1, queued: 2, deferred: 2, rejected: 1 });
      expect(events.map((e) => e.action)).toEqual(['deferred', 'deferred', 'rejected']);
      expect(events[2]).toMatchObject({
        provider: 'stellar-expert',
        reason: 'queue_full',
        globalActive: 1,
        globalQueued: 2,
      });

      running.release();
      await expect(Promise.all([p1, p2, p3])).resolves.toEqual([undefined, 'q1', 'q2']);
      expect(limiter.getStats().global.queued).toBe(0);
    });

    it('caps one provider’s share of the queue so others can still queue', async () => {
      const limiter = new RefreshConcurrencyLimiter({
        ...baseOptions,
        globalLimit: 1,
        perProviderLimit: 1,
        maxQueueSize: 10,
        maxQueuePerProvider: 2,
      });
      const running = gate();
      const p1 = limiter.run('coingecko', running.task);
      const queued = [
        limiter.run('coingecko', async () => 1),
        limiter.run('coingecko', async () => 2),
      ];

      await expect(limiter.run('coingecko', async () => 3)).rejects.toMatchObject({
        reason: 'provider_queue_full',
      });
      // Another provider is unaffected by coingecko filling its share.
      const sdex = limiter.run('sdex', async () => 'sdex');

      running.release();
      await expect(Promise.all([p1, ...queued, sdex])).resolves.toEqual([undefined, 1, 2, 'sdex']);
    });

    it('rejects deferred work that waits past the queue timeout', async () => {
      jest.useFakeTimers();
      try {
        const limiter = new RefreshConcurrencyLimiter({
          ...baseOptions,
          perProviderLimit: 1,
          queueTimeoutMs: 500,
        });
        const running = gate();
        const p1 = limiter.run('sdex', running.task);
        const waiting = jest.fn(async () => 'late');
        const p2 = limiter.run('sdex', waiting);

        jest.advanceTimersByTime(500);
        await expect(p2).rejects.toBeInstanceOf(RefreshBackpressureError);
        await expect(p2).rejects.toMatchObject({ reason: 'queue_timeout' });

        running.release();
        await p1;
        expect(waiting).not.toHaveBeenCalled();
        expect(limiter.getStats().providers[0]).toMatchObject({ queued: 0, rejected: 1 });
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects immediately when queueing is disabled', async () => {
      const limiter = new RefreshConcurrencyLimiter({
        ...baseOptions,
        perProviderLimit: 1,
        maxQueueSize: 0,
      });
      const running = gate();
      const p1 = limiter.run('sdex', running.task);
      await expect(limiter.run('sdex', async () => 1)).rejects.toMatchObject({
        reason: 'queue_full',
      });
      running.release();
      await p1;
    });

    it('ignores exceptions thrown by the backpressure hook', async () => {
      const limiter = new RefreshConcurrencyLimiter(
        { ...baseOptions, perProviderLimit: 1 },
        () => {
          throw new Error('metrics down');
        },
      );
      const running = gate();
      const p1 = limiter.run('sdex', running.task);
      const p2 = limiter.run('sdex', async () => 'deferred-ok');
      running.release();
      await expect(Promise.all([p1, p2])).resolves.toEqual([undefined, 'deferred-ok']);
    });
  });

  describe('provider isolation', () => {
    it('a saturated provider does not block other providers (no head-of-line blocking)', async () => {
      const limiter = new RefreshConcurrencyLimiter({
        ...baseOptions,
        globalLimit: 3,
        perProviderLimit: 2,
      });
      const slow = [gate(), gate(), gate(), gate()];
      const slowRuns = slow.map((g) => limiter.run('coingecko', g.task));
      await flush();

      // coingecko holds 2 slots with 2 more queued ahead of sdex.
      expect(slow.filter((g) => g.started)).toHaveLength(2);

      const fast = jest.fn(async () => 'sdex-price');
      await expect(limiter.run('sdex', fast)).resolves.toBe('sdex-price');
      expect(fast).toHaveBeenCalledTimes(1);

      // An sdex task queued behind coingecko's backlog is dispatched as soon
      // as a global slot frees, skipping over coingecko's queued tasks.
      const sdexBlocker = gate();
      const sdexBlocked = limiter.run('sdex', sdexBlocker.task);
      const sdexQueued = gate('queued-sdex');
      const sdexQueuedRun = limiter.run('sdex', sdexQueued.task);
      await flush();
      expect(sdexQueued.started).toBe(false);

      sdexBlocker.release();
      await sdexBlocked;
      await flush();
      expect(sdexQueued.started).toBe(true);
      expect(slow.filter((g) => g.started)).toHaveLength(2);

      sdexQueued.release();
      await expect(sdexQueuedRun).resolves.toBe('queued-sdex');
      slow.forEach((g) => g.release());
      await Promise.all(slowRuns);
      expect(limiter.getStats().providers.find((p) => p.provider === 'coingecko')!.maxObservedActive).toBe(2);
    });

    it('failures in one provider do not affect another provider', async () => {
      const limiter = new RefreshConcurrencyLimiter(baseOptions);
      const results = await Promise.allSettled([
        ...Array.from({ length: 5 }, () =>
          limiter.run('coingecko', async () => {
            throw new Error('429 from upstream');
          }),
        ),
        ...Array.from({ length: 5 }, (_, i) => limiter.run('sdex', async () => i)),
      ]);

      expect(results.slice(0, 5).every((r) => r.status === 'rejected')).toBe(true);
      expect(results.slice(5).map((r) => (r as PromiseFulfilledResult<number>).value)).toEqual([
        0, 1, 2, 3, 4,
      ]);
      const stats = limiter.getStats().providers;
      expect(stats.map((p) => p.provider)).toEqual(['coingecko', 'sdex']);
      expect(stats[0]).toMatchObject({ failed: 5, completed: 0 });
      expect(stats[1]).toMatchObject({ failed: 0, completed: 5 });
    });
  });

  describe('configuration', () => {
    it.each([
      [{ globalLimit: 0 }, 'globalLimit'],
      [{ perProviderLimit: 1.5 }, 'perProviderLimit'],
      [{ maxQueueSize: -1 }, 'maxQueueSize'],
      [{ maxQueuePerProvider: -1 }, 'maxQueuePerProvider'],
      [{ queueTimeoutMs: 0 }, 'queueTimeoutMs'],
      [{ providerLimits: { sdex: 0 } }, 'providerLimits.sdex'],
    ])('rejects invalid option %j', (override, name) => {
      expect(() => new RefreshConcurrencyLimiter({ ...baseOptions, ...override })).toThrow(name);
    });

    it('parses provider overrides', () => {
      expect(parseProviderLimits(' coingecko=1 , sdex=4,')).toEqual({ coingecko: 1, sdex: 4 });
      expect(parseProviderLimits(undefined)).toEqual({});
      expect(() => parseProviderLimits('sdex=0')).toThrow('PRICE_REFRESH_PROVIDER_LIMITS');
      expect(() => parseProviderLimits('sdex')).toThrow('PRICE_REFRESH_PROVIDER_LIMITS');
    });

    it('reads limits from configuration with defaults', () => {
      const values: Record<string, string> = {
        PRICE_REFRESH_GLOBAL_CONCURRENCY: '8',
        PRICE_REFRESH_PROVIDER_LIMITS: 'coingecko=1',
        PRICE_REFRESH_MAX_QUEUE: '20',
      };
      const config = { get: (key: string) => values[key] } as any;
      expect(resolvePriceRefreshConcurrencyOptions(config)).toEqual({
        globalLimit: 8,
        perProviderLimit: 2,
        providerLimits: { coingecko: 1 },
        maxQueueSize: 20,
        maxQueuePerProvider: 20,
        queueTimeoutMs: 10_000,
      });
      expect(() =>
        resolvePriceRefreshConcurrencyOptions({ get: () => 'abc' } as any),
      ).toThrow('must be an integer');
    });

    it('service emits backpressure events and exposes stats', async () => {
      const values: Record<string, string> = {
        PRICE_REFRESH_PROVIDER_CONCURRENCY: '1',
        PRICE_REFRESH_MAX_QUEUE: '0',
      };
      const emitter = { emit: jest.fn() };
      const service = new PriceRefreshConcurrencyService(
        { get: (key: string) => values[key] } as any,
        emitter as any,
      );
      const running = gate();
      const p1 = service.run('sdex', running.task);

      await expect(service.run('sdex', async () => 1)).rejects.toBeInstanceOf(
        RefreshBackpressureError,
      );
      expect(emitter.emit).toHaveBeenCalledWith(
        PRICE_REFRESH_BACKPRESSURE_EVENT,
        expect.objectContaining({ provider: 'sdex', action: 'rejected', reason: 'queue_full' }),
      );
      expect(service.getStats().global.rejected).toBe(1);

      running.release();
      await p1;
    });
  });
});
