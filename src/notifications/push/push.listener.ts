import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  MATCH_CREATED_EVENT,
  MESSAGE_CREATED_EVENT,
  MatchCreatedEvent,
  MessageCreatedEvent,
} from '../../events/match.events';
import { PushPayload } from './fcm.service';
import { PushService } from './push.service';

@Injectable()
export class PushListener {
  private readonly logger = new Logger(PushListener.name);

  constructor(private readonly pushService: PushService) {}

  @OnEvent(MATCH_CREATED_EVENT, { async: true })
  async handleMatchCreated({
    matchId,
    userAId,
    userBId,
  }: MatchCreatedEvent): Promise<void> {
    const payload = {
      title: 'New match',
      body: 'You have a new match!',
      data: { type: MATCH_CREATED_EVENT, matchId },
    };
    await Promise.all(
      [userAId, userBId].map((userId) =>
        this.push(userId, `match-${matchId}`, payload),
      ),
    );
  }

  /** The message text is left out: it would show on lock screens and pass through FCM. */
  @OnEvent(MESSAGE_CREATED_EVENT, { async: true })
  async handleMessageCreated(event: MessageCreatedEvent): Promise<void> {
    await this.push(event.recipientId, `message-${event.messageId}`, {
      title: 'New message',
      body: 'You have received a new message.',
      data: {
        type: MESSAGE_CREATED_EVENT,
        matchId: event.matchId,
        messageId: event.messageId,
        senderId: event.senderId,
      },
    });
  }

  /** A failed push must not affect the match or message itself. */
  private async push(
    userId: string,
    eventKey: string,
    payload: PushPayload,
  ): Promise<void> {
    try {
      await this.pushService.sendToUser(userId, eventKey, payload);
    } catch (error) {
      this.logger.error(
        `Failed to queue push for ${eventKey}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
