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
  }
}
