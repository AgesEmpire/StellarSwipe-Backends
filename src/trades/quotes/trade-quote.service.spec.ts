import { ServiceUnavailableException } from '@nestjs/common';
import {
  MarketQuote,
  TRADE_QUOTE_SOURCE_TIMEOUT_MS,
  TradeQuoteRequest,
  TradeQuoteService,
  TradeQuoteSource,
  toPublicSourceId,
} from './trade-quote.service';

const request: TradeQuoteRequest = {
  baseAsset: 'XLM',
  counterAsset: 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  side: 'buy',
  amount: 100,
};
const observedAt = new Date('2026-12-18T09:59:58Z');
const now = () => new Date('2026-12-18T10:00:00Z');

const quote = (price: number): MarketQuote => ({
  price,
  referencePrice: price,
  sufficientLiquidity: true,
  observedAt,
});

const source = (id: string, impl: TradeQuoteSource['quote']): TradeQuoteSource => ({
  id,
  quote: jest.fn(impl),
});

// Simulates a provider failure whose raw message carries secrets and hosts.
const leakyError = () =>
  new Error('GET https://user:s3cret@10.0.3.7:8000/order_book?api_key=abc failed: ECONNREFUSED');

const SENSITIVE = /s3cret|api_key|10\.0\.3\.7|https?:\/\/|ECONNREFUSED/;

describe('TradeQuoteService (#1618)', () => {
  it('uses the preferred source when it is available', async () => {
    const preferred = source('horizon-orderbook', async () => quote(0.12));
    const fallback = source('horizon-recent-trades', async () => quote(0.11));
    const service = new TradeQuoteService([preferred, fallback]);

    const result = await service.getQuote(request, now);

    expect(result.price).toBe('0.12000000');
    expect(result.estimatedTotal).toBe('12.00000000');
    expect(result.source).toEqual({
      selected: 'horizon-orderbook',
      preferred: 'horizon-orderbook',
      fallback: false,
      fallbackReason: null,
      quotedAt: observedAt.toISOString(),
      attempts: [{ source: 'horizon-orderbook', outcome: 'selected' }],
    });
    expect(fallback.quote).not.toHaveBeenCalled();
  });

  it('falls back when the preferred source fails and reports why', async () => {
    const preferred = source('horizon-orderbook', async () => {
      throw leakyError();
    });
    const fallback = source('horizon-recent-trades', async () => quote(0.11));
    const service = new TradeQuoteService([preferred, fallback]);

    const result = await service.getQuote(request, now);

    expect(result.price).toBe('0.11000000');
    expect(result.source).toMatchObject({
      selected: 'horizon-recent-trades',
      preferred: 'horizon-orderbook',
      fallback: true,
      fallbackReason: 'error',
      quotedAt: observedAt.toISOString(),
      attempts: [
        { source: 'horizon-orderbook', outcome: 'error' },
        { source: 'horizon-recent-trades', outcome: 'selected' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(SENSITIVE);
  });

  it('falls back when the preferred source has no data', async () => {
    const service = new TradeQuoteService([
      source('horizon-orderbook', async () => null),
      source('horizon-recent-trades', async () => quote(0.11)),
    ]);
    const result = await service.getQuote(request, now);
    expect(result.source.fallback).toBe(true);
    expect(result.source.fallbackReason).toBe('no_data');
  });

  it('falls back when the preferred source times out', async () => {
    jest.useFakeTimers();
    try {
      const service = new TradeQuoteService([
        source('horizon-orderbook', () => new Promise(() => undefined)),
        source('horizon-recent-trades', async () => quote(0.11)),
      ]);
      const pending = service.getQuote(request, now);
      await jest.advanceTimersByTimeAsync(TRADE_QUOTE_SOURCE_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.source.selected).toBe('horizon-recent-trades');
      expect(result.source.fallbackReason).toBe('timeout');
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns 503 with sanitized details when all sources fail', async () => {
    const service = new TradeQuoteService([
      source('horizon-orderbook', async () => {
        throw leakyError();
      }),
      source('horizon-recent-trades', async () => null),
    ]);

    const error = await service.getQuote(request, now).catch((e) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const body = error.getResponse();
    expect(body).toMatchObject({
      code: 'QUOTE_SOURCES_UNAVAILABLE',
      source: {
        preferred: 'horizon-orderbook',
        fallback: true,
        checkedAt: now().toISOString(),
        attempts: [
          { source: 'horizon-orderbook', outcome: 'error' },
          { source: 'horizon-recent-trades', outcome: 'no_data' },
        ],
      },
    });
    expect(JSON.stringify(body)).not.toMatch(SENSITIVE);
  });

  it('never exposes hosts or credentials embedded in a source ID', async () => {
    const service = new TradeQuoteService([
      source('horizon-orderbook:https://user:s3cret@10.0.3.7:8000', async () => quote(0.12)),
    ]);
    const result = await service.getQuote(request, now);
    expect(result.source.selected).toBe('horizon-orderbook');
    expect(JSON.stringify(result)).not.toMatch(SENSITIVE);
  });

  it('reduces arbitrary labels to safe public IDs', () => {
    expect(toPublicSourceId('Horizon-Orderbook')).toBe('horizon-orderbook');
    expect(toPublicSourceId('https://10.0.0.1/x')).toBe('unknown-source');
    expect(toPublicSourceId('')).toBe('unknown-source');
  });
});
