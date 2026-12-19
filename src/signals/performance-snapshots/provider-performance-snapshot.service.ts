import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Signal, SignalOutcome, SignalType } from '../entities/signal.entity';
import { ProviderPerformanceWindowSnapshot } from './provider-performance-window-snapshot.entity';
import {
  isSnapshotWindowType,
  lastCompletedWindow,
  parseInstant,
  resolveWindowFromStart,
  SnapshotWindow,
  SnapshotWindowError,
  SnapshotWindowType,
  windowContaining,
} from './snapshot-window';
import { PROVIDER_PERFORMANCE_METRIC_VERSION } from './provider-performance-version';

export interface GenerateSnapshotInput {
  providerId: string;
  windowType: SnapshotWindowType;
  /** UTC window boundary. Defaults to the window containing `asOf`. */
  windowStart?: Date | string;
  /** Data cut-off. Defaults to now; may not be in the future. */
  asOf?: Date | string;
}

export interface SnapshotMetrics {
  signalsPublished: number;
  signalsResolved: number;
  successfulSignals: number;
  failedSignals: number;
  expiredSignals: number;
  manuallyClosedSignals: number;
  successRate: string;
  avgReturnPct: string | null;
  bestReturnPct: string | null;
  worstReturnPct: string | null;
  totalCopiers: number;
}

/** Tolerated clock skew when checking that asOf is not in the future. */
const FUTURE_SKEW_MS = 5_000;

const RESOLVED_OUTCOMES = new Set<SignalOutcome>([
  SignalOutcome.TARGET_HIT,
  SignalOutcome.STOP_LOSS_HIT,
  SignalOutcome.EXPIRED,
  SignalOutcome.MANUALLY_CLOSED,
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Generates and stores provider performance snapshots for explicit UTC
 * windows (#1620).
 *
 * Idempotency: one row per (provider, window type, window start, metric
 * version), enforced by a unique index. Generation upserts that row and only
 * overwrites it with a strictly later as-of, so re-running for the same input
 * is a no-op, concurrent or out-of-order runs never regress a snapshot, and a
 * completed window (asOf clamped to windowEnd) is final. A new metric version
 * appends a separate row so older results stay available for comparison.
 */
@Injectable()
export class ProviderPerformanceSnapshotService {
  private readonly logger = new Logger(ProviderPerformanceSnapshotService.name);

  constructor(
    @InjectRepository(ProviderPerformanceWindowSnapshot)
    private readonly snapshotRepository: Repository<ProviderPerformanceWindowSnapshot>,
    @InjectRepository(Signal)
    private readonly signalRepository: Repository<Signal>,
  ) {}

  /** Validates input and returns the resolved window and clamped as-of. */
  resolve(
    input: GenerateSnapshotInput,
    now: Date = new Date(),
  ): { window: SnapshotWindow; asOf: Date } {
    try {
      if (!input.providerId || !UUID.test(input.providerId)) {
        throw new SnapshotWindowError('providerId must be a UUID');
      }
      if (!isSnapshotWindowType(input.windowType)) {
        throw new SnapshotWindowError(
          `windowType must be one of ${Object.values(SnapshotWindowType).join(', ')}`,
        );
      }

      const requestedAsOf =
        input.asOf === undefined ? new Date(now.getTime()) : parseInstant(input.asOf, 'asOf');
      if (requestedAsOf.getTime() > now.getTime() + FUTURE_SKEW_MS) {
        throw new SnapshotWindowError(
          `asOf ${requestedAsOf.toISOString()} is in the future`,
        );
      }

      const window =
        input.windowStart === undefined
          ? windowContaining(input.windowType, requestedAsOf)
          : resolveWindowFromStart(
              input.windowType,
              parseInstant(input.windowStart, 'windowStart'),
            );

      if (requestedAsOf.getTime() < window.start.getTime()) {
        throw new SnapshotWindowError(
          `asOf ${requestedAsOf.toISOString()} is before the window start ${window.start.toISOString()}`,
        );
      }

      const asOf = new Date(Math.min(requestedAsOf.getTime(), window.end.getTime()));
      return { window, asOf };
    } catch (error) {
      if (error instanceof SnapshotWindowError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  async generate(
    input: GenerateSnapshotInput,
    now: Date = new Date(),
  ): Promise<ProviderPerformanceWindowSnapshot> {
    const { window, asOf } = this.resolve(input, now);
    const key = {
      providerId: input.providerId,
      windowType: window.type,
      windowStart: window.start,
      metricVersion: PROVIDER_PERFORMANCE_METRIC_VERSION,
    };

    const existing = await this.snapshotRepository.findOne({ where: key });
    if (existing && new Date(existing.asOf).getTime() >= asOf.getTime()) {
      // Already generated at this (or a later) cut-off for this metric
      // version: nothing to do.
      return existing;
    }

    const metrics = await this.computeMetrics(input.providerId, window.start, asOf);
    await this.upsert(input.providerId, window, asOf, metrics);

    const stored = await this.snapshotRepository.findOne({ where: key });
    if (!stored) {
      throw new Error(
        `Snapshot for provider ${input.providerId} ${window.type} ${window.start.toISOString()} was not persisted`,
      );
    }
    return stored;
  }

  /**
   * Generates the last completed window of `windowType` for every provider
   * with activity in it. Safe to run repeatedly or on several replicas.
   */
  async generateCompletedWindows(
    windowType: SnapshotWindowType,
    now: Date = new Date(),
  ): Promise<{ window: SnapshotWindow; generated: number; failed: number }> {
    const window = lastCompletedWindow(windowType, now);
    const providerIds = await this.findActiveProviderIds(window.start, window.end);

    let generated = 0;
    let failed = 0;
    for (const providerId of providerIds) {
      try {
        await this.generate(
          { providerId, windowType, windowStart: window.start, asOf: window.end },
          now,
        );
        generated++;
      } catch (error) {
        failed++;
        this.logger.error(
          `Failed to generate ${windowType} snapshot for provider ${providerId} ` +
            `(${window.start.toISOString()}): ${(error as Error).message}`,
        );
      }
    }
    return { window, generated, failed };
  }

  async findSnapshots(
    providerId: string,
    windowType: SnapshotWindowType,
    from: Date,
    to: Date,
  ): Promise<ProviderPerformanceWindowSnapshot[]> {
    return this.snapshotRepository
      .createQueryBuilder('s')
      .where('s.providerId = :providerId', { providerId })
      .andWhere('s.windowType = :windowType', { windowType })
      .andWhere('s.windowStart >= :from AND s.windowStart < :to', { from, to })
      .orderBy('s.windowStart', 'ASC')
      .getMany();
  }

  /** Aggregates the provider's activity in the half-open range [start, asOf). */
  async computeMetrics(providerId: string, start: Date, asOf: Date): Promise<SnapshotMetrics> {
    const signals = await this.signalRepository
      .createQueryBuilder('signal')
      .where('signal.providerId = :providerId', { providerId })
      .andWhere(
        '((signal.createdAt >= :start AND signal.createdAt < :asOf) OR ' +
          '(signal.closedAt >= :start AND signal.closedAt < :asOf))',
        { start, asOf },
      )
      .getMany();

    return aggregateSignals(signals, start, asOf);
  }

  private async findActiveProviderIds(start: Date, end: Date): Promise<string[]> {
    const rows = await this.signalRepository
      .createQueryBuilder('signal')
      .select('DISTINCT signal.providerId', 'providerId')
      .where(
        '((signal.createdAt >= :start AND signal.createdAt < :end) OR ' +
          '(signal.closedAt >= :start AND signal.closedAt < :end))',
        { start, end },
      )
      .getRawMany<{ providerId: string }>();
    return rows.map((r) => r.providerId).filter(Boolean);
  }

  private async upsert(
    providerId: string,
    window: SnapshotWindow,
    asOf: Date,
    m: SnapshotMetrics,
  ): Promise<void> {
    const isComplete = asOf.getTime() >= window.end.getTime();
    // ON CONFLICT … WHERE as_of < EXCLUDED.as_of: a racing or replayed run
    // with the same or an older cut-off never overwrites a newer snapshot.
    await this.snapshotRepository.query(
      `INSERT INTO "provider_performance_window_snapshots" (
         "provider_id", "window_type", "window_start", "window_end", "as_of",
         "is_complete", "metric_version",
         "signals_published", "signals_resolved", "successful_signals", "failed_signals",
         "expired_signals", "manually_closed_signals", "success_rate", "avg_return_pct",
         "best_return_pct", "worst_return_pct", "total_copiers"
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       ON CONFLICT ("provider_id", "window_type", "window_start", "metric_version") DO UPDATE SET
         "window_end" = EXCLUDED."window_end",
         "as_of" = EXCLUDED."as_of",
         "is_complete" = EXCLUDED."is_complete",
         "signals_published" = EXCLUDED."signals_published",
         "signals_resolved" = EXCLUDED."signals_resolved",
         "successful_signals" = EXCLUDED."successful_signals",
         "failed_signals" = EXCLUDED."failed_signals",
         "expired_signals" = EXCLUDED."expired_signals",
         "manually_closed_signals" = EXCLUDED."manually_closed_signals",
         "success_rate" = EXCLUDED."success_rate",
         "avg_return_pct" = EXCLUDED."avg_return_pct",
         "best_return_pct" = EXCLUDED."best_return_pct",
         "worst_return_pct" = EXCLUDED."worst_return_pct",
         "total_copiers" = EXCLUDED."total_copiers",
         "updated_at" = now()
       WHERE "provider_performance_window_snapshots"."as_of" < EXCLUDED."as_of"`,
      [
        providerId,
        window.type,
        window.start.toISOString(),
        window.end.toISOString(),
        asOf.toISOString(),
        isComplete,
        PROVIDER_PERFORMANCE_METRIC_VERSION,
        m.signalsPublished,
        m.signalsResolved,
        m.successfulSignals,
        m.failedSignals,
        m.expiredSignals,
        m.manuallyClosedSignals,
        m.successRate,
        m.avgReturnPct,
        m.bestReturnPct,
        m.worstReturnPct,
        m.totalCopiers,
      ],
    );
  }
}

function inRange(value: Date | null | undefined, start: number, end: number): boolean {
  if (!value) return false;
  const t = new Date(value).getTime();
  return t >= start && t < end;
}

function returnPct(signal: Signal): number | null {
  const entry = Number(signal.entryPrice);
  const exit = Number(signal.closePrice);
  if (!Number.isFinite(entry) || !Number.isFinite(exit) || entry <= 0 || exit <= 0) {
    return null;
  }
  return signal.type === SignalType.SELL
    ? ((entry - exit) / entry) * 100
    : ((exit - entry) / entry) * 100;
}

/**
 * Pure aggregation over [start, asOf): signals published in the range, and
 * signals resolved (closedAt) in the range with a resolving outcome.
 */
export function aggregateSignals(signals: Signal[], start: Date, asOf: Date): SnapshotMetrics {
  const from = start.getTime();
  const to = asOf.getTime();

  const published = signals.filter((s) => inRange(s.createdAt, from, to));
  const resolved = signals.filter(
    (s) => inRange(s.closedAt, from, to) && RESOLVED_OUTCOMES.has(s.outcome),
  );

  const count = (outcome: SignalOutcome) => resolved.filter((s) => s.outcome === outcome).length;
  const successful = count(SignalOutcome.TARGET_HIT);
  // Query order is not guaranteed; sort before summing so floating-point
  // rounding is identical for the same set of resolved signals.
  const orderedReturns = [...resolved].sort((a, b) => {
    const byId = String(a.id ?? '').localeCompare(String(b.id ?? ''));
    if (byId !== 0) return byId;
    const byClosedAt =
      new Date(a.closedAt ?? 0).getTime() - new Date(b.closedAt ?? 0).getTime();
    return byClosedAt !== 0 ? byClosedAt : String(a.outcome).localeCompare(String(b.outcome));
  });
  const returns = orderedReturns
    .map(returnPct)
    .filter((r): r is number => r !== null);

  const fixed = (n: number) => n.toFixed(4);

  return {
    signalsPublished: published.length,
    signalsResolved: resolved.length,
    successfulSignals: successful,
    failedSignals: count(SignalOutcome.STOP_LOSS_HIT),
    expiredSignals: count(SignalOutcome.EXPIRED),
    manuallyClosedSignals: count(SignalOutcome.MANUALLY_CLOSED),
    successRate: fixed(resolved.length > 0 ? successful / resolved.length : 0),
    avgReturnPct:
      returns.length > 0 ? fixed(returns.reduce((a, b) => a + b, 0) / returns.length) : null,
    bestReturnPct: returns.length > 0 ? fixed(Math.max(...returns)) : null,
    worstReturnPct: returns.length > 0 ? fixed(Math.min(...returns)) : null,
    totalCopiers: published.reduce((sum, s) => sum + (s.copiersCount ?? 0), 0),
  };
}
