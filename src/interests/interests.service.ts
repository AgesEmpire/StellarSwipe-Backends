import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Interest } from './entities/interest.entity';
import { UserInterest } from './entities/user-interest.entity';

@Injectable()
export class InterestsService {
  constructor(
    @InjectRepository(Interest)
    private readonly interestRepository: Repository<Interest>,
  ) {}

  findAll(): Promise<Interest[]> {
    return this.interestRepository.find({ order: { name: 'ASC' } });
  }

  /** Replaces the user's selected interests and returns the new selection. */
  async updateUserInterests(
    userId: string,
    interestIds: string[],
  ): Promise<Interest[]> {
    return this.interestRepository.manager.transaction(async (manager) => {
      const interests = await manager.find(Interest, {
        where: { id: In(interestIds) },
        order: { name: 'ASC' },
      });
      if (interests.length !== interestIds.length) {
        throw new BadRequestException('One or more interests do not exist');
      }

      // Serialize concurrent updates for the same user.
      await manager.findOne(User, {
        where: { id: userId },
        select: ['id'],
        lock: { mode: 'pessimistic_write' },
      });
      await manager.delete(UserInterest, { userId });
      if (interests.length > 0) {
        await manager.insert(
          UserInterest,
          interests.map(({ id }) => ({ userId, interestId: id })),
        );
      }
      return interests;
    });
  }
}
