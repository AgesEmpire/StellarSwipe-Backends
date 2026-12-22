import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import {
  CursorPage,
  CursorPaginationDto,
  cursorPaginate,
} from '../common/pagination';
import { User } from '../users/entities/user.entity';
import { MatchProfileDto, MatchResponseDto } from './dto/match-response.dto';
import { Match } from './entities/match.entity';

const PROFILE_FIELDS = ['id', 'username', 'displayName', 'avatarUrl', 'bio'] as const;

@Injectable()
export class MatchesService {
  constructor(
    @InjectRepository(Match)
    private readonly matchRepository: Repository<Match>,
  ) {}

  /** Matches of a user, newest first. */
  async findAll(
    userId: string,
    pagination: CursorPaginationDto,
  ): Promise<CursorPage<MatchResponseDto>> {
    const page = await cursorPaginate(this.matchesOf(userId), pagination, {
      sortField: 'matchedAt',
    });
    return {
      data: page.data.map((match) => this.toResponse(match, userId)),
      meta: page.meta,
    };
  }

  async findOne(id: string, userId: string): Promise<MatchResponseDto> {
    const match = await this.matchesOf(userId).andWhere('match.id = :id', { id }).getOne();
    // Other users' matches are reported as missing so their existence is not leaked.
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    return this.toResponse(match, userId);
  }

  /**
   * Resolve the other participant of a match. Throws 404 when the match does
   * not exist and 403 when the user is not part of it.
   */
  async getOtherParticipantId(matchId: string, userId: string): Promise<string> {
    const match = await this.matchRepository.findOne({ where: { id: matchId } });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    if (match.userAId !== userId && match.userBId !== userId) {
      throw new ForbiddenException('You are not part of this match');
    }
    return match.userAId === userId ? match.userBId : match.userAId;
  }

  /**
   * Matches of a user with only the public profile columns of both sides. The
   * inner joins leave out matches whose other user has deleted their account.
   */
  private matchesOf(userId: string): SelectQueryBuilder<Match> {
    return this.matchRepository
      .createQueryBuilder('match')
      .innerJoin('match.userA', 'userA')
      .innerJoin('match.userB', 'userB')
      .select([
        'match',
        ...PROFILE_FIELDS.map((field) => `userA.${field}`),
        ...PROFILE_FIELDS.map((field) => `userB.${field}`),
      ])
      .where('(match.userAId = :userId OR match.userBId = :userId)', { userId });
  }

  private toResponse(match: Match, userId: string): MatchResponseDto {
    const [user, matchedUser] =
      match.userAId === userId ? [match.userA, match.userB] : [match.userB, match.userA];
    return {
      id: match.id,
      matchedAt: match.matchedAt,
      user: this.toProfile(user),
      matchedUser: this.toProfile(matchedUser),
    };
  }

  private toProfile(user: User): MatchProfileDto {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName ?? null,
      avatarUrl: user.avatarUrl ?? null,
      bio: user.bio ?? null,
    };
  }
}
