import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  MATCH_CREATED_EVENT,
  MESSAGE_CREATED_EVENT,
  MatchCreatedEvent,
  MessageCreatedEvent,
} from '../../events/match.events';
import { NotificationService } from '../notification.service';
import { SendNotificationDto } from '../dto/send-notification.dto';
import {
  NotificationChannel,
  NotificationType,
} from '../entities/notification.entity';

/**
 * Persists an in-app notification for every new match and chat message.
 * `sendForEvent` dedupes on the event id, so redelivered events are safe.
 */
@Injectable()
export class MatchMessageListener {
  private readonly logger = new Logger(MatchMessageListener.name);

  constructor(private readonly notificationService: NotificationService) {}

  @OnEvent(MATCH_CREATED_EVENT, { async: true })
  async handleMatchCreated(event: MatchCreatedEvent): Promise<void> {
    await Promise.all([
      this.notifyOfMatch(event, event.userAId, event.userBId),
      this.notifyOfMatch(event, event.userBId, event.userAId),
    ]);
  }

  @OnEvent(MESSAGE_CREATED_EVENT, { async: true })
  async handleMessageCreated(event: MessageCreatedEvent): Promise<void> {
    await this.notify(`${MESSAGE_CREATED_EVENT}:${event.messageId}`, {
      userId: event.recipientId,
      type: NotificationType.NEW_MESSAGE,
      title: 'New message',
      message: 'You have received a new message.',
      channel: NotificationChannel.IN_APP,
      metadata: {
        messageId: event.messageId,
        matchId: event.matchId,
        senderId: event.senderId,
      },
    });
  }

  private notifyOfMatch(
    event: MatchCreatedEvent,
    userId: string,
    matchedUserId: string,
  ): Promise<void> {
    return this.notify(`${MATCH_CREATED_EVENT}:${event.matchId}:${userId}`, {
      userId,
      type: NotificationType.NEW_MATCH,
      title: 'New match',
      message: 'You have a new match!',
      channel: NotificationChannel.IN_APP,
      metadata: { matchId: event.matchId, matchedUserId },
    });
  }

  /** A failed notification must not affect the match or message itself. */
  private async notify(eventId: string, dto: SendNotificationDto): Promise<void> {
    try {
      await this.notificationService.sendForEvent(eventId, dto);
    } catch (error) {
      this.logger.error(
        `Failed to create notification for event ${eventId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
