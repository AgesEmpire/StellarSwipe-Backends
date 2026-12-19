import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { StellarBackfillService } from './stellar-backfill.service';
import {
  BACKFILL_ACCOUNT_EFFECT_EVENT,
  BACKFILL_ACCOUNT_TRANSACTION_EVENT,
  BACKFILL_CONTRACT_EVENT,
  BACKFILL_PROGRESS_EVENT,
  BackfillPage,
  BackfillPageRequest,
  compareBackfillCursors,
} from './backfill.types';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHarness(options: {
  checkpoints?: Record<string, string>;
  fetchPage?: jest.Mock;
  sleep?: jest.Mock;
} = {}) {
  const store = new Map<string, string>(Object.entries(options.checkpoints ?? {}));
  const repo = {
    findOne: jest.fn(async ({ where }: any) => {
      if (!store.has(where.key)) return null;
      return { key: where.key, cursor: store.get(where.key) };
    }),
    upsert: jest.fn(async (value: any) => {
      store.set(value.key, value.cursor);
      return value;
    }),
  };
  const fetcher = {
    fetchPage: options.fetchPage ?? jest.fn(async () => ({ records: [] })),
  };
  const events = { emit: jest.fn() };
  const sleep = options.sleep ?? jest.fn(async () => undefined);
  const service = new StellarBackfillService(
    repo as any,
    fetcher as any,
    events as any,
    sleep as any,
  );
  return { service, repo, fetcher, events, sleep, store };
}

function emitted(events: { emit: jest.Mock }, topic: string): any[] {
  return events.emit.mock.calls
    .filter(([name]: any[]) => name === topic)
    .map(([, payload]: any[]) => payload);
}

describe('StellarBackfillService', () => {
  it('bounds concurrent ranges to the configured concurrency', async () => {
    const pending: Array<{ request: BackfillPageRequest; resolve: (page: BackfillPage) => void }> = [];
    const fetchPage = jest.fn(
      (request: BackfillPageRequest) =>
        new Promise<BackfillPage>((resolve) => {
          pending.push({ request, resolve });
        }),
    );
    const { service } = createHarness({ fetchPage });
    const dto = {
      jobId: 'concurrency-job',
      concurrency: 2,
      pageSize: 1,
      maxPagesPerRange: 5,
      ranges: [
        { id: 'a', source: 'account_transactions' as const, target: 'GA' },
        { id: 'b', source: 'account_transactions' as const, target: 'GB' },
        { id: 'c', source: 'account_transactions' as const, target: 'GC' },
      ],
    };

    const runPromise = service.runJob(dto);
    await flush();

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(pending.map((item) => item.request.range.id).sort()).toEqual(['a', 'b']);

    pending[0].resolve({ records: [] });
    await flush();
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(pending[2].request.range.id).toBe('c');

    pending[1].resolve({ records: [] });
    pending[2].resolve({ records: [] });
    const result = await runPromise;

    expect(result.status).toBe('completed');
    expect(result.ranges.every((range) => range.status === 'completed')).toBe(true);
  });

  it('persists checkpoints, dispatches Horizon transaction events and stops at toCursor', async () => {
    const fetchPage = jest.fn(async () => ({
      records: [
        {
          pagingToken: '11',
          payload: {
            id: 'tx-11',
            successful: true,
            hash: 'hash-11',
            ledger: 50,
            created_at: '2026-12-19T10:00:00Z',
            source_account: 'GACCOUNT',
          },
        },
        { pagingToken: '12', payload: { id: 'tx-12', successful: true, hash: 'hash-12', ledger: 51 } },
        { pagingToken: '13', payload: { id: 'tx-13', successful: true, hash: 'hash-13', ledger: 52 } },
      ],
    }));
    const { service, repo, events, store } = createHarness({ fetchPage });

    const result = await service.runJob({
      jobId: 'page-job',
      pageSize: 2,
      maxRetries: 0,
      ranges: [
        {
          id: 'r1',
          source: 'account_transactions',
          target: 'GACCOUNT',
          fromCursor: '10',
          toCursor: '12',
        },
      ],
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: '10', pageSize: 2 }),
    );
    expect(result.status).toBe('completed');
    expect(result.totalPagesProcessed).toBe(1);
    expect(result.totalEventsProcessed).toBe(2);
    expect(result.ranges[0]).toMatchObject({
      status: 'completed',
      startCursor: '10',
      currentCursor: '12',
      endCursor: '12',
      eventsProcessed: 2,
      pagesProcessed: 1,
    });
    expect(repo.upsert).toHaveBeenCalledWith(
      { key: 'backfill:page-job:r1', cursor: '12' },
      ['key'],
    );
    expect(store.get('backfill:page-job:r1')).toBe('12');

    const dispatched = emitted(events, BACKFILL_ACCOUNT_TRANSACTION_EVENT);
    expect(dispatched).toHaveLength(2);
    expect(dispatched[0]).toMatchObject({
      accountId: 'GACCOUNT',
      source: 'backfill',
      event: {
        id: 'tx-11',
        paging_token: '11',
        successful: true,
        hash: 'hash-11',
        ledger: 50,
        type: 'transaction',
      },
    });
    expect(emitted(events, BACKFILL_PROGRESS_EVENT).length).toBeGreaterThan(0);
  });

  it('resumes from a stored checkpoint and dispatches effect events', async () => {
    const fetchPage = jest
      .fn()
      .mockResolvedValueOnce({
        records: [
          {
            pagingToken: '106',
            payload: {
              id: 'effect-106',
              transaction_hash: 'hash-106',
              account: 'GACCOUNT',
              created_at: '2026-12-19T10:00:00Z',
            },
          },
        ],
      })
      .mockResolvedValueOnce({ records: [] });
    const { service, repo, events } = createHarness({
      checkpoints: { 'backfill:resume-job:r1': '105' },
      fetchPage,
    });

    const result = await service.runJob({
      jobId: 'resume-job',
      pageSize: 1,
      maxRetries: 0,
      ranges: [
        {
          id: 'r1',
          source: 'account_effects',
          target: 'GACCOUNT',
          fromCursor: '100',
          toCursor: '110',
        },
      ],
    });

    expect(fetchPage.mock.calls.map(([request]) => request.cursor)).toEqual(['105', '106']);
    expect(result.status).toBe('completed');
    expect(result.ranges[0]).toMatchObject({
      resumedFromCheckpoint: true,
      currentCursor: '106',
      eventsProcessed: 1,
    });
    expect(repo.upsert).toHaveBeenCalledWith(
      { key: 'backfill:resume-job:r1', cursor: '106' },
      ['key'],
    );
    expect(emitted(events, BACKFILL_ACCOUNT_EFFECT_EVENT)[0]).toMatchObject({
      accountId: 'GACCOUNT',
      source: 'backfill',
      event: {
        paging_token: '106',
        hash: 'hash-106',
        type: 'effect',
      },
    });
  });

  it('honours Retry-After on 429 responses before retrying a page', async () => {
    const fetchPage = jest
      .fn()
      .mockRejectedValueOnce({ status: 429, response: { headers: { 'retry-after': '2' } } })
      .mockResolvedValueOnce({ records: [] });
    const sleep = jest.fn(async () => undefined);
    const { service } = createHarness({ fetchPage, sleep });

    const result = await service.runJob({
      jobId: 'rate-job',
      maxRetries: 2,
      retryBaseDelayMs: 100,
      ranges: [{ id: 'r1', source: 'account_transactions', target: 'GACCOUNT' }],
    });

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(result.status).toBe('completed');
    expect(result.ranges[0]).toMatchObject({ attempts: 2, retries: 1 });
  });

  it('uses exponential backoff for retryable 5xx failures', async () => {
    const fetchPage = jest
      .fn()
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 502 })
      .mockResolvedValueOnce({ records: [] });
    const sleep = jest.fn(async () => undefined);
    const { service } = createHarness({ fetchPage, sleep });

    const result = await service.runJob({
      jobId: 'backoff-job',
      maxRetries: 2,
      retryBaseDelayMs: 100,
      ranges: [{ id: 'r1', source: 'account_transactions', target: 'GACCOUNT' }],
    });

    expect(sleep.mock.calls.map(([delay]) => delay)).toEqual([100, 200]);
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(result.status).toBe('completed');
    expect(result.ranges[0]).toMatchObject({ attempts: 3, retries: 2 });
  });

  it('reports per-range failures without stopping other ranges', async () => {
    const fetchPage = jest.fn(async (request: BackfillPageRequest) => {
      if (request.range.id === 'bad') {
        throw new Error('upstream exploded');
      }
      return { records: [] };
    });
    const { service } = createHarness({ fetchPage });

    const result = await service.runJob({
      jobId: 'errors-job',
      concurrency: 2,
      maxRetries: 0,
      ranges: [
        { id: 'bad', source: 'account_transactions', target: 'G-BAD' },
        { id: 'good', source: 'account_transactions', target: 'G-GOOD' },
      ],
    });

    expect(result.status).toBe('completed_with_errors');
    expect(result.errors).toEqual([{ rangeId: 'bad', message: 'upstream exploded' }]);
    const bad = result.ranges.find((range) => range.id === 'bad');
    const good = result.ranges.find((range) => range.id === 'good');
    expect(bad).toMatchObject({ status: 'failed', error: 'upstream exploded' });
    expect(good).toMatchObject({ status: 'completed', error: null });
    expect(fetchPage).toHaveBeenCalledWith(
      expect.objectContaining({ range: expect.objectContaining({ id: 'bad' }) }),
    );
  });

  it('pauses at maxPagesPerRange and resumes from the checkpoint with the same job id', async () => {
    const fetchPage = jest
      .fn()
      .mockResolvedValueOnce({
        records: [{ pagingToken: '2', payload: { id: 'tx-2', successful: true, hash: 'h2' } }],
      })
      .mockResolvedValueOnce({ records: [] });
    const { service, store } = createHarness({ fetchPage });
    const dto = {
      jobId: 'pause-job',
      pageSize: 1,
      maxPagesPerRange: 1,
      maxRetries: 0,
      ranges: [
        {
          id: 'r1',
          source: 'account_transactions' as const,
          target: 'GACCOUNT',
          fromCursor: '1',
        },
      ],
    };

    const first = await service.runJob(dto);
    expect(first.status).toBe('paused');
    expect(first.ranges[0]).toMatchObject({
      status: 'paused',
      currentCursor: '2',
      pagesProcessed: 1,
    });
    expect(store.get('backfill:pause-job:r1')).toBe('2');

    await flush();
    const second = await service.runJob(dto);
    expect(fetchPage.mock.calls.map(([request]) => request.cursor)).toEqual(['1', '2']);
    expect(second.status).toBe('completed');
    expect(second.ranges[0]).toMatchObject({
      status: 'completed',
      resumedFromCheckpoint: true,
      currentCursor: '2',
      pagesProcessed: 2,
    });
  });

  it('cancels a running job between pages', async () => {
    const gate = deferred<BackfillPage>();
    const fetchPage = jest.fn(async () => gate.promise);
    const { service } = createHarness({ fetchPage });

    const runPromise = service.runJob({
      jobId: 'cancel-job',
      pageSize: 1,
      maxPagesPerRange: 5,
      maxRetries: 0,
      ranges: [{ id: 'r1', source: 'account_transactions', target: 'GACCOUNT' }],
    });
    await flush();
    expect(fetchPage).toHaveBeenCalledTimes(1);

    const cancelling = service.cancelJob('cancel-job');
    expect(cancelling.status).toBe('cancelling');
    expect(cancelling.cancelRequested).toBe(true);

    gate.resolve({
      records: [{ pagingToken: '5', payload: { id: 'tx-5', successful: true, hash: 'h5' } }],
    });
    const result = await runPromise;

    expect(result.status).toBe('cancelled');
    expect(result.ranges[0].status).toBe('cancelled');
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('dispatches contract events and requires a cursor or ledger start for new ranges', async () => {
    const fetchPage = jest.fn(async () => ({
      records: [{ pagingToken: '7', payload: { contractId: 'CCONTRACT', topic: [], value: 'v' } }],
    }));
    const { service, events } = createHarness({ fetchPage });

    const result = await service.runJob({
      jobId: 'contract-job',
      pageSize: 2,
      maxRetries: 0,
      ranges: [
        {
          id: 'c1',
          source: 'contract_events',
          target: 'CCONTRACT',
          fromLedger: 100,
        },
      ],
    });

    expect(result.status).toBe('completed');
    expect(fetchPage.mock.calls[0][0].range.fromLedger).toBe(100);
    expect(emitted(events, BACKFILL_CONTRACT_EVENT)[0]).toMatchObject({
      contractId: 'CCONTRACT',
      pagingToken: '7',
      source: 'backfill',
    });

    const missing = await service.runJob({
      jobId: 'contract-missing-start',
      maxRetries: 0,
      ranges: [{ id: 'c2', source: 'contract_events', target: 'CCONTRACT' }],
    });
    expect(missing.status).toBe('completed_with_errors');
    expect(missing.ranges[0].status).toBe('failed');
    expect(missing.ranges[0].error).toContain('fromCursor');
  });

  it('validates ranges, options and job lifecycle errors', async () => {
    const fetchPage = jest.fn(async () => ({ records: [] }));
    const { service } = createHarness({ fetchPage });

    expect(() =>
      service.startJob({ jobId: 'invalid-empty', ranges: [] } as any),
    ).toThrow(BadRequestException);
    expect(() =>
      service.startJob({
        jobId: 'invalid-dup',
        ranges: [
          { id: 'same', source: 'account_transactions', target: 'GA' },
          { id: 'same', source: 'account_transactions', target: 'GB' },
        ],
      } as any),
    ).toThrow(BadRequestException);
    expect(() =>
      service.startJob({
        jobId: 'invalid-range',
        ranges: [
          {
            id: 'r1',
            source: 'account_transactions',
            target: 'GA',
            fromCursor: '20',
            toCursor: '10',
          },
        ],
      } as any),
    ).toThrow(BadRequestException);
    expect(() =>
      service.startJob({
        jobId: 'invalid-page-size',
        pageSize: 999,
        ranges: [{ id: 'r1', source: 'account_transactions', target: 'GA' }],
      } as any),
    ).toThrow(BadRequestException);

    await service.runJob({
      jobId: 'done-job',
      maxRetries: 0,
      ranges: [{ id: 'r1', source: 'account_transactions', target: 'GA' }],
    });
    await expect(
      service.runJob({
        jobId: 'done-job',
        ranges: [{ id: 'r1', source: 'account_transactions', target: 'GA' }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(() => service.getJob('missing')).toThrow(NotFoundException);
    expect(() => service.cancelJob('missing')).toThrow(NotFoundException);
    expect(() => service.cancelJob('done-job')).toThrow(ConflictException);
  });

  it('orders numeric and opaque cursors safely', () => {
    expect(compareBackfillCursors('10', '2')).toBe(1);
    expect(compareBackfillCursors('100-2', '100-10')).toBe(-1);
    expect(compareBackfillCursors('100-2', '100-2')).toBe(0);
    expect(compareBackfillCursors('event-b', 'event-a')).toBe(1);
  });
});
