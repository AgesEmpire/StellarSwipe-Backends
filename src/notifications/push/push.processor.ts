import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job } from 'bull';
import { Repository } from 'typeorm';
import { DeadLetterService } from '../../jobs/dead-letter.service';
import { DeviceToken } from './device-token.entity';
import { FcmService, isInvalidTokenError } from './fcm.service';
import { PUSH_QUEUE, SEND_PUSH_JOB, SendPushJob } from './push.service';

@Processor(PUSH_QUEUE)
export class PushProcessor {
  private readonly logger = new Logger(PushProcessor.name);

  constructor(
    @InjectRepository(DeviceToken)
    private readonly deviceTokenRepository: Repository<DeviceToken>,
    private readonly fcmService: FcmService,
    private readonly deadLetterService: DeadLetterService,
  ) {}

  @Process({ name: SEND_PUSH_JOB, concurrency: 10 })
  async handleSend({ data }: Job<SendPushJob>): Promise<void> {
    // Matching on the user too skips devices that changed hands since queueing.
    const device = await this.deviceTokenRepository.findOne({
      where: { id: data.deviceTokenId, userId: data.userId },
    });
    if (!device) {
      return;
    }

    try {
      await this.fcmService.send(device.token, data.payload);
    } catch (error) {
      if (!isInvalidTokenError(error)) {
        throw error; // triggers Bull retry
      }
      await this.deviceTokenRepository.delete({ id: device.id });
      this.logger.log(`Removed invalid device token ${device.id}`);
    }
  }

  @OnQueueFailed()
  async onFailed(job: Job<SendPushJob>, error: Error): Promise<void> {
    if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
      await this.deadLetterService.capture(job, error);
    }
  }
}
