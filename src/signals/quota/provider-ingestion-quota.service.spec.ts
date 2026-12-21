import { HttpException, HttpStatus } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import {
  DEFAULT_INGESTION_QUOTA,
  parseQuotaOverrides,
  ProviderIngestionQuotaService,
} from './provider-ingestion-quota.service';
import {
  ProviderIngestionQuotaInterceptor,
  resolveIngestingProvider,
} from './provider-ingestion-quota.interceptor';

/** Cache stand-in with real async gaps so unserialised code would race. */
function makeCache() {
  const store = new Map<string, { value: unknown; ttl?: number }>();
  const tick = () => new Promise((r) => setImmediate(r));
  return {
    store,
    get: jest.fn(async (key: string) => {
      await tick();
      return store.get(key)?.value;
    }),
    set: jest.fn(async (key: string, value: unknown, ttl?: number) => {
      await tick();
      store.set(key, { value, ttl });
    }),
  };
}

function makeService(config: Record<string, unknown> = {}, cache = makeCache()) {
  const service = new ProviderIngestionQuotaService(cache as any, {
    get: (key: string) => config[key],
  } as any);
  return { service, cache };
}

// 2026-01-01T00:00:00Z, a multiple of every window length used below.
const T0 = Date.UTC(2026, 0, 1);

describe('ProviderIngestionQuotaService (#1622)', () => {
  describe('configuration', () => {
    it('uses defaults when nothing is configured', () => {
      const { service } = makeService();
      expect(service.policyFor('p1')).toEqual(DEFAULT_INGESTION_QUOTA);
    });

    it('applies provider-scoped overrides', () => {
      const { service } = makeService({
        SIGNAL_INGESTION_QUOTA_LIMIT: '5',
        SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '10',
        SIGNAL_INGESTION_QUOTA_OVERRIDES: JSON.stringify({
          whale: { limit: 100, windowSeconds: 60 },
          tight: { limit: 1 },
        }),
      });
      expect(service.policyFor('anyone')).toEqual({ limit: 5, windowSeconds: 10 });
      expect(service.policyFor('whale')).toEqual({ limit: 100, windowSeconds: 60 });
      expect(service.policyFor('tight')).toEqual({ limit: 1, windowSeconds: 10 });
    });

    it.each([
      [{ SIGNAL_INGESTION_QUOTA_LIMIT: '0' }, 'limit must be a positive integer'],
      [{ SIGNAL_INGESTION_QUOTA_LIMIT: 'lots' }, 'limit must be a positive integer'],
      [{ SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '0' }, 'windowSeconds'],
      [{ SIGNAL_INGESTION_QUOTA_OVERRIDES: '{bad json' }, 'must be a JSON object'],
      [{ SIGNAL_INGESTION_QUOTA_OVERRIDES: '[]' }, 'must be a JSON object'],
      [{ SIGNAL_INGESTION_QUOTA_OVERRIDES: '{"p":{"limit":-1}}' }, 'OVERRIDES.p'],
    ])('fails fast on invalid configuration %j', (config, message) => {
      expect(() => makeService(config)).toThrow(message);
    });

    it('accepts an already-parsed overrides object', () => {
      const overrides = parseQuotaOverrides({ p: { windowSeconds: 30 } }, { limit: 7, windowSeconds: 60 });
      expect(overrides.get('p')).toEqual({ limit: 7, windowSeconds: 30 });
    });
  });

  describe('enforcement', () => {
    it('admits up to the limit, then rejects with retry guidance without consuming', async () => {
      const { service } = makeService({
        SIGNAL_INGESTION_QUOTA_LIMIT: '3',
        SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '60',
      });
      const now = T0 + 15_500; // 44.5s before the window resets

      const decisions = [];
      for (let i = 0; i < 5; i++) decisions.push(await service.consume('p1', now));

      expect(decisions.map((d) => [d.allowed, d.remaining])).toEqual([
        [true, 2],
        [true, 1],
        [true, 0],
        [false, 0],
        [false, 0],
      ]);
      expect(decisions[3]).toEqual({
        allowed: false,
        limit: 3,
        remaining: 0,
        windowSeconds: 60,
        resetAt: new Date(T0 + 60_000),
        retryAfterSeconds: 45,
      });
      expect(decisions[0].retryAfterSeconds).toBeUndefined();
      await expect(service.peek('p1', now)).resolves.toMatchObject({ remaining: 0 });
    });

    it('never asks a client to retry in less than one second', async () => {
      const { service } = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '1' });
      await service.consume('p1', T0 + 59_999);
      const denied = await service.consume('p1', T0 + 59_999);
      expect(denied.retryAfterSeconds).toBe(1);
    });

    it('isolates providers from each other', async () => {
      const { service } = makeService({
        SIGNAL_INGESTION_QUOTA_LIMIT: '1',
        SIGNAL_INGESTION_QUOTA_OVERRIDES: '{"big":{"limit":3}}',
      });
      expect((await service.consume('small', T0)).allowed).toBe(true);
      expect((await service.consume('small', T0)).allowed).toBe(false);
      expect((await service.consume('other', T0)).allowed).toBe(true);
      for (let i = 0; i < 3; i++) expect((await service.consume('big', T0)).allowed).toBe(true);
      expect((await service.consume('big', T0)).allowed).toBe(false);
    });

    it('requires a provider id', async () => {
      const { service } = makeService();
      await expect(service.consume('  ', T0)).rejects.toThrow('providerId is required');
    });
  });

  describe('concurrency', () => {
    it('admits exactly `limit` of many simultaneous requests', async () => {
      const { service, cache } = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '5' });

      const decisions = await Promise.all(
        Array.from({ length: 25 }, () => service.consume('burst', T0 + 1_000)),
      );

      expect(decisions.filter((d) => d.allowed)).toHaveLength(5);
      expect(decisions.filter((d) => !d.allowed)).toHaveLength(20);
      // Remaining counts down without duplicates: no two requests saw the same slot.
      expect(decisions.filter((d) => d.allowed).map((d) => d.remaining)).toEqual([4, 3, 2, 1, 0]);
      const [, entry] = [...cache.store.entries()].find(([k]) => k.includes('burst'))!;
      expect(entry.value).toBe(5);
    });

    it('serialises per provider without blocking other providers', async () => {
      const { service } = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '2' });
      const results = await Promise.all([
        ...Array.from({ length: 6 }, () => service.consume('a', T0)),
        ...Array.from({ length: 6 }, () => service.consume('b', T0)),
      ]);
      expect(results.slice(0, 6).filter((d) => d.allowed)).toHaveLength(2);
      expect(results.slice(6).filter((d) => d.allowed)).toHaveLength(2);
    });

    it('keeps serving after a cache failure in a queued request', async () => {
      const { service, cache } = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '5' });
      cache.get.mockRejectedValueOnce(new Error('redis timeout'));
      const [first, second] = await Promise.allSettled([
        service.consume('p', T0),
        service.consume('p', T0),
      ]);
      expect(first.status).toBe('rejected');
      expect(second).toMatchObject({ status: 'fulfilled', value: { allowed: true, remaining: 4 } });
    });
  });

  describe('rollover', () => {
    it('starts a fresh quota exactly at the window boundary', async () => {
      const { service } = makeService({
        SIGNAL_INGESTION_QUOTA_LIMIT: '2',
        SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '60',
      });

      await service.consume('p', T0 + 58_000);
      await service.consume('p', T0 + 59_000);
      const lastMs = await service.consume('p', T0 + 59_999);
      expect(lastMs).toMatchObject({ allowed: false, retryAfterSeconds: 1 });

      const boundary = await service.consume('p', T0 + 60_000);
      expect(boundary).toMatchObject({ allowed: true, remaining: 1, resetAt: new Date(T0 + 120_000) });
    });

    it('uses epoch-aligned windows so every replica agrees on the reset time', async () => {
      const replicaA = makeService({ SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '3600' });
      const replicaB = makeService({ SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '3600' });
      const a = await replicaA.service.consume('p', T0 + 5 * 60_000);
      const b = await replicaB.service.consume('p', T0 + 47 * 60_000);
      expect(a.resetAt).toEqual(new Date(T0 + 3_600_000));
      expect(b.resetAt).toEqual(a.resetAt);
    });

    it('shares counters through the cache and expires them after the window', async () => {
      const cache = makeCache();
      const replicaA = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '2' }, cache);
      const replicaB = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: '2' }, cache);

      await replicaA.service.consume('p', T0 + 10_000);
      await replicaB.service.consume('p', T0 + 20_000);
      expect((await replicaA.service.consume('p', T0 + 30_000)).allowed).toBe(false);

      const [key, entry] = [...cache.store.entries()][0];
      expect(key).toBe(`signal_ingest_quota:p:60:${(T0 + 10_000) / 60_000 | 0}`);
      // TTL covers the rest of the window plus a small grace period.
      expect(entry.ttl).toBe(60_000 - 20_000 + 5_000);
    });

    it('rolls over independently per provider policy', async () => {
      const { service } = makeService({
        SIGNAL_INGESTION_QUOTA_LIMIT: '1',
        SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS: '60',
        SIGNAL_INGESTION_QUOTA_OVERRIDES: '{"hourly":{"limit":1,"windowSeconds":3600}}',
      });
      await service.consume('minutely', T0);
      await service.consume('hourly', T0);

      expect((await service.consume('minutely', T0 + 60_000)).allowed).toBe(true);
      expect(await service.consume('hourly', T0 + 60_000)).toMatchObject({
        allowed: false,
        retryAfterSeconds: 3540,
      });
    });
  });
});

describe('ProviderIngestionQuotaInterceptor (#1622)', () => {
  function context(request: any, type = 'http') {
    const headers: Record<string, string | number> = {};
    const response = { setHeader: (k: string, v: string | number) => (headers[k] = v) };
    const ctx = {
      getType: () => type,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as any;
    return { ctx, headers };
  }

  function build(limit = 2) {
    const { service } = makeService({ SIGNAL_INGESTION_QUOTA_LIMIT: String(limit) });
    return { service, interceptor: new ProviderIngestionQuotaInterceptor(service) };
  }

  const handler = (value: unknown = { id: 'signal-1' }) => {
    const handle = jest.fn(() => of(value));
    return { handle };
  };

  it('sets rate-limit headers on allowed requests', async () => {
    const { interceptor } = build(2);
    const { ctx, headers } = context({ body: { providerId: 'p1' } });
    const next = handler();

    await expect(lastValueFrom(interceptor.intercept(ctx, next))).resolves.toEqual({ id: 'signal-1' });
    expect(next.handle).toHaveBeenCalled();
    expect(headers['X-RateLimit-Limit']).toBe(2);
    expect(headers['X-RateLimit-Remaining']).toBe(1);
    expect(typeof headers['X-RateLimit-Reset']).toBe('number');
    expect(headers['Retry-After']).toBeUndefined();
  });

  it('rejects with 429, Retry-After and safe metadata once the quota is used up', async () => {
    const { interceptor } = build(1);
    await lastValueFrom(interceptor.intercept(context({ body: { providerId: 'p1' } }).ctx, handler()));

    const { ctx, headers } = context({ body: { providerId: 'p1' } });
    const next = handler();
    const error: any = await lastValueFrom(interceptor.intercept(ctx, next)).catch((e: unknown) => e);

    expect(next.handle).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    const body = error.getResponse();
    expect(Object.keys(body).sort()).toEqual(
      ['error', 'limit', 'message', 'remaining', 'resetAt', 'retryAfter', 'statusCode', 'windowSeconds'].sort(),
    );
    expect(body).toMatchObject({ statusCode: 429, limit: 1, remaining: 0, windowSeconds: 60 });
    expect(body.retryAfter).toBeGreaterThanOrEqual(1);
    expect(new Date(body.resetAt).getTime()).toBe(headers['X-RateLimit-Reset']);
    expect(headers['Retry-After']).toBe(body.retryAfter);
    expect(headers['X-RateLimit-Remaining']).toBe(0);
    // Nothing internal leaks into the response.
    expect(JSON.stringify(body)).not.toContain('signal_ingest_quota');
    expect(JSON.stringify(body)).not.toContain('p1');
  });

  it('attributes the request to the authenticated provider over the body', async () => {
    expect(resolveIngestingProvider({ user: { id: 'auth' }, body: { providerId: 'spoof' } })).toBe('auth');
    expect(resolveIngestingProvider({ userId: 'api-key-owner', body: { providerId: 'spoof' } })).toBe(
      'api-key-owner',
    );
    expect(resolveIngestingProvider({ body: { providerId: 'p' } })).toBe('p');
    expect(resolveIngestingProvider({ body: { providerId: 42 } })).toBeUndefined();
  });

  it('passes through requests it cannot attribute and non-HTTP contexts', async () => {
    const { interceptor, service } = build(1);
    const spy = jest.spyOn(service, 'consume');
    await lastValueFrom(interceptor.intercept(context({ body: {} }).ctx, handler()));
    await lastValueFrom(interceptor.intercept(context({}, 'ws').ctx, handler()));
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails open when the quota store is unavailable', async () => {
    const { interceptor, service } = build(1);
    jest.spyOn(service, 'consume').mockRejectedValue(new Error('cache down'));
    const { ctx, headers } = context({ body: { providerId: 'p1' } });
    const next = handler();
    await expect(lastValueFrom(interceptor.intercept(ctx, next))).resolves.toEqual({ id: 'signal-1' });
    expect(headers['X-RateLimit-Limit']).toBeUndefined();
  });

  it('admits exactly the limit when requests arrive concurrently', async () => {
    const { interceptor } = build(3);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        lastValueFrom(interceptor.intercept(context({ body: { providerId: 'p1' } }).ctx, handler())),
      ),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(3);
    expect(
      outcomes.filter(
        (o) => o.status === 'rejected' && (o.reason as HttpException).getStatus() === 429,
      ),
    ).toHaveLength(7);
  });
});
