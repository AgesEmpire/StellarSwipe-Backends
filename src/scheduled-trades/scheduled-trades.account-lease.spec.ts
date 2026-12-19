/**
 * #1623 — lease-based locks for scheduled account processing.
 *
 * ioredis is replaced by an in-memory store that executes the same atomic
 * operations as DistributedLockService's Lua scripts (acquire with fencing,
 * owner-checked renew/release/is-current) against a controllable clock, so
 * several service instances behave like workers sharing one Redis.
 */
const mockStore = {
  now: 1_000_000,
  leases: new Map<string, { token: string; expiresAt: number }>(),
  fences: new Map<string, number>(),
  live(key: string) {
    const lease = this.leases.get(key);
    if (lease && lease.expiresAt <= this.now) {
      this.leases.delete(key);
      return undefined;
    }
    return lease;
  },
};

jest.mock('ioredis', () =>
  jest.fn().mockImplementation(() => ({
    eval: jest.fn(async (script: string, _n: number, key: string, ...args: any[]) => {
      // Yield like a network round trip so concurrent callers interleave.
      await new Promise((r) => setImmediate(r));
      const lease = mockStore.live(key);
      if (script.includes('incr')) {
        const [fenceKey, token, ttl] = args;
        if (lease) return null;
        const fence = (mockStore.fences.get(fenceKey) ?? 0) + 1;
        mockStore.fences.set(fenceKey, fence);
        mockStore.leases.set(key, { token, expiresAt: mockStore.now + Number(ttl) });
        return fence;
      }
      const [token, ttl] = args;
      if (!lease || lease.token !== token) return 0;
      if (script.includes('pexpire')) {
        lease.expiresAt = mockStore.now + Number(ttl);
      } else if (script.includes('del')) {
        mockStore.leases.delete(key);
      }
      return 1;
    }),
    disconnect: jest.fn(),
  })),
);

import { ConfigService } from '@nestjs/config';
import {
  DistributedLockService,
  LockLeaseLostError,
} from '../common/services/distributed-lock.service';
import {
  accountLeaseKey,
  ScheduledTradesService,
} from './scheduled-trades.service';
import { ScheduledTrade, ScheduleStatus, ScheduleType } from './entities/scheduled-trade.entity';

const config = { get: (_key: string, fallback?: unknown) => fallback } as unknown as ConfigService;
const TTL = 30_000;
const LOCK_KEY = `stellarswipe:lock:${accountLeaseKey('acct-1')}`;

function newLockService() {
  return new DistributedLockService(config);
}

beforeEach(() => {
  mockStore.now = 1_000_000;
  mockStore.leases.clear();
  mockStore.fences.clear();
});

describe('account leases (DistributedLockService)', () => {
  it('lets exactly one of many concurrent workers acquire a lease', async () => {
    const workers = Array.from({ length: 20 }, newLockService);
    const tokens = await Promise.all(workers.map((w) => w.acquire(accountLeaseKey('acct-1'), TTL)));

    const winners = tokens.filter((t): t is string => t !== null);
    expect(winners).toHaveLength(1);
    expect(mockStore.leases.get(LOCK_KEY)?.token).toBe(winners[0]);
  });

  it('issues a unique owner token for every acquisition', async () => {
    const lock = newLockService();
    const tokens = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const token = (await lock.acquire(accountLeaseKey('acct-1'), TTL))!;
      tokens.add(token);
      await lock.release(accountLeaseKey('acct-1'), token);
    }
    expect(tokens.size).toBe(10);
  });

  it('rejects unbounded lease durations', async () => {
    await expect(newLockService().acquire('k', 0)).rejects.toThrow(RangeError);
    await expect(newLockService().acquire('k', 25 * 60 * 60 * 1000)).rejects.toThrow(RangeError);
  });

  it('lets another worker take over once a crashed holder’s lease expires', async () => {
    const crashed = newLockService();
    const survivor = newLockService();
    const key = accountLeaseKey('acct-1');

    const staleToken = (await crashed.acquire(key, TTL))!;
    expect(await survivor.acquire(key, TTL)).toBeNull();

    mockStore.now += TTL - 1;
    expect(await survivor.acquire(key, TTL)).toBeNull();

    mockStore.now += 1; // lease has now expired
    const newToken = (await survivor.acquire(key, TTL))!;
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(staleToken);

    // The old owner can neither renew nor release the new owner's lease.
    expect(await crashed.renew(key, staleToken, TTL)).toBe(false);
    expect(await crashed.release(key, staleToken)).toBe(false);
    expect(mockStore.leases.get(LOCK_KEY)?.token).toBe(newToken);
  });

  it('renews only for the owner, keeping an active lease from expiring', async () => {
    const owner = newLockService();
    const other = newLockService();
    const key = accountLeaseKey('acct-1');
    const token = (await owner.acquire(key, TTL))!;

    mockStore.now += TTL - 1_000;
    expect(await other.renew(key, 'not-the-owner', TTL)).toBe(false);
    expect(await owner.renew(key, token, TTL)).toBe(true);

    mockStore.now += TTL - 1_000; // past the original expiry, within the renewed one
    expect(await other.acquire(key, TTL)).toBeNull();
    expect(await other.release(key, 'not-the-owner')).toBe(false);
    expect(await owner.release(key, token)).toBe(true);
    expect(await other.acquire(key, TTL)).not.toBeNull();
  });

  it('withLock renews in the background and releases afterwards', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const lock = newLockService();
      const key = accountLeaseKey('acct-1');
      let finish!: () => void;
      const running = lock.withLock(key, 3_000, () => new Promise<void>((r) => (finish = r)));
      while (!mockStore.leases.has(LOCK_KEY)) await new Promise((r) => setImmediate(r));

      mockStore.now += 2_000;
      jest.advanceTimersByTime(1_000); // heartbeat at TTL/3
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(mockStore.leases.get(LOCK_KEY)!.expiresAt).toBe(mockStore.now + 3_000);

      finish();
      await expect(running).resolves.toMatchObject({ ran: true });
      expect(mockStore.leases.has(LOCK_KEY)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ScheduledTradesService account processing (#1623)', () => {
  type Row = ScheduledTrade;

  function makeWorld(schedules: Row[]) {
    const rows = new Map(schedules.map((s) => [s.id, { ...s }]));
    const executions: string[] = [];
    const repository = {
      find: jest.fn(async ({ where }: any) => {
        await new Promise((r) => setImmediate(r));
        return [...rows.values()]
          .filter((r) => r.status === where.status && (!where.userId || r.userId === where.userId))
          .map((r) => ({ ...r }));
      }),
      update: jest.fn(async (id: string, patch: Partial<Row>) => {
        await new Promise((r) => setImmediate(r));
        if (patch.status === ScheduleStatus.EXECUTED) executions.push(id);
        Object.assign(rows.get(id)!, patch);
      }),
    };
    const timeEvaluator = { isTimeReached: jest.fn(() => true), isRecurrenceTime: jest.fn() };
    const worker = () =>
      new ScheduledTradesService(
        repository as any,
        {} as any,
        {} as any,
        timeEvaluator as any,
        newLockService(),
        config,
      );
    return { rows, executions, repository, worker };
  }

  const due = (id: string, userId: string): Row =>
    ({
      id,
      userId,
      assetPair: 'XLM/USDC',
      scheduleType: ScheduleType.TIME,
      conditions: { executeAt: new Date('2020-01-01T00:00:00Z') },
      amount: 10,
      status: ScheduleStatus.PENDING,
      retryCount: 0,
      maxRetries: 3,
      createdAt: new Date(),
    }) as Row;

  it('executes each schedule exactly once when workers run concurrently', async () => {
    const world = makeWorld([
      due('t1', 'acct-1'),
      due('t2', 'acct-1'),
      due('t3', 'acct-2'),
      due('t4', 'acct-3'),
    ]);
    const workers = [world.worker(), world.worker(), world.worker()];

    const summaries = await Promise.all(workers.map((w) => w.evaluateScheduledTrades()));

    expect(world.executions.sort()).toEqual(['t1', 't2', 't3', 't4']);
    // Each worker visits every account it discovered: it either processes it
    // under its own lease (possibly finding nothing left to do) or skips it.
    for (const s of summaries) {
      expect(s.processedAccounts + s.skippedAccounts).toBe(3);
      expect(s.failedAccounts + s.leaseLostAccounts).toBe(0);
    }
    expect(mockStore.leases.size).toBe(0); // every lease released by its owner
  });

  it('skips an account leased by another worker, then takes it over after expiry', async () => {
    const world = makeWorld([due('t1', 'acct-1'), due('t2', 'acct-2')]);
    // A worker crashed while holding acct-1's lease.
    await newLockService().acquire(accountLeaseKey('acct-1'), 60_000);

    const first = await world.worker().evaluateScheduledTrades();
    expect(first).toEqual({
      processedAccounts: 1,
      skippedAccounts: 1,
      leaseLostAccounts: 0,
      failedAccounts: 0,
    });
    expect(world.executions).toEqual(['t2']);

    mockStore.now += 60_000; // crashed worker's lease expires
    const second = await world.worker().evaluateScheduledTrades();
    expect(second.processedAccounts).toBe(1);
    expect(world.executions).toEqual(['t2', 't1']);
  });

  it('stops changing an account as soon as its lease is lost', async () => {
    const world = makeWorld([due('t1', 'acct-1'), due('t2', 'acct-1'), due('t3', 'acct-1')]);
    const worker = world.worker();
    // After the first execution, simulate the lease expiring and being taken over.
    world.repository.update.mockImplementationOnce(async (id: string, patch: any) => {
      world.executions.push(id);
      Object.assign(world.rows.get(id)!, patch);
      mockStore.leases.set(LOCK_KEY, { token: 'other-worker', expiresAt: mockStore.now + TTL });
    });

    const summary = await worker.evaluateScheduledTrades();

    expect(world.executions).toEqual(['t1']);
    expect(summary).toMatchObject({ processedAccounts: 0, leaseLostAccounts: 1 });
    // The new owner's lease is untouched by the old owner's cleanup.
    expect(mockStore.leases.get(LOCK_KEY)?.token).toBe('other-worker');
  });

  it('does not repeat work a previous lease holder already finished', async () => {
    const world = makeWorld([due('t1', 'acct-1')]);
    const worker = world.worker();
    // Discovery sees t1 as pending, but it is executed before this worker gets the lease.
    world.repository.find.mockImplementationOnce(async () => {
      const snapshot = [{ ...world.rows.get('t1')! }];
      world.rows.get('t1')!.status = ScheduleStatus.EXECUTED;
      return snapshot;
    });

    await worker.evaluateScheduledTrades();
    expect(world.executions).toEqual([]);
  });

  it('isolates failures to the affected account', async () => {
    const world = makeWorld([due('t1', 'acct-1'), due('t2', 'acct-2')]);
    world.repository.find
      .mockImplementationOnce(async () => [due('t1', 'acct-1'), due('t2', 'acct-2')])
      .mockRejectedValueOnce(new Error('db timeout'));

    const summary = await world.worker().evaluateScheduledTrades();
    expect(summary).toMatchObject({ processedAccounts: 1, failedAccounts: 1 });
    expect(world.executions).toEqual(['t2']);
    expect(mockStore.leases.size).toBe(0);
  });

  it('validates the configured lease TTL', () => {
    const bad = { get: () => '10' } as unknown as ConfigService;
    expect(
      () => new ScheduledTradesService({} as any, {} as any, {} as any, {} as any, {} as any, bad),
    ).toThrow('SCHEDULED_TRADES_ACCOUNT_LEASE_TTL_MS');
  });

  it('exposes LockLeaseLostError for callers', () => {
    expect(new LockLeaseLostError('k').name).toBe('LockLeaseLostError');
  });
});
