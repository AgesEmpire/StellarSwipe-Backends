import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { ScheduleModule } from '@nestjs/schedule';
import { Notification } from './entities/notification.entity';
import { NotificationPreference } from './preferences/entities/notification-preference.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { UserConsent } from './entities/user-consent.entity';
import { NotificationDeliveryAuditLog } from './entities/notification-delivery-audit-log.entity';
import { ConsentService } from './consent.service';
import { ConsentController } from './consent.controller';
import { PreferencesService } from './preferences/preferences.service';
import { PreferencesController } from './preferences/preferences.controller';
import { NotificationPreferencesService } from './preferences/notification-preferences.service';
import { PreferenceController } from './preferences/preference.controller';
import { UserNotificationPreferencesController } from './preferences/user-notification-preferences.controller';
import {
  NotificationService,
  NOTIFICATION_QUEUE,
} from './notification.service';
import { NotificationsService } from './notifications.service';
import { NotificationController } from './notification.controller';
import { NotificationRetryService } from './notification-retry.service';
import { NotificationProcessor } from './notification.processor';
import { WebsocketModule } from '../websocket/websocket.module';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationTcpController } from './notification-tcp.controller';
import { JobsModule } from '../jobs/jobs.module';
import { DigestService } from './digest/digest.service';
import { I18nModule } from '../i18n/i18n.module';
import { NotificationProviderReceipt } from './entities/notification-provider-receipt.entity';
import { NotificationReceiptService } from './receipts/notification-receipt.service';
import { NotificationReceiptController } from './receipts/notification-receipt.controller';
import { MatchMessageListener } from './listeners/match-message.listener';
import { DeviceToken } from './push/device-token.entity';
import { DeviceTokenController } from './push/device-token.controller';
import { FcmService } from './push/fcm.service';
import { PushListener } from './push/push.listener';
import { PushProcessor } from './push/push.processor';
import { PUSH_QUEUE, PushService } from './push/push.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Notification,
      NotificationPreference,
      NotificationTemplate,
      UserConsent,
      NotificationDeliveryAuditLog,
      NotificationProviderReceipt,
      DeviceToken,
    ]),
    BullModule.registerQueue(
      { name: NOTIFICATION_QUEUE },
      { name: PUSH_QUEUE },
    ),
    ScheduleModule.forRoot(),
    JobsModule,
    WebsocketModule,
    I18nModule,
  ],
  controllers: [
    NotificationController,
    PreferencesController,
    PreferenceController,
    UserNotificationPreferencesController,
    NotificationTcpController,
    ConsentController,
    DeviceTokenController,
  ],
  providers: [
    NotificationService,
    NotificationsService,
    PreferencesService,
    NotificationPreferencesService,
    NotificationProcessor,
    NotificationTemplateService,
    ConsentService,
    DigestService,
    NotificationRetryService,
    MatchMessageListener,
    FcmService,
    PushService,
    PushProcessor,
    PushListener,
  ],
  exports: [
    NotificationService,
    NotificationsService,
    PreferencesService,
    NotificationPreferencesService,
    NotificationTemplateService,
    ConsentService,
    DigestService,
  ],
})
export class NotificationsModule implements OnModuleInit {
  constructor(private readonly templateService: NotificationTemplateService) {}

  async onModuleInit() {
    // Ensure default templates exist on startup
    await this.templateService.ensureDefaultTemplates();
  }
}
