import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, MoreThanOrEqual } from 'typeorm';
import { MATCH_CREATED_EVENT, MatchCreatedEvent } from '../events/match.events';
import { Match } from '../matches/entities/match.entity';
import { User } from '../users/entities/user.entity';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { Swipe, SwipeDirection } from './entities/swipe.entity';
import { SwipeUndoSession } from './entities/swipe-undo-session.entity';

export const SUPER_LIKE_DAILY_LIMIT = 5;

/** Directions that count as a positive signal towards a mutual match. */
const POSITIVE_DIRECTIONS = [SwipeDirection.LIKE, SwipeDirection.SUPER_LIKE];

export interface SwipeResult {
  id: string;
  swiperId: string;
  targetId: string;
  direction: SwipeDirection;
  createdAt: Date;
  matched: boolean;
  matchId: string | null;
}

export interface UndoSwipeResult {
  undoneSwipeId: string;
  targetId: string;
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

      if (dto.direction === SwipeDirection.SUPER_LIKE) {
        await this.assertSuperLikeQuota(manager, swiperId);
      }

      const saved = await this.insertSwipe(manager, swiperId, target.id, dto.direction);

      const isMutual =
        POSITIVE_DIRECTIONS.includes(dto.direction) &&
        (await manager.existsBy(Swipe, {
          swiperId: target.id,
          targetId: swiperId,
          direction: In(POSITIVE_DIRECTIONS),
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

  /**
   * Deletes the user's most recent swipe. Allowed once per session, and never
   * for a swipe whose pair has been matched. The session claim is written first
   * inside the transaction, so any rejection below rolls it back.
   */
  async undoLast(swiperId: string, sessionId: string | undefined): Promise<UndoSwipeResult> {
    if (!sessionId) {
      throw new ForbiddenException('Undo requires an authenticated session');
    }

    return this.dataSource.transaction(async (manager) => {
      // Serialize undos per user so two sessions cannot both target the same swipe.
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `swipe-undo:${swiperId}`,
      ]);

      await this.consumeUndo(manager, swiperId, sessionId);

      const latest = await manager.findOne(Swipe, {
        where: { swiperId },
        order: { createdAt: 'DESC' },
      });
      if (!latest) {
        throw new NotFoundException('No swipe to undo');
      }

      // Same pair lock as create(), so an undo cannot race a match being formed.
      const [userAId, userBId] = [swiperId, latest.targetId].sort();
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `swipe:${userAId}:${userBId}`,
      ]);

      if (await manager.existsBy(Match, { userAId, userBId })) {
        throw new ConflictException('Cannot undo a swipe that resulted in a match');
      }

      await manager.delete(Swipe, { id: latest.id });

      return { undoneSwipeId: latest.id, targetId: latest.targetId };
    });
  }

  private async consumeUndo(
    manager: EntityManager,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await manager.save(manager.create(SwipeUndoSession, { sessionId, userId }));
    } catch (error) {
      if ((error as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
        throw new ForbiddenException('Undo has already been used in this session');
      }
      throw error;
    }
  }

  /**
   * Counts the user's super likes since midnight UTC. Locks per user, not per
   * pair, so concurrent super likes to different targets cannot both pass the check.
   */
  private async assertSuperLikeQuota(manager: EntityManager, swiperId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `super_like:${swiperId}`,
    ]);

    const now = new Date();
    const startOfDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const used = await manager.countBy(Swipe, {
      swiperId,
      direction: SwipeDirection.SUPER_LIKE,
      createdAt: MoreThanOrEqual(startOfDay),
    });

    if (used >= SUPER_LIKE_DAILY_LIMIT) {
      const resetAt = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Daily super like limit of ${SUPER_LIKE_DAILY_LIMIT} reached`,
          resetAt: resetAt.toISOString(),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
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
    try {
      this.eventEmitter.emit(
        MATCH_CREATED_EVENT,
        new MatchCreatedEvent({
          matchId: match.id,
          userAId: match.userAId,
          userBId: match.userBId,
        }),
      );
    } catch (error) {
      this.logger.warn(`Failed to emit '${MATCH_CREATED_EVENT}': ${(error as Error).message}`);
    }
  }
}
