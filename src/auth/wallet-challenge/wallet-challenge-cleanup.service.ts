import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { DistributedLockService } from '../../common/services/distributed-lock.service';
import { WalletAuthChallenge } from './wallet-auth-challenge.entity';

const LOCK_KEY = 'wallet-auth-challenge-cleanup';
const LOCK_TTL_MS = 5 * 60 * 1000;
const DEFAULTS = {
  batchSize: 500,
  maxBatches: 20,
  /** Extra time past expiry before a row is eligible, to absorb clock skew between replicas. */
  graceMs: 60_000,
};

export interface WalletChallengeCleanupResult {
  deleted: number;
  batches: number;
  /** True when the run stopped at maxBatches with expired rows possibly left for the next tick. */
  hasMore: boolean;
}

/**
 * #1614 — Deletes expired wallet sign-in challenges.
 *
 * Bounded: each run deletes at most `batchSize * maxBatches` rows, in
 * `batchSize` chunks, oldest-expired first, and leaves the rest to the next tick.
 *
 * In-flight sign-ins are never affected. A row is only eligible once
 * `expires_at < now - graceMs`. Verification only accepts rows with
 * `expires_at > now`, so a challenge that can still be redeemed is never
 * selected. The DELETE repeats the expiry condition, so a row can't be
 * removed even if the selected id list is stale.
 */
@Injectable()
export class WalletChallengeCleanupService {
  private readonly logger = new Logger(WalletChallengeCleanupService.name);
  readonly batchSize: number;
  readonly maxBatches: number;
  readonly graceMs: number;

  constructor(
    @InjectRepository(WalletAuthChallenge)
    private readonly challenges: Repository<WalletAuthChallenge>,
    private readonly distributedLock: DistributedLockService,
    configService: ConfigService,
  ) {
    this.batchSize = positiveInt(configService.get('WALLET_CHALLENGE_CLEANUP_BATCH_SIZE'), DEFAULTS.batchSize);
    this.maxBatches = positiveInt(configService.get('WALLET_CHALLENGE_CLEANUP_MAX_BATCHES'), DEFAULTS.maxBatches);
    this.graceMs = nonNegativeInt(configService.get('WALLET_CHALLENGE_CLEANUP_GRACE_MS'), DEFAULTS.graceMs);
  }

  /** One replica sweeps per tick; the others skip. */
  @Cron(process.env.WALLET_CHALLENGE_CLEANUP_CRON ?? CronExpression.EVERY_5_MINUTES)
  async handleCron(): Promise<void> {
    const { ran } = await this.distributedLock.withLock(LOCK_KEY, LOCK_TTL_MS, () => this.purgeExpired());
    if (!ran) {
      this.logger.debug('Skipping wallet challenge cleanup: another replica is running it');
    }
  }

  async purgeExpired(now: Date = new Date()): Promise<WalletChallengeCleanupResult> {
    const cutoff = new Date(now.getTime() - this.graceMs);
    let deleted = 0;
    let batches = 0;
    let lastBatchFull = false;

    try {
      while (batches < this.maxBatches) {
        const rows = await this.challenges
          .createQueryBuilder('c')
          .select('c.id', 'id')
          .where('c.expiresAt < :cutoff', { cutoff })
          .orderBy('c.expiresAt', 'ASC')
          .limit(this.batchSize)
          .getRawMany<{ id: string }>();

        if (rows.length === 0) {
          lastBatchFull = false;
          break;
        }

        const result = await this.challenges.delete({
          id: In(rows.map((r) => r.id)),
          expiresAt: LessThan(cutoff),
        });
        deleted += result.affected ?? 0;
        batches += 1;
        lastBatchFull = rows.length === this.batchSize;
        if (!lastBatchFull) break;
      }
    } catch (error) {
      this.logger.error(
        `Wallet challenge cleanup failed after deleting ${deleted} rows: ${(error as Error).message}`,
      );
      return { deleted, batches, hasMore: true };
    }

    const hasMore = batches >= this.maxBatches && lastBatchFull;
    if (deleted > 0 || hasMore) {
      this.logger.log(
        `Wallet challenge cleanup deleted ${deleted} expired challenges in ${batches} batch(es)${hasMore ? '; more remain for the next run' : ''}`,
      );
    }
    return { deleted, batches, hasMore };
  }
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function nonNegativeInt(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}
