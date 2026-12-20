import { BaseEvent } from './base.event';
import { IsNotEmpty, IsString, validateSync } from 'class-validator';

export const MATCH_CREATED_EVENT = 'match.created';
export const MESSAGE_CREATED_EVENT = 'message.created';

/**
 * Emitted when two users like each other and a match is recorded
 */
export class MatchCreatedEvent extends BaseEvent {
  readonly eventName = MATCH_CREATED_EVENT;

  @IsNotEmpty()
  @IsString()
  readonly matchId: string;

  @IsNotEmpty()
  @IsString()
  readonly userAId: string;

  @IsNotEmpty()
  @IsString()
  readonly userBId: string;

  constructor(data: {
    matchId: string;
    userAId: string;
    userBId: string;
    correlationId?: string;
  }) {
    super(data.correlationId);
    Object.assign(this, data);
    this.validate();
  }

  validate(): void {
    const errors = validateSync(this);
    if (errors.length > 0) {
      throw new Error(`Match created event validation failed: ${JSON.stringify(errors)}`);
    }
  }
}

/**
 * Emitted when a chat message is sent within a match
 */
export class MessageCreatedEvent extends BaseEvent {
  readonly eventName = MESSAGE_CREATED_EVENT;

  @IsNotEmpty()
  @IsString()
  readonly messageId: string;

  @IsNotEmpty()
  @IsString()
  readonly matchId: string;

  @IsNotEmpty()
  @IsString()
  readonly senderId: string;

  @IsNotEmpty()
  @IsString()
  readonly recipientId: string;

  constructor(data: {
    messageId: string;
    matchId: string;
    senderId: string;
    recipientId: string;
    correlationId?: string;
  }) {
    super(data.correlationId);
    Object.assign(this, data);
    this.validate();
  }

  validate(): void {
    const errors = validateSync(this);
    if (errors.length > 0) {
      throw new Error(`Message created event validation failed: ${JSON.stringify(errors)}`);
    }
  }
}
