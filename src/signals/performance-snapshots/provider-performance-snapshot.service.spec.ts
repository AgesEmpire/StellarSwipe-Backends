// signal.entity → user.entity → common/decorators → unified-auth.guard imports
// @nestjs/graphql, which is not installed in this repository. Stub it so the
// entity enums can load; nothing here touches GraphQL.
jest.mock('@nestjs/graphql', () => ({ GqlExecutionContext: { create: jest.fn() } }), {
  virtual: true,
});

import { BadRequestException } from '@nestjs/common';
import { Signal, SignalOutcome, SignalType } from '../entities/signal.entity';
import {
  aggregateSignals,
  ProviderPerformanceSnapshotService,
} from './provider-performance-snapshot.service';
import { ProviderPerformanceWindowSnapshot } from './provider-performance-window-snapshot.entity';
import { SnapshotWindowType } from './snapshot-window';
import { GenerateProviderPerformanceSnapshotsJob } from './generate-provider-performance-snapshots.job';

const PROVIDER = '11111111-1111-4111-8111-111111111111';
const OTHER_PROVIDER = '22222222-2222-4222-8222-222222222222';

function signal(overrides: Partial<Signal>): Signal {
  return {
    id: Math.random().toString(36).slice(2),
    providerId: PROVIDER,
    type: SignalType.BUY,
    outcome: SignalOutcome.PENDING,
    entryPrice: '100',
    closePrice: null,
    copiersCount: 0,
    createdAt: new Date('2026-03-01T00:00:00Z'),
    closedAt: null,
    ...overrides,
  } as Signal;
}

/**
 * In-memory snapshot table honouring the unique key and the
 * `ON CONFLICT … DO UPDATE … WHERE as_of < EXCLUDED.as_of` rule.
 */
function makeSnapshotRepo() {
  const rows: ProviderPerformanceWindowSnapshot[] = [];
  const keyOf = (r: { providerId: string; windowType: string; windowStart: Date }) =>
    `${r.providerId}|${r.windowType}|${new Date(r.windowStart).toISOString()}`;
  let writes = 0;

  const repo = {
    rows,
    get writes() {
      return writes;
    },
    findOne: jest.fn(async ({ where }: any) => {
      const row = rows.find((r) => keyOf(r) === keyOf(where));
      return row ? { ...row } : null;
    }),
    query: jest.fn(async (_sql: string, p: any[]) => {
      const incoming = {
        providerId: p[0],
        windowType: p[1],
        windowStart: new Date(p[2]),
        windowEnd: new Date(p[3]),
        asOf: new Date(p[4]),
        isComplete: p[5],
        signalsPublished: p[6],
        signalsResolved: p[7],
        successfulSignals: p[8],
        failedSignals: p[9],
        expiredSignals: p[10],
        manuallyClosedSignals: p[11],
        successRate: p[12],
        avgReturnPct: p[13],
        bestReturnPct: p[14],
        worstReturnPct: p[15],
        totalCopiers: p[16],
      } as ProviderPerformanceWindowSnapshot;
      if (incoming.windowEnd <= incoming.windowStart) throw new Error('CHK bounds');
      if (incoming.asOf < incoming.windowStart || incoming.asOf > incoming.windowEnd) {
        throw new Error('CHK as_of');
      }
      const index = rows.findIndex((r) => keyOf(r) === keyOf(incoming));
      if (index === -1) {
        rows.push({ ...incoming, id: `snap-${rows.length + 1}` });
        writes++;
      } else if (rows[index].asOf.getTime() < incoming.asOf.getTime()) {
        rows[index] = { ...rows[index], ...incoming, id: rows[index].id };
        writes++;
      }
      return [];
    }),
    createQueryBuilder: jest.fn(),
  };
  return repo;
}

function makeSignalRepo(signals: Signal[]) {
  const qb: any = {
    select: jest.fn(() => qb),
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getMany: jest.fn(async () => signals.filter((s) => s.providerId === qb.providerId)),
    getRawMany: jest.fn(async () =>
      [...new Set(signals.map((s) => s.providerId))].map((providerId) => ({ providerId })),
    ),
  };
  qb.where.mockImplementation((_sql: string, params?: { providerId?: string }) => {
    qb.providerId = params?.providerId;
    return qb;
  });
  return { createQueryBuilder: jest.fn(() => qb), qb };
}

function build(signals: Signal[] = []) {
  const snapshots = makeSnapshotRepo();
  const signalRepo = makeSignalRepo(signals);
  const service = new ProviderPerformanceSnapshotService(snapshots as any, signalRepo as any);
  return { service, snapshots, signalRepo };
}

const NOW = new Date('2026-03-10T12:00:00Z');

describe('ProviderPerformanceSnapshotService (#1620)', () => {
  describe('validation', () => {
    const { service } = build();

    it.each([
      [{ providerId: 'not-a-uuid' }, 'providerId'],
      [{ windowType: 'year' }, 'windowType'],
      [{ windowStart: '2026-03-08T05:00:00Z' }, 'not a day boundary'],
      [{ windowStart: '2026-03-08T00:00:00' }, 'explicit UTC offset'],
      [{ asOf: '2026-03-11T00:00:00Z' }, 'in the future'],
      [{ windowStart: '2026-03-09', asOf: '2026-03-08T12:00:00Z' }, 'before the window start'],
    ])('rejects %j', async (override, message) => {
      await expect(
        service.generate(
          { providerId: PROVIDER, windowType: SnapshotWindowType.DAY, ...(override as any) },
          NOW,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(() =>
        service.resolve(
          { providerId: PROVIDER, windowType: SnapshotWindowType.DAY, ...(override as any) },
          NOW,
        ),
      ).toThrow(message);
    });

    it('defaults to the window containing asOf and clamps asOf to the window end', () => {
      const open = service.resolve({ providerId: PROVIDER, windowType: SnapshotWindowType.DAY }, NOW);
      expect(open.window.start.toISOString()).toBe('2026-03-10T00:00:00.000Z');
      expect(open.asOf.toISOString()).toBe(NOW.toISOString());

      const closed = service.resolve(
        {
          providerId: PROVIDER,
          windowType: SnapshotWindowType.WEEK,
          windowStart: '2026-03-02T00:00:00+00:00',
        },
        NOW,
      );
      expect(closed.window.end.toISOString()).toBe('2026-03-09T00:00:00.000Z');
      expect(closed.asOf.toISOString()).toBe('2026-03-09T00:00:00.000Z');
    });

    it('accepts an asOf expressed in another offset and normalises it to UTC', () => {
      const { window, asOf } = service.resolve(
        {
          providerId: PROVIDER,
          windowType: SnapshotWindowType.DAY,
          asOf: '2026-03-09T21:00:00-05:00', // 2026-03-10T02:00Z
        },
        NOW,
      );
      expect(window.start.toISOString()).toBe('2026-03-10T00:00:00.000Z');
      expect(asOf.toISOString()).toBe('2026-03-10T02:00:00.000Z');
    });
  });

  describe('aggregation', () => {
    it('counts only activity in [windowStart, asOf)', () => {
      const start = new Date('2026-03-09T00:00:00Z');
      const asOf = new Date('2026-03-10T00:00:00Z');
      const metrics = aggregateSignals(
        [
          signal({ createdAt: new Date('2026-03-09T00:00:00Z'), copiersCount: 3 }), // at start: in
          signal({ createdAt: new Date('2026-03-09T23:59:59.999Z'), copiersCount: 2 }), // in
          signal({ createdAt: new Date('2026-03-10T00:00:00Z'), copiersCount: 50 }), // at end: out
          signal({ createdAt: new Date('2026-03-08T23:59:59.999Z') }), // before: out
          signal({
            outcome: SignalOutcome.TARGET_HIT,
            closePrice: '110',
            closedAt: new Date('2026-03-09T10:00:00Z'),
          }),
          signal({
            outcome: SignalOutcome.STOP_LOSS_HIT,
            closePrice: '95',
            closedAt: new Date('2026-03-09T11:00:00Z'),
          }),
          signal({
            type: SignalType.SELL,
            outcome: SignalOutcome.TARGET_HIT,
            closePrice: '80',
            closedAt: new Date('2026-03-09T12:00:00Z'),
          }),
          signal({ outcome: SignalOutcome.EXPIRED, closedAt: new Date('2026-03-09T13:00:00Z') }),
          signal({
            outcome: SignalOutcome.MANUALLY_CLOSED,
            closePrice: '100',
            closedAt: new Date('2026-03-09T14:00:00Z'),
          }),
          signal({ outcome: SignalOutcome.CANCELLED, closedAt: new Date('2026-03-09T15:00:00Z') }),
          signal({ outcome: SignalOutcome.TARGET_HIT, closedAt: new Date('2026-03-10T00:00:00Z') }),
        ],
        start,
        asOf,
      );

      expect(metrics).toEqual({
        signalsPublished: 2,
        signalsResolved: 5,
        successfulSignals: 2,
        failedSignals: 1,
        expiredSignals: 1,
        manuallyClosedSignals: 1,
        successRate: '0.4000',
        avgReturnPct: '6.2500', // (10 - 5 + 20 + 0) / 4
        bestReturnPct: '20.0000',
        worstReturnPct: '-5.0000',
        totalCopiers: 5,
      });
    });

    it('returns null returns when nothing was resolved', () => {
      const metrics = aggregateSignals([], new Date(0), new Date(1));
      expect(metrics).toMatchObject({ successRate: '0.0000', avgReturnPct: null });
    });
  });

  describe('generation', () => {
    const resolved = signal({
      outcome: SignalOutcome.TARGET_HIT,
      createdAt: new Date('2026-03-09T01:00:00Z'),
      closePrice: '105',
      closedAt: new Date('2026-03-09T05:00:00Z'),
    });

    it('persists validated boundaries and the as-of time', async () => {
      const { service, snapshots } = build([resolved]);
      const snap = await service.generate(
        { providerId: PROVIDER, windowType: SnapshotWindowType.DAY, windowStart: '2026-03-09' },
        NOW,
      );

      expect(snap).toMatchObject({
        providerId: PROVIDER,
        windowType: 'day',
        isComplete: true,
        signalsPublished: 1,
        successfulSignals: 1,
        avgReturnPct: '5.0000',
      });
      expect(snap.windowStart.toISOString()).toBe('2026-03-09T00:00:00.000Z');
      expect(snap.windowEnd.toISOString()).toBe('2026-03-10T00:00:00.000Z');
      expect(snap.asOf.toISOString()).toBe('2026-03-10T00:00:00.000Z');
      expect(snapshots.rows).toHaveLength(1);
    });

    it('is idempotent: regenerating the same provider/window does not rewrite or duplicate', async () => {
      const { service, snapshots, signalRepo } = build([resolved]);
      const input = {
        providerId: PROVIDER,
        windowType: SnapshotWindowType.DAY,
        windowStart: '2026-03-09T00:00:00Z',
      };

      const first = await service.generate(input, NOW);
      const second = await service.generate(input, NOW);
      const later = await service.generate(input, new Date('2026-04-01T00:00:00Z'));

      expect(second).toEqual(first);
      expect(later).toEqual(first);
      expect(snapshots.rows).toHaveLength(1);
      expect(snapshots.writes).toBe(1);
      // Completed windows are not recomputed at all once stored.
      expect(signalRepo.qb.getMany).toHaveBeenCalledTimes(1);
    });

    it('is idempotent under concurrent generation for the same window', async () => {
      const { service, snapshots } = build([resolved]);
      const input = {
        providerId: PROVIDER,
        windowType: SnapshotWindowType.WEEK,
        windowStart: '2026-03-09T00:00:00Z',
      };

      const results = await Promise.all(
        Array.from({ length: 5 }, () => service.generate(input, NOW)),
      );

      expect(snapshots.rows).toHaveLength(1);
      expect(snapshots.writes).toBe(1);
      expect(new Set(results.map((r) => r.id))).toEqual(new Set(['snap-1']));
    });

    it('advances an open window with a later as-of but never regresses it', async () => {
      const { service, snapshots } = build([
        resolved,
        signal({ createdAt: new Date('2026-03-10T08:00:00Z') }),
      ]);
      const base = { providerId: PROVIDER, windowType: SnapshotWindowType.WEEK };

      const early = await service.generate({ ...base, asOf: '2026-03-10T06:00:00Z' }, NOW);
      expect(early).toMatchObject({ isComplete: false, signalsPublished: 1 });

      const late = await service.generate({ ...base, asOf: '2026-03-10T10:00:00Z' }, NOW);
      expect(late).toMatchObject({ id: early.id, signalsPublished: 2 });
      expect(late.asOf.toISOString()).toBe('2026-03-10T10:00:00.000Z');

      const stale = await service.generate({ ...base, asOf: '2026-03-10T07:00:00Z' }, NOW);
      expect(stale.asOf.toISOString()).toBe('2026-03-10T10:00:00.000Z');
      expect(snapshots.rows).toHaveLength(1);
      expect(snapshots.writes).toBe(2);
    });

    it('keeps providers and window types separate', async () => {
      const { service, snapshots } = build([resolved]);
      await service.generate({ providerId: PROVIDER, windowType: SnapshotWindowType.DAY, windowStart: '2026-03-09' }, NOW);
      await service.generate({ providerId: PROVIDER, windowType: SnapshotWindowType.WEEK, windowStart: '2026-03-09' }, NOW);
      await service.generate({ providerId: OTHER_PROVIDER, windowType: SnapshotWindowType.DAY, windowStart: '2026-03-09' }, NOW);
      expect(snapshots.rows).toHaveLength(3);
    });
  });

  describe('scheduled generation', () => {
    it('generates the last completed window for each active provider and is safe to re-run', async () => {
      const { service, snapshots } = build([
        resolved(PROVIDER),
        resolved(OTHER_PROVIDER),
      ]);
      const job = new GenerateProviderPerformanceSnapshotsJob(service);

      await job.run(NOW);
      await job.run(NOW);

      const keys = snapshots.rows.map((r) => `${r.providerId}:${r.windowType}:${r.windowStart.toISOString()}`);
      expect(keys.sort()).toEqual(
        [
          `${OTHER_PROVIDER}:day:2026-03-09T00:00:00.000Z`,
          `${OTHER_PROVIDER}:month:2026-02-01T00:00:00.000Z`,
          `${OTHER_PROVIDER}:week:2026-03-02T00:00:00.000Z`,
          `${PROVIDER}:day:2026-03-09T00:00:00.000Z`,
          `${PROVIDER}:month:2026-02-01T00:00:00.000Z`,
          `${PROVIDER}:week:2026-03-02T00:00:00.000Z`,
        ].sort(),
      );
      expect(snapshots.rows.every((r) => r.isComplete)).toBe(true);
      expect(snapshots.writes).toBe(6);

      function resolved(providerId: string) {
        return signal({ providerId, createdAt: new Date('2026-03-09T03:00:00Z') });
      }
    });

    it('continues with other providers when one fails', async () => {
      const { service, snapshots } = build([signal({}), signal({ providerId: OTHER_PROVIDER })]);
      snapshots.query.mockRejectedValueOnce(new Error('db down'));
      const result = await service.generateCompletedWindows(SnapshotWindowType.DAY, NOW);
      expect(result).toMatchObject({ generated: 1, failed: 1 });
    });
  });
});
