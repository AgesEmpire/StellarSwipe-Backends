import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  CursorPage,
  CursorPaginationDto,
  cursorPaginate,
} from '../common/pagination';
import {
  MESSAGE_CREATED_EVENT,
  MessageCreatedEvent,
} from '../events/match.events';
import { MatchesService } from '../matches/matches.service';
import { SocketEvent } from '../websocket/dto/socket-event.dto';
import { WebsocketGateway } from '../websocket/websocket.gateway';
import { Message } from './entities/message.entity';

export const DELETED_MESSAGE_PLACEHOLDER = 'This message was deleted';

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,
    private readonly matchesService: MatchesService,
    private readonly websocketGateway: WebsocketGateway,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async sendMessage(
    matchId: string,
    senderId: string,
    content: string,
  ): Promise<Message> {
    const recipientId = await this.matchesService.getOtherParticipantId(
      matchId,
      senderId,
    );
    const message = await this.messageRepository.save(
      this.messageRepository.create({ matchId, senderId, content }),
    );

    // The message is already stored, so a delivery failure must not fail the request.
    this.emitSafely(recipientId, SocketEvent.CHAT_MESSAGE, message);
    try {
      this.eventEmitter.emit(
        MESSAGE_CREATED_EVENT,
        new MessageCreatedEvent({
          messageId: message.id,
          matchId,
          senderId,
          recipientId,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Failed to emit '${MESSAGE_CREATED_EVENT}' for ${message.id}: ${(error as Error).message}`,
      );
    }

    return message;
  }

  /**
   * Deletes a message the caller authored. The row is kept with `deletedAt` set and
   * its content replaced by a placeholder. Deleting an already deleted message is a no-op.
   */
  async deleteMessage(
    matchId: string,
    userId: string,
    messageId: string,
  ): Promise<Message> {
    const recipientId = await this.matchesService.getOtherParticipantId(
      matchId,
      userId,
    );
    const message = await this.messageRepository.findOne({
      where: { id: messageId, matchId },
    });
    if (!message) {
      throw new NotFoundException('Message not found');
    }
    if (message.senderId !== userId) {
      throw new ForbiddenException('You can only delete your own messages');
    }
    if (message.deletedAt) {
      return message;
    }

    message.content = DELETED_MESSAGE_PLACEHOLDER;
    message.deletedAt = new Date();
    const deleted = await this.messageRepository.save(message);

    this.emitSafely(recipientId, SocketEvent.CHAT_MESSAGE_DELETED, {
      matchId,
      messageId: deleted.id,
      deletedAt: deleted.deletedAt,
    });

    return deleted;
  }

  /** Message history, newest first. Loading the first page marks received messages as read. */
  async getMessages(
    matchId: string,
    userId: string,
    pagination: CursorPaginationDto,
  ): Promise<CursorPage<Message>> {
    const otherUserId = await this.matchesService.getOtherParticipantId(
      matchId,
      userId,
    );
    if (!pagination.cursor) {
      await this.markAsRead(matchId, userId, otherUserId);
    }
    const query = this.messageRepository
      .createQueryBuilder('message')
      .where('message.matchId = :matchId', { matchId });
    return cursorPaginate(query, pagination);
  }

  private async markAsRead(
    matchId: string,
    readerId: string,
    senderId: string,
  ): Promise<void> {
    const readAt = new Date();
    const { raw } = await this.messageRepository
      .createQueryBuilder()
      .update(Message)
      .set({ readAt })
      .where({ matchId, senderId, readAt: IsNull() })
      .returning('id')
      .execute();
    if (raw.length > 0) {
      this.emitSafely(senderId, SocketEvent.CHAT_READ, {
        matchId,
        readerId,
        messageIds: raw.map(({ id }: { id: string }) => id),
        readAt,
      });
    }
  }

  private emitSafely(
    userId: string,
    event: SocketEvent,
    payload: unknown,
  ): void {
    try {
      this.websocketGateway.emitToUser(userId, event, payload);
    } catch (error) {
      this.logger.warn(
        `Failed to emit '${event}': ${(error as Error).message}`,
      );
    }
  }
}
