import { InjectQueue } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { Repository } from 'typeorm';
import { DeviceToken } from './device-token.entity';
import { FcmService, PushPayload } from './fcm.service';
import { RegisterDeviceTokenDto } from './register-device-token.dto';

export const PUSH_QUEUE = 'push-notifications';
export const SEND_PUSH_JOB = 'send';

export interface SendPushJob {
  deviceTokenId: string;
  userId: string;
  payload: PushPayload;
}

@Injectable()
export class PushService {
  constructor(
    @InjectRepository(DeviceToken)
    private readonly deviceTokenRepository: Repository<DeviceToken>,
    @InjectQueue(PUSH_QUEUE)
    private readonly pushQueue: Queue<SendPushJob>,
    private readonly fcmService: FcmService,
  ) {}

  /** A token already known for another user moves to the one now signed in on the device. */
  async registerToken(
    userId: string,
    { token, platform }: RegisterDeviceTokenDto,
  ): Promise<void> {
    await this.deviceTokenRepository.upsert({ userId, token, platform }, [
      'token',
    ]);
  }

  /**
   * Queue one job per device, so that retrying a failed device does not notify
   * the others again. `eventKey` dedupes redelivered events.
   */
  async sendToUser(
    userId: string,
    eventKey: string,
    payload: PushPayload,
  ): Promise<void> {
    if (!this.fcmService.enabled) {
      return;
    }
    const devices = await this.deviceTokenRepository.find({
      where: { userId },
      select: { id: true },
    });
    if (devices.length === 0) {
      return;
    }
    await this.pushQueue.addBulk(
      devices.map(({ id }) => ({
        name: SEND_PUSH_JOB,
        data: { deviceTokenId: id, userId, payload },
        opts: {
          jobId: `${eventKey}-${id}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      })),
    );
  }
}
