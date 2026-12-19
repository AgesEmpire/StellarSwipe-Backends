import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { Match } from './entities/match.entity';
import { Swipe, SwipeDirection } from './entities/swipe.entity';

export const MATCH_CREATED_EVENT = 'match.created';

export interface MatchCreatedEvent {
  matchId: string;
  userAId: string;
  userBId: string;
  matchedAt: Date;
}

export interface CreateSwipeResult {
  swipe: Swipe;
  match: Match | null;
}

@Injectable()
export class SwipesService {
  constructor(
    @InjectRepository(Swipe)
    private readonly swipeRepository: Repository<Swipe>,
    @InjectRepository(Match)
    private readonly matchRepository: Repository<Match>,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async createSwipe(dto: CreateSwipeDto): Promise<CreateSwipeResult> {
    if (dto.swiperId === dto.targetId) {
      throw new BadRequestException('A user cannot swipe on themselves');
    }

    const existing = await this.swipeRepository.findOne({
      where: { swiperId: dto.swiperId, targetId: dto.targetId },
    });
    if (existing) {
      throw new ConflictException('Swipe already recorded for this target');
    }

    let swipe: Swipe;
    try {
      swipe = await this.swipeRepository.save(
        this.swipeRepository.create({
          swiperId: dto.swiperId,
          targetId: dto.targetId,
          direction: dto.direction,
        }),
      );
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException('Swipe already recorded for this target');
      }
      throw error;
    }

    let match: Match | null = null;
    if (dto.direction === SwipeDirection.LIKE) {
      const reciprocal = await this.swipeRepository.findOne({
        where: {
          swiperId: dto.targetId,
          targetId: dto.swiperId,
          direction: SwipeDirection.LIKE,
        },
      });

      if (reciprocal) {
        match = await this.createMatchIfAbsent(dto.swiperId, dto.targetId);
      }
    }

    return { swipe, match };
  }

  private async createMatchIfAbsent(
    firstUserId: string,
    secondUserId: string,
  ): Promise<Match> {
    const [userAId, userBId] = [firstUserId, secondUserId].sort();
    const existing = await this.matchRepository.findOne({
      where: { userAId, userBId },
    });
    if (existing) {
      return existing;
    }

    let match: Match;
    try {
      match = await this.matchRepository.save(
        this.matchRepository.create({ userAId, userBId }),
      );
    } catch (error) {
      if (!this.isUniqueViolation(error)) {
        throw error;
      }
      const raced = await this.matchRepository.findOne({
        where: { userAId, userBId },
      });
      if (!raced) {
        throw error;
      }
      return raced;
    }

    const event: MatchCreatedEvent = {
      matchId: match.id,
      userAId,
      userBId,
      matchedAt: match.matchedAt,
    };
    this.eventEmitter.emit(MATCH_CREATED_EVENT, event);
    return match;
  }

  private isUniqueViolation(error: unknown): boolean {
    const candidate = error as {
      code?: string;
      driverError?: { code?: string };
    } | null;
    return (
      candidate?.code === '23505' || candidate?.driverError?.code === '23505'
    );
  }
}
