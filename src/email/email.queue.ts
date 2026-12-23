import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { SendEmailDto } from './dto/send-email.dto';

export const EMAIL_QUEUE = 'email';
export const SEND_EMAIL_JOB = 'send-email';

/** Queues outgoing emails so sending does not block the caller (#1737). */
@Injectable()
export class EmailQueueService {
  constructor(
    @InjectQueue(EMAIL_QUEUE)
    private readonly emailQueue: Queue<SendEmailDto>,
  ) {}

  async enqueue(dto: SendEmailDto): Promise<void> {
    await this.emailQueue.add(SEND_EMAIL_JOB, dto);
  }
}
