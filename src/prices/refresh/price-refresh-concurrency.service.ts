import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BackpressureEvent,
  RefreshConcurrencyLimiter,
  RefreshConcurrencyOptions,
  RefreshConcurrencyStats,
} from './refresh-concurrency-limiter';

export const PRICE_REFRESH_BACKPRESSURE_EVENT = 'price.refresh.backpressure';

export const DEFAULT_PRICE_REFRESH_CONCURRENCY: RefreshConcurrencyOptions = {
  globalLimit: 6,
  perProviderLimit: 2,
  providerLimits: {},
  maxQueueSize: 100,
  queueTimeoutMs: 10_000,
};

/**
 * Parses `PRICE_REFRESH_PROVIDER_LIMITS`, e.g. `coingecko=1,sdex=4`.
 */
export function parseProviderLimits(raw: string | undefined): Record<string, number> {
  const limits: Record<string, number> = {};
  if (!raw || !raw.trim()) return limits;

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, value] = trimmed.split('=').map((s) => s.trim());
    const limit = Number(value);
    if (!name || !value || !Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError(
        `Invalid PRICE_REFRESH_PROVIDER_LIMITS entry "${trimmed}": expected <provider>=<positive integer>`,
      );
    }
    limits[name] = limit;
  }
  return limits;
}

function readInteger(
  config: ConfigService | undefined,
  key: string,
  fallback: number,
): number {
  const raw = config?.get<string | number>(key);
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${key} must be an integer (got "${raw}")`);
  }
  return value;
}

export function resolvePriceRefreshConcurrencyOptions(
  config?: ConfigService,
): RefreshConcurrencyOptions {
  const d = DEFAULT_PRICE_REFRESH_CONCURRENCY;
  const maxQueueSize = readInteger(config, 'PRICE_REFRESH_MAX_QUEUE', d.maxQueueSize);
  return {
    globalLimit: readInteger(config, 'PRICE_REFRESH_GLOBAL_CONCURRENCY', d.globalLimit),
    perProviderLimit: readInteger(config, 'PRICE_REFRESH_PROVIDER_CONCURRENCY', d.perProviderLimit),
    providerLimits: parseProviderLimits(config?.get<string>('PRICE_REFRESH_PROVIDER_LIMITS')),
    maxQueueSize,
    maxQueuePerProvider: readInteger(config, 'PRICE_REFRESH_MAX_QUEUE_PER_PROVIDER', maxQueueSize),
    queueTimeoutMs: readInteger(config, 'PRICE_REFRESH_QUEUE_TIMEOUT_MS', d.queueTimeoutMs),
  };
}

/**
 * Process-wide limiter for upstream market-price refreshes (#1619).
 *
 * Configuration (environment):
 * - PRICE_REFRESH_GLOBAL_CONCURRENCY      max in-flight calls, all providers (default 6)
 * - PRICE_REFRESH_PROVIDER_CONCURRENCY    max in-flight calls per provider (default 2)
 * - PRICE_REFRESH_PROVIDER_LIMITS         per-provider overrides, e.g. `coingecko=1,sdex=4`
 * - PRICE_REFRESH_MAX_QUEUE               max deferred calls, all providers (default 100)
 * - PRICE_REFRESH_MAX_QUEUE_PER_PROVIDER  max deferred calls per provider (default: MAX_QUEUE)
 * - PRICE_REFRESH_QUEUE_TIMEOUT_MS        max wait before a deferred call is rejected (default 10000)
 *
 * Backpressure is observable through `getStats()` (served at
 * GET /prices/refresh-concurrency), warning logs, and the
 * `price.refresh.backpressure` event.
 */
@Injectable()
export class PriceRefreshConcurrencyService {
  private readonly logger = new Logger(PriceRefreshConcurrencyService.name);
  private readonly limiter: RefreshConcurrencyLimiter;

  constructor(
    @Optional() config?: ConfigService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {
    this.limiter = new RefreshConcurrencyLimiter(
      resolvePriceRefreshConcurrencyOptions(config),
      (event) => this.reportBackpressure(event),
    );
  }

  run<T>(provider: string, task: () => Promise<T>): Promise<T> {
    return this.limiter.run(provider, task);
  }

  getStats(): RefreshConcurrencyStats {
    return this.limiter.getStats();
  }

  private reportBackpressure(event: BackpressureEvent): void {
    const detail =
      `provider=${event.provider} providerActive=${event.providerActive} ` +
      `providerQueued=${event.providerQueued} globalActive=${event.globalActive} ` +
      `globalQueued=${event.globalQueued}`;

    if (event.action === 'rejected') {
      this.logger.warn(`Price refresh rejected (${event.reason}): ${detail}`);
    } else {
      this.logger.debug(`Price refresh deferred: ${detail}`);
    }
    this.eventEmitter?.emit(PRICE_REFRESH_BACKPRESSURE_EVENT, event);
  }
}
