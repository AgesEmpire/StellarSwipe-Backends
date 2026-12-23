import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { UserBlock } from './entities/user-block.entity';
import { UserReport } from './entities/user-report.entity';

@Injectable()
export class UserModerationService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(UserBlock)
    private readonly blockRepository: Repository<UserBlock>,
    @InjectRepository(UserReport)
    private readonly reportRepository: Repository<UserReport>,
  ) {}

  /** Idempotent: blocking an already-blocked user is a no-op. */
  async block(blockerId: string, blockedId: string): Promise<void> {
    await this.assertTargetUser(blockerId, blockedId);

    await this.blockRepository
      .createQueryBuilder()
      .insert()
      .into(UserBlock)
      .values({ blockerId, blockedId })
      .orIgnore()
      .execute();
  }

  async report(
    reporterId: string,
    reportedUserId: string,
    reason: string,
  ): Promise<UserReport> {
    await this.assertTargetUser(reporterId, reportedUserId);

    return this.reportRepository.save(
      this.reportRepository.create({ reporterId, reportedUserId, reason }),
    );
  }

  private async assertTargetUser(actorId: string, targetId: string): Promise<void> {
    if (actorId === targetId) {
      throw new BadRequestException('You cannot block or report yourself');
    }

    const exists = await this.userRepository.exists({ where: { id: targetId } });
    if (!exists) {
      throw new NotFoundException('User not found');
    }
  }
}
