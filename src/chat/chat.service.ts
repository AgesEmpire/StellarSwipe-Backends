import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CursorPage, CursorPaginationDto, cursorPaginate } from '../common/pagination';
import { MatchesService } from '../matches/matches.service';
import { SocketEvent } from '../websocket/dto/socket-event.dto';
import { WebsocketGateway } from '../websocket/websocket.gateway';
import { Message } from './entities/message.entity';

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,
    private readonly matchesService: MatchesService,
    private readonly websocketGateway: WebsocketGateway,
  ) {}

  async sendMessage(matchId: string, senderId: string, content: string): Promise<Message> {
    const recipientId = await this.matchesService.getOtherParticipantId(matchId, senderId);
    const message = await this.messageRepository.save(
      this.messageRepository.create({ matchId, senderId, content }),
    );

    // The message is already stored, so a delivery failure must not fail the request.
    try {
      this.websocketGateway.emitToUser(recipientId, SocketEvent.CHAT_MESSAGE, message);
    } catch (error) {
      this.logger.warn(`Failed to emit message ${message.id}: ${(error as Error).message}`);
    }

    return message;
  }

  /** Message history, newest first. */
  async getMessages(
    matchId: string,
    userId: string,
    pagination: CursorPaginationDto,
  ): Promise<CursorPage<Message>> {
    await this.matchesService.getOtherParticipantId(matchId, userId);
    const query = this.messageRepository
      .createQueryBuilder('message')
      .where('message.matchId = :matchId', { matchId });
    return cursorPaginate(query, pagination);
  }
}
