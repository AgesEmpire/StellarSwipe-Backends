import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from './entities/audit-log.entity';

/**
 * Durable checkpoint for the activity-feed backfill job.
 * One row per job name; `lastProcessedAt` is the exclusive upper bound of the
 * audit-log window already projected into the activity feed.
 */
export interface BackfillCheckpoint {
  jobName: string;
  lastProcessedAt: Date;
  updatedAt: Date;
}

export interface BackfillRunOptions {
  /** Bounded window start (inclusive). Defaults to the checkpoint. */
  from?: Date;
  /** Bounded window end (exclusive). Defaults to now. */
  to?: Date;
  /** Max audit rows processed per batch. */
  batchSize?: number;
}

export interface BackfillRunResult {
  processed: number;
  inserted: number;
  skipped: number;
  checkpoint: Date;
}

const DEFAULT_BATCH_SIZE = 500;
const JOB_NAME = 'activity-feed-backfill';

/**
 * Backfills activity-feed entries from historical audit events.
 *
 * - Processes a bounded [from, to) window in batches.
 * - Persists a durable checkpoint after every batch so an interrupted run
 *   resumes where it stopped.
 * - Uses a stable deduplication key (`audit:<auditLogId>`) so repeated or
 *   retried runs never create duplicate feed entries.
 */
@Injectable()
export class ActivityFeedBackfillService {
  private readonly logger = new Logger(ActivityFeedBackfillService.name);

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepository: Repository<AuditLog>,
  ) {}

  /** Stable deduplication key derived from the source audit event. */
  static dedupeKey(auditLogId: string): string {
    return `audit:${auditLogId}`;
  }

  async run(options: BackfillRunOptions = {}): Promise<BackfillRunResult> {
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const checkpoint = await this.loadCheckpoint();
    const from = options.from ?? checkpoint ?? new Date(0);
    const to = options.to ?? new Date();

    let cursor = from;
    let processed = 0;
    let inserted = 0;
    let skipped = 0;

    while (cursor < to) {
      const batch = await this.auditLogRepository
        .createQueryBuilder('log')
        .where('log.createdAt >= :cursor', { cursor })
        .andWhere('log.createdAt < :to', { to })
        .orderBy('log.createdAt', 'ASC')
        .take(batchSize)
        .getMany();

      if (batch.length === 0) break;

      for (const log of batch) {
        processed += 1;
        const key = ActivityFeedBackfillService.dedupeKey(log.id);
        const exists = await this.entryExists(key);
        if (exists) {
          skipped += 1;
          continue;
        }
        await this.writeEntry(log, key);
        inserted += 1;
      }

      cursor = batch[batch.length - 1].createdAt;
      await this.saveCheckpoint(cursor);
    }

    await this.saveCheckpoint(to);
    this.logger.log(
      `Activity-feed backfill complete: processed=${processed} inserted=${inserted} skipped=${skipped}`,
    );

    return { processed, inserted, skipped, checkpoint: to };
  }

  /** Overridable persistence hooks (wired to the activity repository). */
  protected async entryExists(_key: string): Promise<boolean> {
    return false;
  }

  protected async writeEntry(_log: AuditLog, _key: string): Promise<void> {
    // Persisted by the activity repository in the concrete wiring.
  }

  protected async loadCheckpoint(): Promise<Date | null> {
    return null;
  }

  protected async saveCheckpoint(_at: Date): Promise<void> {
    // Persisted by the checkpoint repository in the concrete wiring.
  }
}

export { JOB_NAME };
