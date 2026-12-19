import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { QuoteSnapshotService } from './quote-snapshot.service';
import {
  QuoteSourceAttempt,
  TradeQuoteResponse,
  TradeQuoteService,
} from './trade-quote.service';
import { QuoteSnapshot } from './entities/quote-snapshot.entity';

const CREATED_AT = new Date('2026-12-19T10:00:00.000Z');

function quoteResponse(overrides: Partial<TradeQuoteResponse> = {}): TradeQuoteResponse {
  return {
    baseAsset: 'XLM',
    counterAsset: 'USDC',
    side: 'buy',
    amount: '12.50000000',
    price: '2.00000000',
    referencePrice: '1.95000000',
    estimatedTotal: '25.00000000',
    sufficientLiquidity: true,
    generatedAt: CREATED_AT.toISOString(),
    source: {
      selected: 'horizon-orderbook',
      preferred: 'horizon-orderbook',
      fallback: false,
      fallbackReason: null,
      quotedAt: CREATED_AT.toISOString(),
      attempts: [{ source: 'horizon-orderbook', outcome: 'selected' }],
    },
    ...overrides,
  };
}

function makeRow(overrides: Partial<QuoteSnapshot> = {}): QuoteSnapshot {
  const response = quoteResponse();
  const base = {
    id: 'snap-1',
    walletAddress: 'G-WALLET-1',
    intentId: 'intent-1',
    baseAsset: response.baseAsset,
    counterAsset: response.counterAsset,
    side: response.side,
    amount: response.amount,
    feeAmount: '0.25000000',
    price: response.price,
    referencePrice: response.referencePrice,
    estimatedTotal: response.estimatedTotal,
    sufficientLiquidity: response.sufficientLiquidity,
    quoteGeneratedAt: response.generatedAt,
    sourceSelected: response.source.selected,
    sourcePreferred: response.source.preferred,
    sourceFallback: response.source.fallback,
    sourceFallbackReason: response.source.fallbackReason,
    sourceQuotedAt: response.source.quotedAt,
    sourceAttempts: response.source.attempts as QuoteSourceAttempt[],
    response,
    expiresAt: new Date('2026-12-19T10:01:00.000Z'),
    createdAt: CREATED_AT,
    ...overrides,
  };
  return base as QuoteSnapshot;
}

function createRepo() {
  const rows: QuoteSnapshot[] = [];
  const repo = {
    rows,
    create: jest.fn((value: Partial<QuoteSnapshot>) => value),
    save: jest.fn(async (value: Partial<QuoteSnapshot>) => {
      const saved = { ...value, id: value.id ?? `snap-${rows.length + 1}` } as QuoteSnapshot;
      rows.push(saved);
      return saved;
    }),
    find: jest.fn(async (options: any) => {
      const where = options?.where ?? {};
      const matches = rows.filter((row) =>
        Object.entries(where).every(([key, value]) => (row as any)[key] === value),
      );
      return [...matches].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    }),
    findOne: jest.fn(async (options: any) => {
      const where = options?.where ?? {};
      return (
        rows.find((row) =>
          Object.entries(where).every(([key, value]) => (row as any)[key] === value),
        ) ?? null
      );
    }),
  };
  return repo;
}

describe('QuoteSnapshotService', () => {
  let repo: ReturnType<typeof createRepo>;
  let quotes: { getQuote: jest.Mock };
  let service: QuoteSnapshotService;

  beforeEach(() => {
    repo = createRepo();
    quotes = {
      getQuote: jest.fn(async (_request: unknown, now: () => Date) => quoteResponse({
        generatedAt: now().toISOString(),
        source: {
          selected: 'horizon-orderbook',
          preferred: 'horizon-orderbook',
          fallback: false,
          fallbackReason: null,
          quotedAt: now().toISOString(),
          attempts: [{ source: 'horizon-orderbook', outcome: 'selected' }],
        },
      })),
    };
    service = new QuoteSnapshotService(
      repo as any,
      quotes as unknown as TradeQuoteService,
    );
  });

  it('persists exact quote inputs, response, fee, source, timestamps and expiry', async () => {
    const dto = {
      baseAsset: 'XLM',
      counterAsset: 'USDC',
      side: 'buy' as const,
      amount: 12.5,
      intentId: 'intent-1',
      feeAmount: '0.25000000',
      ttlSeconds: 60,
    };

    const result = await service.createSnapshot('G-WALLET-1', dto, () => CREATED_AT);

    expect(quotes.getQuote).toHaveBeenCalledTimes(1);
    const [request, clock] = quotes.getQuote.mock.calls[0];
    expect(request).toEqual({
      baseAsset: 'XLM',
      counterAsset: 'USDC',
      side: 'buy',
      amount: 12.5,
    });
    expect(clock()).toEqual(CREATED_AT);

    expect(repo.save).toHaveBeenCalledTimes(1);
    const stored = repo.save.mock.calls[0][0];
    expect(stored.walletAddress).toBe('G-WALLET-1');
    expect(stored.intentId).toBe('intent-1');
    expect(stored.feeAmount).toBe('0.25000000');
    expect(stored.amount).toBe('12.50000000');
    expect(stored.price).toBe('2.00000000');
    expect(stored.referencePrice).toBe('1.95000000');
    expect(stored.estimatedTotal).toBe('25.00000000');
    expect(stored.sufficientLiquidity).toBe(true);
    expect(stored.sourceSelected).toBe('horizon-orderbook');
    expect(stored.sourcePreferred).toBe('horizon-orderbook');
    expect(stored.sourceFallback).toBe(false);
    expect(stored.sourceQuotedAt).toBe(CREATED_AT.toISOString());
    expect(stored.expiresAt).toEqual(new Date('2026-12-19T10:01:00.000Z'));
    expect(stored.createdAt).toEqual(CREATED_AT);
    expect(stored.response.price).toBe('2.00000000');
    expect(stored.response.generatedAt).toBe(CREATED_AT.toISOString());

    expect(result.status).toBe('valid');
    expect(result.usable).toBe(true);
    expect(result.stale).toBe(false);
    expect(result.feeAmount).toBe('0.25000000');
    expect(result.createdAt).toBe(CREATED_AT.toISOString());
    expect(result.expiresAt).toBe('2026-12-19T10:01:00.000Z');
    expect(result.source).toEqual(stored.response.source);
  });

  it('defaults fee to zero, ttl to 30 seconds, and intent id to null', async () => {
    const result = await service.createSnapshot(
      'G-WALLET-1',
      { baseAsset: 'XLM', counterAsset: 'USDC', side: 'sell', amount: 1 },
      () => CREATED_AT,
    );

    expect(repo.save.mock.calls[0][0].feeAmount).toBe('0');
    expect(repo.save.mock.calls[0][0].intentId).toBeNull();
    expect(result.feeAmount).toBe('0');
    expect(result.intentId).toBeNull();
    expect(result.expiresAt).toBe('2026-12-19T10:00:30.000Z');
  });

  it('marks a snapshot stale at and after its expiry, but valid just before', async () => {
    const created = await service.createSnapshot(
      'G-WALLET-1',
      { baseAsset: 'XLM', counterAsset: 'USDC', side: 'buy', amount: 1, ttlSeconds: 30 },
      () => CREATED_AT,
    );

    const justBefore = await service.getSnapshot(
      'G-WALLET-1',
      created.id,
      () => new Date('2026-12-19T10:00:29.999Z'),
    );
    expect(justBefore.status).toBe('valid');
    expect(justBefore.usable).toBe(true);
    expect(justBefore.stale).toBe(false);

    const atExpiry = await service.getSnapshot(
      'G-WALLET-1',
      created.id,
      () => new Date('2026-12-19T10:00:30.000Z'),
    );
    expect(atExpiry.status).toBe('stale');
    expect(atExpiry.usable).toBe(false);
    expect(atExpiry.stale).toBe(true);

    const afterExpiry = await service.getSnapshot(
      'G-WALLET-1',
      created.id,
      () => new Date('2026-12-19T10:05:00.000Z'),
    );
    expect(afterExpiry.status).toBe('stale');
    expect(afterExpiry.usable).toBe(false);
  });

  it('reports snapshots without usable quote source data as unavailable', async () => {
    repo.rows.push(
      makeRow({
        response: quoteResponse({ price: '' }),
      }),
    );
    repo.rows.push(
      makeRow({
        id: 'snap-2',
        response: quoteResponse({ source: undefined as any }),
      }),
    );

    const missingPrice = await service.getSnapshot(
      'G-WALLET-1',
      'snap-1',
      () => CREATED_AT,
    );
    expect(missingPrice.status).toBe('unavailable');
    expect(missingPrice.usable).toBe(false);
    expect(missingPrice.stale).toBe(false);

    const missingSource = await service.getSnapshot(
      'G-WALLET-1',
      'snap-2',
      () => CREATED_AT,
    );
    expect(missingSource.status).toBe('unavailable');
  });

  it('does not persist a snapshot when the quote service is unavailable', async () => {
    quotes.getQuote.mockRejectedValueOnce(
      new ServiceUnavailableException({ code: 'QUOTE_SOURCES_UNAVAILABLE' }),
    );

    await expect(
      service.createSnapshot(
        'G-WALLET-1',
        { baseAsset: 'XLM', counterAsset: 'USDC', side: 'buy', amount: 1 },
        () => CREATED_AT,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.rows).toHaveLength(0);
  });

  it('scopes reads to the owning wallet and returns 404 for other wallets', async () => {
    const created = await service.createSnapshot(
      'G-WALLET-1',
      { baseAsset: 'XLM', counterAsset: 'USDC', side: 'buy', amount: 1, intentId: 'intent-1' },
      () => CREATED_AT,
    );

    await expect(
      service.getSnapshot('G-WALLET-2', created.id, () => CREATED_AT),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: created.id, walletAddress: 'G-WALLET-2' },
    });

    await expect(
      service.getSnapshot('G-WALLET-1', 'missing', () => CREATED_AT),
    ).rejects.toBeInstanceOf(NotFoundException);

    const owned = await service.getSnapshot('G-WALLET-1', created.id, () => CREATED_AT);
    expect(owned.id).toBe(created.id);
  });

  it('lists snapshots for a wallet and filters by intent id', async () => {
    repo.rows.push(makeRow({ id: 'snap-a', intentId: 'intent-a', createdAt: CREATED_AT }));
    repo.rows.push(
      makeRow({
        id: 'snap-b',
        intentId: 'intent-b',
        createdAt: new Date('2026-12-19T10:00:05.000Z'),
      }),
    );
    repo.rows.push(
      makeRow({
        id: 'snap-c',
        walletAddress: 'G-WALLET-2',
        intentId: 'intent-a',
        createdAt: new Date('2026-12-19T10:00:06.000Z'),
      }),
    );

    const all = await service.listSnapshots('G-WALLET-1', undefined, () => CREATED_AT);
    expect(all.map((item) => item.id)).toEqual(['snap-b', 'snap-a']);
    expect(repo.find).toHaveBeenLastCalledWith({
      where: { walletAddress: 'G-WALLET-1' },
      order: { createdAt: 'DESC' },
    });

    const filtered = await service.listSnapshots(
      'G-WALLET-1',
      'intent-a',
      () => CREATED_AT,
    );
    expect(filtered.map((item) => item.id)).toEqual(['snap-a']);
    expect(repo.find).toHaveBeenLastCalledWith({
      where: { walletAddress: 'G-WALLET-1', intentId: 'intent-a' },
      order: { createdAt: 'DESC' },
    });
  });

  it('appends a new snapshot for the same intent without rewriting earlier history', async () => {
    const first = await service.createSnapshot(
      'G-WALLET-1',
      { baseAsset: 'XLM', counterAsset: 'USDC', side: 'buy', amount: 1, intentId: 'intent-1' },
      () => CREATED_AT,
    );
    const second = await service.createSnapshot(
      'G-WALLET-1',
      { baseAsset: 'XLM', counterAsset: 'USDC', side: 'buy', amount: 2, intentId: 'intent-1' },
      () => new Date('2026-12-19T10:00:10.000Z'),
    );

    expect(second.id).not.toBe(first.id);
    const history = await service.listSnapshots(
      'G-WALLET-1',
      'intent-1',
      () => CREATED_AT,
    );
    expect(history).toHaveLength(2);
    expect(history[0].id).toBe(second.id);
    expect(history[0].amount).toBe('2.00000000');
    expect(history[1].id).toBe(first.id);
    expect(history[1].amount).toBe('1.00000000');
  });
});
