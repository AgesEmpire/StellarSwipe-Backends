import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { Match } from '../matches/entities/match.entity';
import { User } from '../users/entities/user.entity';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { Swipe, SwipeDirection } from './entities/swipe.entity';

export const MATCH_CREATED_EVENT = 'match.created';

export interface MatchCreatedEvent {
  matchId: string;
  userIds: [string, string];
  matchedAt: Date;
}

export interface SwipeResult {
  id: string;
  swiperId: string;
  targetId: string;
  direction: SwipeDirection;
  createdAt: Date;
  matched: boolean;
  matchId: string | null;
}

const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class SwipesService {
  private readonly logger = new Logger(SwipesService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(swiperId: string, dto: CreateSwipeDto): Promise<SwipeResult> {
    const { swipe, match } = await this.dataSource.transaction(async (manager) => {
      const target = await manager.findOne(User, {
        where: { id: dto.targetId, isActive: true },
        select: { id: true },
      });
      if (!target) {
        throw new NotFoundException('Target user not found');
      }
      if (target.id === swiperId) {
        throw new BadRequestException('You cannot swipe on yourself');
      }

      const [userAId, userBId] = [swiperId, target.id].sort();
      // Serialize swipes within a pair: otherwise two simultaneous likes would
      // each miss the other's uncommitted row and no match would be created.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `swipe:${userAId}:${userBId}`,
      ]);

      const saved = await this.insertSwipe(manager, swiperId, target.id, dto.direction);

      const isMutual =
        dto.direction === SwipeDirection.LIKE &&
        (await manager.existsBy(Swipe, {
          swiperId: target.id,
          targetId: swiperId,
          direction: SwipeDirection.LIKE,
        }));

      return {
        swipe: saved,
        match: isMutual ? await manager.save(manager.create(Match, { userAId, userBId })) : null,
      };
    });

    // Emitted only once the transaction has committed.
    if (match) {
      this.emitMatchCreated(match);
    }

    return {
      id: swipe.id,
      swiperId: swipe.swiperId,
      targetId: swipe.targetId,
      direction: swipe.direction,
      createdAt: swipe.createdAt,
      matched: match !== null,
      matchId: match?.id ?? null,
    };
  }

  private async insertSwipe(
    manager: EntityManager,
    swiperId: string,
    targetId: string,
    direction: SwipeDirection,
  ): Promise<Swipe> {
    try {
      return await manager.save(manager.create(Swipe, { swiperId, targetId, direction }));
    } catch (error) {
      if ((error as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('You have already swiped on this user');
      }
      throw error;
    }
  }

  /** The match is already stored, so a failing listener must not fail the request. */
  private emitMatchCreated(match: Match): void {
    const event: MatchCreatedEvent = {
      matchId: match.id,
      userIds: [match.userAId, match.userBId],
      matchedAt: match.matchedAt,
    };
    try {
      this.eventEmitter.emit(MATCH_CREATED_EVENT, event);
    } catch (error) {
      this.logger.warn(`Failed to emit '${MATCH_CREATED_EVENT}': ${(error as Error).message}`);
    }
  }
}
