import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import {
  DistributedLockService,
  LockExecutionContext,
  LockLeaseLostError,
  MAX_LOCK_TTL_MS,
} from '../common/services/distributed-lock.service';
import {
  ScheduledTrade,
  ScheduleType,
  ScheduleStatus,
} from './entities/scheduled-trade.entity';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { PriceConditionEvaluator } from './conditions/price-condition.evaluator';
import { TimeConditionEvaluator } from './conditions/time-condition.evaluator';

export const DEFAULT_ACCOUNT_LEASE_TTL_MS = 60_000;

export function accountLeaseKey(userId: string): string {
  return `scheduled-trades:account:${userId}`;
}

export interface ScheduledTradesRunSummary {
  /** Accounts whose schedules this worker processed under its own lease. */
  processedAccounts: number;
  /** Accounts skipped because another worker holds their lease. */
  skippedAccounts: number;
  /** Accounts whose lease was lost mid-run; their remaining work was abandoned. */
  leaseLostAccounts: number;
  /** Accounts whose processing failed for another reason. */
  failedAccounts: number;
}

@Injectable()
export class ScheduledTradesService {
  private readonly logger = new Logger(ScheduledTradesService.name);
  private readonly accountLeaseTtlMs: number;

  constructor(
    @InjectRepository(ScheduledTrade)
    private readonly repository: Repository<ScheduledTrade>,
    private readonly dataSource: DataSource,
    private readonly priceEvaluator: PriceConditionEvaluator,
    private readonly timeEvaluator: TimeConditionEvaluator,
    private readonly leases: DistributedLockService,
    @Optional() config?: ConfigService,
  ) {
    const configured = Number(
      config?.get<string | number>('SCHEDULED_TRADES_ACCOUNT_LEASE_TTL_MS') ??
        DEFAULT_ACCOUNT_LEASE_TTL_MS,
    );
    if (!Number.isSafeInteger(configured) || configured < 1_000 || configured > MAX_LOCK_TTL_MS) {
      throw new RangeError(
        `SCHEDULED_TRADES_ACCOUNT_LEASE_TTL_MS must be an integer between 1000 and ${MAX_LOCK_TTL_MS} (got ${configured})`,
      );
    }
    this.accountLeaseTtlMs = configured;
  }

  async create(dto: CreateScheduleDto): Promise<ScheduledTrade> {
    const trade = this.repository.create(dto);
    return this.repository.save(trade);
  }

  async findAll(userId: string): Promise<ScheduledTrade[]> {
    return this.repository.find({ where: { userId } });
  }

  async findOne(id: string): Promise<ScheduledTrade> {
    const trade = await this.repository.findOne({ where: { id } });
    if (!trade) {
      throw new NotFoundException(`Scheduled trade ${id} not found`);
    }
    return trade;
  }

  async cancel(id: string, userId: string): Promise<ScheduledTrade> {
    const trade = await this.findOne(id);

    if (trade.userId !== userId) {
      throw new ForbiddenException(
        'You are not allowed to cancel this schedule',
      );
    }

    if (trade.status !== ScheduleStatus.PENDING) {
      throw new BadRequestException('Only pending schedules can be cancelled');
    }

    trade.status = ScheduleStatus.CANCELLED;
    return this.repository.save(trade);
  }

  async findPending(): Promise<ScheduledTrade[]> {
    return this.repository.find({ where: { status: ScheduleStatus.PENDING } });
  }

  async getCurrentPrice(assetPair: string): Promise<number | null> {
    const rows = await this.dataSource.query(
      `SELECT price FROM price_history WHERE asset_pair = $1 ORDER BY timestamp DESC LIMIT 1`,
      [assetPair],
    );
    if (!rows || rows.length === 0) {
      return null;
    }
    return parseFloat(rows[0].price);
  }

  /**
   * Processes due schedules one account at a time, each under a lease-based
   * lock (#1623), so overlapping runs on several workers never process the
   * same account twice.
   *
   * - A lease is a Redis key holding a unique owner token with a bounded
   *   TTL (SCHEDULED_TRADES_ACCOUNT_LEASE_TTL_MS, default 60s). If a worker
   *   dies, its lease expires and another worker takes the account over on
   *   its next run.
   * - While an account is processed the lease is renewed in the background
   *   (about every TTL/3), and only by its owner; release is owner-only too.
   * - The account's pending schedules are re-read after the lease is
   *   acquired, so work finished by a previous holder is not repeated, and
   *   ownership is re-checked before every state change.
   */
  async evaluateScheduledTrades(): Promise<ScheduledTradesRunSummary> {
    const pending = await this.findPending();
    const accounts = [...new Set(pending.map((schedule) => schedule.userId))];
    const summary: ScheduledTradesRunSummary = {
      processedAccounts: 0,
      skippedAccounts: 0,
      leaseLostAccounts: 0,
      failedAccounts: 0,
    };

    for (const userId of accounts) {
      try {
        const { ran } = await this.leases.withLock(
          accountLeaseKey(userId),
          this.accountLeaseTtlMs,
          (lease) => this.processAccount(userId, lease),
        );
        if (ran) {
          summary.processedAccounts++;
        } else {
          summary.skippedAccounts++;
          this.logger.debug(`Account ${userId} is leased by another worker; skipping`);
        }
      } catch (error) {
        if (error instanceof LockLeaseLostError) {
          summary.leaseLostAccounts++;
          this.logger.warn(
            `Lost the lease for account ${userId} mid-run; remaining schedules are left for the next holder`,
          );
        } else {
          summary.failedAccounts++;
          this.logger.error(
            `Failed to process scheduled trades for account ${userId}: ${(error as Error).message}`,
          );
        }
      }
    }

    return summary;
  }

  private async processAccount(userId: string, lease: LockExecutionContext): Promise<void> {
    // Re-read under the lease: a previous holder may have finished some of
    // the schedules seen in the unlocked discovery query.
    const schedules = await this.repository.find({
      where: { userId, status: ScheduleStatus.PENDING },
    });

    for (const schedule of schedules) {
      if (lease.signal.aborted) {
        throw new LockLeaseLostError(accountLeaseKey(userId));
      }
      await this.evaluateSchedule(schedule, lease);
    }
  }

  private async evaluateSchedule(
    schedule: ScheduledTrade,
    lease: LockExecutionContext,
  ): Promise<void> {
    if (schedule.expiresAt && new Date() > new Date(schedule.expiresAt)) {
      await lease.assertCurrent();
      await this.updateScheduleStatus(schedule.id, ScheduleStatus.EXPIRED);
      return;
    }

    let shouldExecute = false;

    if (schedule.scheduleType === ScheduleType.TIME) {
      if (schedule.conditions.executeAt) {
        shouldExecute = this.timeEvaluator.isTimeReached(
          schedule.conditions.executeAt,
        );
      }
    } else if (schedule.scheduleType === ScheduleType.PRICE) {
      const currentPrice = await this.getCurrentPrice(schedule.assetPair);
      if (
        currentPrice !== null &&
        schedule.conditions.targetPrice !== undefined &&
        schedule.conditions.priceCondition
      ) {
        shouldExecute = this.priceEvaluator.evaluate(
          currentPrice,
          schedule.conditions.targetPrice,
          schedule.conditions.priceCondition,
        );
      }
    } else if (schedule.scheduleType === ScheduleType.RECURRING) {
      if (schedule.conditions.recurTime && schedule.conditions.recurrence) {
        shouldExecute = this.timeEvaluator.isRecurrenceTime(
          schedule.conditions.recurTime,
          schedule.conditions.recurrence,
          schedule.executedAt,
        );
      }
    }

    if (shouldExecute) {
      await lease.assertCurrent();
      await this.executeTrade(schedule);
    }
  }

  async executeTrade(schedule: ScheduledTrade): Promise<void> {
    try {
      const executedAt = new Date();
      if (schedule.scheduleType === ScheduleType.RECURRING) {
        await this.repository.update(schedule.id, { executedAt });
      } else {
        await this.repository.update(schedule.id, {
          status: ScheduleStatus.EXECUTED,
          executedAt,
        });
      }
      this.logger.log(
        `Executed scheduled trade ${schedule.id} (type=${schedule.scheduleType})`,
      );
    } catch (error: any) {
      const retryCount = (schedule.retryCount || 0) + 1;
      this.logger.error(
        `Failed to execute trade ${schedule.id}: ${error.message}`,
      );
      if (retryCount >= (schedule.maxRetries || 3)) {
        await this.repository.update(schedule.id, {
          status: ScheduleStatus.EXPIRED,
          retryCount,
          lastError: error.message,
        });
      } else {
        await this.repository.update(schedule.id, {
          retryCount,
          lastError: error.message,
        });
      }
    }
  }

  async updateScheduleStatus(
    id: string,
    status: ScheduleStatus,
  ): Promise<void> {
    await this.repository.update(id, { status });
  }
}
