import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { SocketEvent } from '../websocket/dto/socket-event.dto';
import { WebsocketGateway } from '../websocket/websocket.gateway';
import { Match } from './entities/match.entity';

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
    private readonly websocketGateway: WebsocketGateway,
  ) {}

  findActive(userId: string): Promise<Match[]> {
    return this.matchRepository.find({
      where: [
        { userAId: userId, unmatchedAt: IsNull() },
        { userBId: userId, unmatchedAt: IsNull() },
      ],
      order: { createdAt: 'DESC' },
    });
  }

  /** Archives the match and notifies both participants. */
  async unmatch(matchId: string, userId: string): Promise<void> {
    const match = await this.findActiveMatch(matchId, userId);
    if (!match) {
      throw new NotFoundException('Match not found');
    }

    const unmatchedAt = new Date();
    // Conditional update: only one of two simultaneous requests archives it.
    const { affected } = await this.matchRepository.update(
      { id: matchId, unmatchedAt: IsNull() },
      { unmatchedAt },
    );
    if (!affected) {
      throw new NotFoundException('Match not found');
    }

    for (const participantId of [match.userAId, match.userBId]) {
      this.websocketGateway.emitToUser(
        participantId,
        SocketEvent.MATCH_UNMATCHED,
        { matchId, unmatchedAt },
      );
    }
  }

  /** Messaging code must call this before delivering a message in a match. */
  async assertCanMessage(matchId: string, userId: string): Promise<void> {
    if (!(await this.findActiveMatch(matchId, userId))) {
      throw new ForbiddenException('Messaging requires an active match');
    }
  }

  private findActiveMatch(
    matchId: string,
    userId: string,
  ): Promise<Match | null> {
    return this.matchRepository.findOne({
      where: [
        { id: matchId, userAId: userId, unmatchedAt: IsNull() },
        { id: matchId, userBId: userId, unmatchedAt: IsNull() },
      ],
    });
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
