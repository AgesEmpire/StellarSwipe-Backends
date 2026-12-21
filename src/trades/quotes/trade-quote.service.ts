import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * Trade quotes with explicit market-data source fallback (#1618).
 *
 * Sources are tried in priority order; the first is the preferred one. The
 * response names the source that produced the quote, whether that was a
 * fallback, and when the quote was taken. Only stable public source IDs and
 * reason codes are exposed: never URLs, hosts, credentials or raw errors.
 */

export type QuoteSide = 'buy' | 'sell';

export interface TradeQuoteRequest {
  baseAsset: string;
  counterAsset: string;
  side: QuoteSide;
  /** Base-asset amount. */
  amount: number;
}

export interface MarketQuote {
  /** Expected price for the full amount (counter per base). */
  price: number;
  /** Top-of-book or last-trade reference price (counter per base). */
  referencePrice: number;
  sufficientLiquidity: boolean;
  /** When the source observed this market data. */
  observedAt: Date;
}

export interface TradeQuoteSource {
  /** Stable public ID, e.g. "horizon-orderbook". Must not contain hosts or secrets. */
  readonly id: string;
  /** Returns null when the source has no usable data for the request. */
  quote(request: TradeQuoteRequest): Promise<MarketQuote | null>;
}

export const TRADE_QUOTE_SOURCES = Symbol('TRADE_QUOTE_SOURCES');
export const TRADE_QUOTE_SOURCE_TIMEOUT_MS = 3_000;

export type SourceAttemptOutcome = 'selected' | 'no_data' | 'error' | 'timeout';

export interface QuoteSourceAttempt {
  source: string;
  outcome: SourceAttemptOutcome;
}

export interface QuoteSourceDetails {
  selected: string;
  preferred: string;
  fallback: boolean;
  /** Why the preferred source was not used; null when it was. */
  fallbackReason: Exclude<SourceAttemptOutcome, 'selected'> | null;
  /** When the selected source observed the market data. */
  quotedAt: string;
  attempts: QuoteSourceAttempt[];
}

export interface TradeQuoteResponse {
  baseAsset: string;
  counterAsset: string;
  side: QuoteSide;
  amount: string;
  price: string;
  referencePrice: string;
  estimatedTotal: string;
  sufficientLiquidity: boolean;
  generatedAt: string;
  /** Server-time instant after which this quote must not be used (#1528). */
  expiresAt: string;
  source: QuoteSourceDetails;
}

/** How long a quote stays valid, measured on server time (#1528). */
export const TRADE_QUOTE_TTL_MS = 15_000;

/**
 * True when a quote's server-issued expiry has passed. Expiry is always
 * evaluated against server time, never a client-supplied clock (#1528).
 */
export function isQuoteExpired(
  expiresAt: Date | string,
  now: Date = new Date(),
): boolean {
  const expiry = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(expiry.getTime())) return true;
  return expiry.getTime() <= now.getTime();
}

const SAFE_SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Reduces a source label to a safe public ID (drops URLs, hosts, query strings). */
export function toPublicSourceId(raw: string): string {
  const value = String(raw ?? '').trim().toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) return 'unknown-source';
  const head = value.split(/[:/?@\s]/)[0];
  return SAFE_SOURCE_ID.test(head) ? head : 'unknown-source';
}

const fx = (n: number) => n.toFixed(8);

class SourceTimeoutError extends Error {}

@Injectable()
export class TradeQuoteService {
  private readonly logger = new Logger(TradeQuoteService.name);

  constructor(
    @Inject(TRADE_QUOTE_SOURCES)
    private readonly sources: TradeQuoteSource[],
  ) {}

  async getQuote(
    request: TradeQuoteRequest,
    now: () => Date = () => new Date(),
  ): Promise<TradeQuoteResponse> {
    if (!this.sources.length) {
      throw new ServiceUnavailableException({
        code: 'QUOTE_SOURCES_UNAVAILABLE',
        message: 'No market data sources are configured',
        source: { attempts: [], checkedAt: now().toISOString() },
      });
    }

    const preferred = toPublicSourceId(this.sources[0].id);
    const attempts: QuoteSourceAttempt[] = [];

    for (const source of this.sources) {
      const id = toPublicSourceId(source.id);
      let quote: MarketQuote | null = null;
      try {
        quote = await this.withTimeout(source.quote(request), TRADE_QUOTE_SOURCE_TIMEOUT_MS);
      } catch (error) {
        const outcome = error instanceof SourceTimeoutError ? 'timeout' : 'error';
        attempts.push({ source: id, outcome });
        // Full error stays in server logs only.
        this.logger.warn(`Quote source ${id} ${outcome}: ${(error as Error)?.message}`);
        continue;
      }
      if (!quote || !(quote.price > 0)) {
        attempts.push({ source: id, outcome: 'no_data' });
        continue;
      }

      attempts.push({ source: id, outcome: 'selected' });
      const fallback = attempts.length > 1;
      const generatedAt = now();
      if (fallback) {
        this.logger.warn(`Quote for ${request.baseAsset}/${request.counterAsset} served by fallback source ${id}`);
      }
      return {
        baseAsset: request.baseAsset,
        counterAsset: request.counterAsset,
        side: request.side,
        amount: fx(request.amount),
        price: fx(quote.price),
        referencePrice: fx(quote.referencePrice),
        estimatedTotal: fx(quote.price * request.amount),
        sufficientLiquidity: quote.sufficientLiquidity,
        generatedAt: generatedAt.toISOString(),
        expiresAt: new Date(
          generatedAt.getTime() + TRADE_QUOTE_TTL_MS,
        ).toISOString(),
        source: {
          selected: id,
          preferred,
          fallback,
          fallbackReason: fallback
            ? (attempts[0].outcome as QuoteSourceDetails['fallbackReason'])
            : null,
          quotedAt: (quote.observedAt ?? now()).toISOString(),
          attempts,
        },
      };
    }

    throw new ServiceUnavailableException({
      code: 'QUOTE_SOURCES_UNAVAILABLE',
      message: 'No market data source could provide a quote',
      source: { preferred, fallback: true, attempts, checkedAt: now().toISOString() },
    });
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SourceTimeoutError(`timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
}
