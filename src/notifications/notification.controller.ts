import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CursorPaginationDto } from '../common/pagination';
import { NotificationService } from './notification.service';
import { NotificationRetryService, RetryNotificationResult } from './notification-retry.service';
import { SendNotificationDto } from './dto/send-notification.dto';
import { Notification } from './entities/notification.entity';

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationRetryService: NotificationRetryService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Get unread notifications for the current user, newest first (cursor-paginated)',
  })
  @ApiResponse({ status: 400, description: 'Invalid pagination parameters' })
  async getNotifications(
    @Request() req: any,
    @Query() query: CursorPaginationDto,
  ) {
    return this.notificationService.findUnreadForUser(req.user.id, query);
  }

  @Post('send')
  @ApiOperation({ summary: 'Send a notification to a user' })
  @ApiResponse({ status: 201, description: 'Notification queued', type: Notification })
  async send(@Body() dto: SendNotificationDto): Promise<Notification> {
    return this.notificationService.send(dto);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a notification as read' })
  async markAsRead(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: any,
  ): Promise<Notification> {
    return this.notificationService.markAsRead(id, req.user.id);
  }

  @Patch('read-all')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  async markAllAsRead(@Request() req: any): Promise<{ updated: number }> {
    return this.notificationService.markAllAsRead(req.user.id);
  }

  @Post(':id/retry')
  @ApiOperation({ summary: 'Retry a failed, transiently-failed notification owned by the current user' })
  async retry(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: any,
  ): Promise<RetryNotificationResult> {
    return this.notificationRetryService.retry(id, req.user.id);
  }
}
