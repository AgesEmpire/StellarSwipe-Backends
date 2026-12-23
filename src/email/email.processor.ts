import { Logger, BadRequestException } from '@nestjs/common';
import { Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { EmailService } from './email.service';
import { SendEmailDto } from './dto/send-email.dto';
import { EMAIL_QUEUE, SEND_EMAIL_JOB } from './email.queue';

@Processor(EMAIL_QUEUE)
export class EmailProcessor {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly emailService: EmailService) {}

  @Process(SEND_EMAIL_JOB)
  async handleSendEmail(job: Job<SendEmailDto>): Promise<void> {
    try {
      await this.emailService.sendEmail(job.data);
    } catch (error) {
      if (error instanceof BadRequestException) {
        // Permanent failures (unsubscribed, invalid address, unknown template)
        // cannot succeed on retry, so stop retrying and fail the job.
        job.discard();
        this.logger.warn(`Email job ${job.id} rejected permanently: ${error.message}`);
      }
      throw error; // Re-throw so Bull retries transient failures with backoff
    }
  }
}
