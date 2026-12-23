import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bull';
import { EmailService } from './email.service';
import { SendGridProvider } from './providers/sendgrid.provider';
import { SESProvider } from './providers/ses.provider';
import { EmailLog } from './entities/email-log.entity';
import { UnsubscribeList } from './entities/unsubscribe-list.entity';
import { TemplateEngineService } from './template-engine.service';
import { EmailTemplateRegistry } from './email-template.registry';
import { EMAIL_QUEUE, EmailQueueService } from './email.queue';
import { EmailProcessor } from './email.processor';
import { BACKGROUND_JOB_OPTIONS } from '../common/bull/background-job.constants';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([EmailLog, UnsubscribeList]),
    BullModule.registerQueue({
      name: EMAIL_QUEUE,
      defaultJobOptions: BACKGROUND_JOB_OPTIONS,
    }),
  ],
  providers: [
    EmailService,
    SendGridProvider,
    SESProvider,
    TemplateEngineService,
    EmailTemplateRegistry,
    EmailQueueService,
    EmailProcessor,
  ],
  exports: [EmailService, TemplateEngineService, EmailQueueService],
})
export class EmailModule {}
