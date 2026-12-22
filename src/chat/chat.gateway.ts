import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import { Socket } from 'socket.io';
import { MatchesService } from '../matches/matches.service';
import { SocketEvent } from '../websocket/dto/socket-event.dto';
import { WsJwtGuard } from '../websocket/guards/ws-jwt.guard';
import {
  WebsocketGateway,
  WS_GATEWAY_OPTIONS,
} from '../websocket/websocket.gateway';

/** Chat events sent by clients. Shares the socket server of WebsocketGateway. */
@WebSocketGateway(WS_GATEWAY_OPTIONS)
export class ChatGateway {
  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly wsJwtGuard: WsJwtGuard,
    private readonly matchesService: MatchesService,
    private readonly websocketGateway: WebsocketGateway,
  ) {}

  @SubscribeMessage(SocketEvent.TYPING_START)
  async handleTypingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { matchId?: string },
  ): Promise<void> {
    await this.forwardTyping(client, SocketEvent.TYPING_START, body?.matchId);
  }

  @SubscribeMessage(SocketEvent.TYPING_STOP)
  async handleTypingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { matchId?: string },
  ): Promise<void> {
    await this.forwardTyping(client, SocketEvent.TYPING_STOP, body?.matchId);
  }

  /** The user id comes from the verified token, never from the client's payload. */
  private async forwardTyping(
    client: Socket,
    event: SocketEvent,
    matchId?: string,
  ): Promise<void> {
    if (!isUUID(matchId)) {
      return;
    }
    try {
      const { sub: userId } = await this.wsJwtGuard.validateSocket(client);
      const recipientId = await this.matchesService.getOtherParticipantId(
        matchId,
        userId,
      );
      this.websocketGateway.emitToUser(recipientId, event, { matchId, userId });
    } catch (error) {
      this.logger.warn(
        `Dropped ${event} from socket ${client.id}: ${(error as Error).message}`,
      );
    }
  }
}
