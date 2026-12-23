import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CursorPage, CursorPaginationDto } from '../common/pagination';
import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { Message } from './entities/message.entity';

@ApiTags('Chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@ApiParam({ name: 'matchId', description: 'UUID of the match' })
@Controller('chat/:matchId/messages')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post()
  @ApiOperation({ summary: 'Send a message to the other user of a match' })
  @ApiResponse({ status: 201, description: 'Message stored and emitted to the recipient' })
  @ApiResponse({ status: 403, description: 'Not part of this match' })
  @ApiResponse({ status: 404, description: 'Match not found' })
  async sendMessage(
    @Param('matchId', ParseUUIDPipe) matchId: string,
    @Body() dto: SendMessageDto,
    @Request() req: { user: { id: string } },
  ): Promise<Message> {
    return this.chatService.sendMessage(matchId, req.user.id, dto.content);
  }

  @Delete(':messageId')
  @ApiOperation({
    summary: 'Delete your own message; its content is replaced with a placeholder',
    description: 'The other user is notified with a `chat:message:deleted` event.',
  })
  @ApiParam({ name: 'messageId', description: 'UUID of the message' })
  @ApiResponse({ status: 200, description: 'Message marked as deleted' })
  @ApiResponse({ status: 403, description: 'Not part of this match, or not the author' })
  @ApiResponse({ status: 404, description: 'Match or message not found' })
  async deleteMessage(
    @Param('matchId', ParseUUIDPipe) matchId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Request() req: { user: { id: string } },
  ): Promise<Message> {
    return this.chatService.deleteMessage(matchId, req.user.id, messageId);
  }

  @Get()
  @ApiOperation({
    summary: 'Get the message history of a match, newest first (cursor-paginated)',
    description:
      'Fetching the first page (no cursor) opens the conversation: messages received ' +
      'so far are marked as read and the sender is notified with a `chat:read` event.',
  })
  @ApiResponse({ status: 200, description: 'Page of messages' })
  @ApiResponse({ status: 403, description: 'Not part of this match' })
  @ApiResponse({ status: 404, description: 'Match not found' })
  async getMessages(
    @Param('matchId', ParseUUIDPipe) matchId: string,
    @Query() query: CursorPaginationDto,
    @Request() req: { user: { id: string } },
  ): Promise<CursorPage<Message>> {
    return this.chatService.getMessages(matchId, req.user.id, query);
  }
}
