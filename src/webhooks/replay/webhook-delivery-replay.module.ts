import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { UserRole } from '../../authorization/entities/user-role.entity';
import { Webhook } from '../entities/webhook.entity';
import { WebhookDelivery } from '../entities/webhook-delivery.entity';
import { WebhookReplayAudit } from '../entities/webhook-replay-audit.entity';
import { WEBHOOK_DELIVERY_QUEUE } from '../jobs/webhook-delivery.constants';
import { WebhookDeliveryReplayService } from './webhook-delivery-replay.service';

/** Per-subscription replay of a single failed delivery (#1616). */
@UseGuards(JwtAuthGuard)
@Controller('webhooks/subscriptions/:webhookId/deliveries/:deliveryId')
export class WebhookDeliveryReplayController {
  constructor(private readonly replays: WebhookDeliveryReplayService) {}

  @Post('replay')
  @HttpCode(HttpStatus.ACCEPTED)
  replay(
    @Request() req: { user: { id: string } },
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ) {
    return this.replays.replayFailedDelivery(req.user.id, webhookId, deliveryId);
  }

  @Get('replays')
  history(
    @Request() req: { user: { id: string } },
    @Param('webhookId', ParseUUIDPipe) webhookId: string,
    @Param('deliveryId', ParseUUIDPipe) deliveryId: string,
  ) {
    return this.replays.getReplayHistory(req.user.id, webhookId, deliveryId);
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([Webhook, WebhookDelivery, WebhookReplayAudit, UserRole]),
    BullModule.registerQueue({ name: WEBHOOK_DELIVERY_QUEUE }),
  ],
  controllers: [WebhookDeliveryReplayController],
  providers: [WebhookDeliveryReplayService],
  exports: [WebhookDeliveryReplayService],
})
export class WebhookDeliveryReplayModule {}
