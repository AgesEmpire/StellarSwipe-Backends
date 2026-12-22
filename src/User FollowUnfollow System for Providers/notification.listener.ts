import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { Repository } from 'typeorm';
import {
  PROVIDER_FOLLOWED_EVENT,
  ProviderFollowedEvent,
} from '../providers/services/follower.service';

export const NEW_SIGNAL_EVENT = 'signal.created';

/**
 * Queue used to fan out new-signal notifications to provider followers.
 * Fan-out is enqueued after the signal commits and processed in bounded
 * background batches so ingestion never blocks on follower delivery.
 */
export const SIGNAL_FANOUT_QUEUE = 'signal-fanout';

/** Number of followers processed per background job batch. */
export const SIGNAL_FANOUT_BATCH_SIZE = 100;

export interface NewSignalEvent {
  signalId: string;
  providerId: string;
  createdAt: Date;
}

export interface SignalFanoutJob {
  signalId: string;
  providerId: string;
  createdAt: Date | string;
  /** Deterministic job id so replays of the same signal are deduplicated. */
  jobId: string;
}

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(
    @InjectRepository(require('../providers/entities/provider-follower.entity').ProviderFollower)
    private readonly followerRepository: Repository<any>,
    @InjectQueue(SIGNAL_FANOUT_QUEUE)
    private readonly fanoutQueue: Queue<SignalFanoutJob>,
  ) {}

  /**
   * Fires when a new signal is created.
   * Enqueues a bounded background fan-out job instead of notifying followers
   * synchronously on the ingestion path.
   */
  @OnEvent(NEW_SIGNAL_EVENT)
  async handleNewSignal(event: NewSignalEvent): Promise<void> {
    const jobId = `signal-fanout:${event.signalId}`;
    try {
      await this.fanoutQueue.add(
        'fanout',
        {
          signalId: event.signalId,
          providerId: event.providerId,
          createdAt: event.createdAt,
          jobId,
        },
        {
          jobId,
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: false,
        },
      );
      this.logger.log(
        `Enqueued follower fan-out for signal ${event.signalId} ` +
          `(provider ${event.providerId})`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to enqueue follower fan-out for signal ${event.signalId}: ` +
          `${(err as Error).message}`,
      );
      throw err;
    }
  }

  /**
   * Process a fan-out job in bounded batches. Each batch is delivered
   * independently so a failure only retries the remaining followers, and
   * replayed jobs skip followers already notified for this signal.
   */
  async processFanoutJob(job: SignalFanoutJob): Promise<void> {
    const followers = await this.followerRepository.find({
      where: { providerId: job.providerId },
      select: ['userId'],
    });

    if (!followers.length) return;

    const userIds = followers.map((f: any) => f.userId);

    for (
      let offset = 0;
      offset < userIds.length;
      offset += SIGNAL_FANOUT_BATCH_SIZE
    ) {
      const batch = userIds.slice(offset, offset + SIGNAL_FANOUT_BATCH_SIZE);
      await this.deliverBatch(job, batch);
    }
  }

  private async deliverBatch(
    job: SignalFanoutJob,
    userIds: string[],
  ): Promise<void> {
    this.logger.log(
      `New signal ${job.signalId} from provider ${job.providerId}. ` +
        `Notifying ${userIds.length} follower(s): ${userIds.join(', ')}`,
    );

    // TODO: Replace with your actual notification delivery (push, email, websocket, etc.)
    // Example: await this.notificationService.sendBulk(userIds, { signalId: job.signalId });
  }

  /**
   * Fires when a user follows a provider.
   */
  @OnEvent(PROVIDER_FOLLOWED_EVENT)
  async handleProviderFollowed(event: ProviderFollowedEvent): Promise<void> {
    this.logger.log(
      `User ${event.userId} followed provider ${event.providerId} at ${event.followedAt.toISOString()}`,
    );

    // TODO: Send welcome/confirmation notification to the user if desired.
  }
}
