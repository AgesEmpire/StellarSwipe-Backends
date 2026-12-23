import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';

/**
 * Permanently removes accounts whose deletion grace period has expired.
 * Related rows are removed by the database's ON DELETE CASCADE constraints.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @InjectRepository(User) private readonly userRepo: Repository<User>,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async runDailyAccountDeletion(): Promise<void> {
    this.logger.log('Starting scheduled account deletion');
    try {
      const purged = await this.purgeExpiredAccounts();
      this.logger.log(`Scheduled account deletion completed. Accounts removed: ${purged}`);
    } catch (error) {
      this.logger.error('Scheduled account deletion failed', error);
    }
  }

  /**
   * Hard-deletes every soft-deleted account whose scheduledDeletionAt has passed.
   * Each row is re-checked in its DELETE, so an account restored or rescheduled
   * after the SELECT is never removed. A failure on one account is logged and
   * does not stop the rest of the run.
   */
  async purgeExpiredAccounts(): Promise<number> {
    const now = new Date();
    const expired: { id: string }[] = await this.userRepo
      .createQueryBuilder('user')
      .select('user.id', 'id')
      .withDeleted()
      .where('user.deletedAt IS NOT NULL')
      .andWhere('user.scheduledDeletionAt <= :now', { now })
      .getRawMany();

    let purged = 0;
    for (const { id } of expired) {
      try {
        const result = await this.userRepo
          .createQueryBuilder()
          .delete()
          .from(User)
          .where('id = :id', { id })
          .andWhere('"deletedAt" IS NOT NULL')
          .andWhere('"scheduledDeletionAt" <= :now', { now })
          .execute();
        purged += result.affected ?? 0;
      } catch (error) {
        this.logger.error(`Failed to permanently delete account ${id}`, error as Error);
      }
    }
    return purged;
  }
}
