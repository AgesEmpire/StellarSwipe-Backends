import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import { Cache } from 'cache-manager';

export interface IngestionQuotaPolicy {
  /** Signals a provider may ingest per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

/**
 * Outcome of a quota check. Only the caller's own limit, usage and timing are
 * included, so it is safe to return to the provider.
 */
export interface IngestionQuotaDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  windowSeconds: number;
  /** When the current window ends and the quota resets. */
  resetAt: Date;
  /** Seconds to wait before retrying; set only when `allowed` is false. */
  retryAfterSeconds?: number;
}

export const DEFAULT_INGESTION_QUOTA: IngestionQuotaPolicy = {
  limit: 60,
  windowSeconds: 60,
};

const KEY_PREFIX = 'signal_ingest_quota:';
/** Keep counters a little past their window so late reads still see them. */
const KEY_GRACE_MS = 5_000;
const MAX_WINDOW_SECONDS = 7 * 24 * 60 * 60;

function validatePolicy(policy: IngestionQuotaPolicy, source: string): IngestionQuotaPolicy {
  const { limit, windowSeconds } = policy ?? ({} as IngestionQuotaPolicy);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(`${source}: limit must be a positive integer (got ${limit})`);
  }
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > MAX_WINDOW_SECONDS) {
    throw new RangeError(
      `${source}: windowSeconds must be an integer between 1 and ${MAX_WINDOW_SECONDS} (got ${windowSeconds})`,
    );
  }
  return { limit, windowSeconds };
}

function readInteger(config: ConfigService | undefined, key: string, fallback: number): number {
  const raw = config?.get<string | number>(key);
  if (raw === undefined || raw === null || raw === '') return fallback;
  return Number(raw);
}

/**
 * Parses SIGNAL_INGESTION_QUOTA_OVERRIDES, a JSON object keyed by provider id:
 * `{"<providerId>": {"limit": 300, "windowSeconds": 60}}`. A missing field
 * falls back to the default policy's value.
 */
export function parseQuotaOverrides(
  raw: string | Record<string, Partial<IngestionQuotaPolicy>> | undefined,
  defaults: IngestionQuotaPolicy,
): Map<string, IngestionQuotaPolicy> {
  const overrides = new Map<string, IngestionQuotaPolicy>();
  if (raw === undefined || raw === null || raw === '') return overrides;

  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new RangeError('SIGNAL_INGESTION_QUOTA_OVERRIDES must be a JSON object');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RangeError('SIGNAL_INGESTION_QUOTA_OVERRIDES must be a JSON object');
  }

  for (const [providerId, value] of Object.entries(parsed as Record<string, any>)) {
    overrides.set(
      providerId,
      validatePolicy(
        {
          limit: value?.limit ?? defaults.limit,
          windowSeconds: value?.windowSeconds ?? defaults.windowSeconds,
        },
        `SIGNAL_INGESTION_QUOTA_OVERRIDES.${providerId}`,
      ),
    );
  }
  return overrides;
}

/**
 * Provider-scoped signal ingestion quotas (#1622).
 *
 * Each provider gets a fixed-window counter. Windows are aligned to the Unix
 * epoch (window n covers [n·W, (n+1)·W)), so every replica agrees on when a
 * window rolls over, and the counter key includes the window index: a new
 * window starts from zero without any reset step, and old keys simply expire.
 *
 * Check-and-increment for one provider is serialised in-process, so
 * concurrent requests on a replica can never over-admit. Counters live in the
 * shared cache, so sequential requests across replicas are counted together.
 * Requests rejected for exceeding the quota do not consume it.
 *
 * Configuration (environment):
 * - SIGNAL_INGESTION_QUOTA_LIMIT           default signals per window (60)
 * - SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS  default window length (60)
 * - SIGNAL_INGESTION_QUOTA_OVERRIDES       per-provider JSON overrides
 */
@Injectable()
export class ProviderIngestionQuotaService {
  private readonly logger = new Logger(ProviderIngestionQuotaService.name);
  private readonly defaultPolicy: IngestionQuotaPolicy;
  private readonly overrides: Map<string, IngestionQuotaPolicy>;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Optional() config?: ConfigService,
  ) {
    this.defaultPolicy = validatePolicy(
      {
        limit: readInteger(config, 'SIGNAL_INGESTION_QUOTA_LIMIT', DEFAULT_INGESTION_QUOTA.limit),
        windowSeconds: readInteger(
          config,
          'SIGNAL_INGESTION_QUOTA_WINDOW_SECONDS',
          DEFAULT_INGESTION_QUOTA.windowSeconds,
        ),
      },
      'SIGNAL_INGESTION_QUOTA',
    );
    this.overrides = parseQuotaOverrides(
      config?.get('SIGNAL_INGESTION_QUOTA_OVERRIDES'),
      this.defaultPolicy,
    );
  }

  policyFor(providerId: string): IngestionQuotaPolicy {
    return this.overrides.get(providerId) ?? this.defaultPolicy;
  }

  /** Counts one ingestion against the provider's quota if there is room. */
  async consume(providerId: string, now: number = Date.now()): Promise<IngestionQuotaDecision> {
    this.assertProviderId(providerId);
    const policy = this.policyFor(providerId);
    const window = this.window(providerId, policy, now);

    return this.serialise(window.key, async () => {
      const used = await this.readCount(window.key);

      if (used >= policy.limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((window.resetAt - now) / 1000));
        this.logger.warn(
          `Signal ingestion quota exceeded for provider ${providerId}: ` +
            `${used}/${policy.limit} per ${policy.windowSeconds}s, retry in ${retryAfterSeconds}s`,
        );
        return this.decision(policy, used, window.resetAt, retryAfterSeconds);
      }

      const next = used + 1;
      await this.cache.set(window.key, next, window.resetAt - now + KEY_GRACE_MS);
      return this.decision(policy, next, window.resetAt);
    });
  }

  /** Current quota state without consuming it. */
  async peek(providerId: string, now: number = Date.now()): Promise<IngestionQuotaDecision> {
    this.assertProviderId(providerId);
    const policy = this.policyFor(providerId);
    const window = this.window(providerId, policy, now);
    const used = await this.readCount(window.key);
    const exhausted = used >= policy.limit;
    return this.decision(
      policy,
      used,
      window.resetAt,
      exhausted ? Math.max(1, Math.ceil((window.resetAt - now) / 1000)) : undefined,
    );
  }

  private decision(
    policy: IngestionQuotaPolicy,
    used: number,
    resetAt: number,
    retryAfterSeconds?: number,
  ): IngestionQuotaDecision {
    const decision: IngestionQuotaDecision = {
      allowed: retryAfterSeconds === undefined,
      limit: policy.limit,
      remaining: Math.max(0, policy.limit - used),
      windowSeconds: policy.windowSeconds,
      resetAt: new Date(resetAt),
    };
    if (retryAfterSeconds !== undefined) {
      decision.retryAfterSeconds = retryAfterSeconds;
    }
    return decision;
  }

  private window(providerId: string, policy: IngestionQuotaPolicy, now: number) {
    const windowMs = policy.windowSeconds * 1000;
    const index = Math.floor(now / windowMs);
    return {
      key: `${KEY_PREFIX}${providerId}:${policy.windowSeconds}:${index}`,
      resetAt: (index + 1) * windowMs,
    };
  }

  private async readCount(key: string): Promise<number> {
    const value = Number(await this.cache.get<number>(key));
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  private assertProviderId(providerId: string): void {
    if (typeof providerId !== 'string' || !providerId.trim()) {
      throw new Error('providerId is required for ingestion quota checks');
    }
  }

  private async serialise<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.locks.set(key, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(key) === current) {
        this.locks.delete(key);
      }
    }
  }
}
