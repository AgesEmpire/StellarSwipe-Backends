import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { In, Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { AssignmentStatus, UserRole } from '../../authorization/entities/user-role.entity';
import { DeliveryStatus, WebhookDelivery } from '../entities/webhook-delivery.entity';
import {
  WebhookReplayAccessBasis,
  WebhookReplayAudit,
  WebhookReplayOutcome,
} from '../entities/webhook-replay-audit.entity';
import {
  WEBHOOK_DELIVERY_JOB,
  WEBHOOK_DELIVERY_JOB_OPTIONS,
  WEBHOOK_DELIVERY_QUEUE,
  WebhookDeliveryJobData,
} from '../jobs/webhook-delivery.constants';

/** Roles allowed to replay deliveries on subscriptions they do not own. */
export const WEBHOOK_REPLAY_OPERATOR_ROLES = ['admin', 'webhook_operator'];

/** Replay deliveries in these states are still in flight and block another replay. */
export const IN_FLIGHT_REPLAY_STATUSES: DeliveryStatus[] = ['pending', 'failed'];

const PG_UNIQUE_VIOLATION = '23505';
const isUniqueViolation = (e: unknown): boolean =>
  (e as any)?.code === PG_UNIQUE_VIOLATION ||
  (e as any)?.driverError?.code === PG_UNIQUE_VIOLATION;

export interface WebhookDeliveryReplayResult {
  auditId: string;
  originalDeliveryId: string;
  replayDeliveryId: string;
  webhookId: string;
  accessBasis: WebhookReplayAccessBasis;
  status: DeliveryStatus;
  queuedAt: string;
}

export interface WebhookReplayHistoryEntry {
  auditId: string;
  originalDeliveryId: string;
  replayDeliveryId: string | null;
  requestedBy: string;
  outcome: WebhookReplayOutcome;
  accessBasis: WebhookReplayAccessBasis | null;
  reason: string | null;
  replayDeliveryStatus: DeliveryStatus | null;
  createdAt: string;
}

/**
 * Replays one failed delivery of one subscription (#1616). Every attempt,
 * allowed or not, is written to the append-only replay audit log and linked
 * to the original delivery.
 */
@Injectable()
export class WebhookDeliveryReplayService {
  private readonly logger = new Logger(WebhookDeliveryReplayService.name);

  constructor(
    @InjectRepository(WebhookDelivery)
    private readonly deliveryRepo: Repository<WebhookDelivery>,
    @InjectRepository(WebhookReplayAudit)
    private readonly auditRepo: Repository<WebhookReplayAudit>,
    @InjectRepository(UserRole)
    private readonly userRoleRepo: Repository<UserRole>,
    @InjectQueue(WEBHOOK_DELIVERY_QUEUE)
    private readonly deliveryQueue: Queue<WebhookDeliveryJobData>,
  ) {}

  async replayFailedDelivery(
    actorId: string,
    webhookId: string,
    deliveryId: string,
  ): Promise<WebhookDeliveryReplayResult> {
    const audit = (
      outcome: WebhookReplayOutcome,
      reason?: string,
      accessBasis?: WebhookReplayAccessBasis,
      replayDeliveryId?: string,
    ) =>
      this.auditRepo.save(
        this.auditRepo.create({
          requestedBy: actorId,
          originalDeliveryId: deliveryId,
          targetWebhookId: webhookId,
          outcome,
          reason,
          accessBasis: accessBasis ?? null,
          replayDeliveryId,
        }),
      );

    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
      relations: ['webhook'],
    });
    // A delivery of another subscription is reported as missing, so the
    // endpoint cannot be used to probe delivery IDs across subscriptions.
    if (!delivery || delivery.webhookId !== webhookId || !delivery.webhook) {
      await audit('denied', 'DELIVERY_NOT_FOUND');
      throw new NotFoundException(`Delivery ${deliveryId} not found for webhook ${webhookId}`);
    }

    const accessBasis = await this.resolveAccess(actorId, delivery.webhook.userId);
    if (!accessBasis) {
      await audit('denied', 'ACCESS_DENIED');
      throw new ForbiddenException('Not authorized to replay deliveries for this webhook');
    }

    if (!this.isReplayableFailure(delivery)) {
      await audit('denied', `NOT_FAILED:${delivery.status}`, accessBasis);
      throw new ConflictException(
        `Only failed deliveries with no pending retry can be replayed (status: ${delivery.status})`,
      );
    }

    if (!delivery.webhook.active || delivery.webhook.paused) {
      await audit('denied', 'WEBHOOK_INACTIVE', accessBasis);
      throw new ConflictException('Webhook must be active and not paused to replay deliveries');
    }

    const inFlight = await this.deliveryRepo.findOne({
      where: { replayOfDeliveryId: deliveryId, status: In(IN_FLIGHT_REPLAY_STATUSES) },
    });
    if (inFlight) {
      await audit('duplicate', `IN_FLIGHT:${inFlight.id}`, accessBasis);
      throw new ConflictException(`A replay of delivery ${deliveryId} is already in progress`);
    }

    let replay: WebhookDelivery;
    try {
      replay = await this.deliveryRepo.save(
        this.deliveryRepo.create({
          webhookId,
          eventType: delivery.eventType,
          eventId: uuidv4(),
          payload: {
            ...(delivery.payload ?? {}),
            deliveryId: uuidv4(),
            isReplay: true,
            originalDeliveryId: deliveryId,
          },
          schemaVersion: delivery.schemaVersion,
          status: 'pending',
          attempts: 0,
          replayOfDeliveryId: deliveryId,
        }),
      );
    } catch (error) {
      // The partial unique index closes the race between two concurrent
      // requests that both passed the in-flight check above.
      if (isUniqueViolation(error)) {
        await audit('duplicate', 'IN_FLIGHT:concurrent', accessBasis);
        throw new ConflictException(`A replay of delivery ${deliveryId} is already in progress`);
      }
      throw error;
    }

    try {
      await this.deliveryQueue.add(
        WEBHOOK_DELIVERY_JOB,
        { deliveryId: replay.id, manualRetry: true },
        { ...WEBHOOK_DELIVERY_JOB_OPTIONS, jobId: `webhook-replay-${replay.id}` },
      );
    } catch (error) {
      // Release the in-flight slot so the replay can be requested again.
      await this.deliveryRepo.update(replay.id, {
        status: 'permanently_failed',
        errorMessage: 'Replay could not be queued',
      });
      await audit('denied', 'QUEUE_UNAVAILABLE', accessBasis, replay.id);
      this.logger.error(`Replay enqueue failed for delivery ${deliveryId}: ${(error as Error).message}`);
      throw new ServiceUnavailableException('Replay could not be queued; try again later');
    }

    const record = await audit('queued', undefined, accessBasis, replay.id);
    this.logger.log(
      `Webhook delivery replay queued: original=${deliveryId} replay=${replay.id} webhook=${webhookId} by=${actorId} (${accessBasis})`,
    );

    return {
      auditId: record.id,
      originalDeliveryId: deliveryId,
      replayDeliveryId: replay.id,
      webhookId,
      accessBasis,
      status: replay.status,
      queuedAt: (record.createdAt ?? new Date()).toISOString(),
    };
  }

  /** Audit history of every replay request for one delivery, newest first. */
  async getReplayHistory(
    actorId: string,
    webhookId: string,
    deliveryId: string,
  ): Promise<WebhookReplayHistoryEntry[]> {
    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
      relations: ['webhook'],
    });
    if (!delivery || delivery.webhookId !== webhookId || !delivery.webhook) {
      throw new NotFoundException(`Delivery ${deliveryId} not found for webhook ${webhookId}`);
    }
    if (!(await this.resolveAccess(actorId, delivery.webhook.userId))) {
      throw new ForbiddenException('Not authorized to view replays for this webhook');
    }

    const audits = await this.auditRepo.find({
      where: { originalDeliveryId: deliveryId, targetWebhookId: webhookId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    const replayIds = audits.map((a) => a.replayDeliveryId).filter((id): id is string => !!id);
    const replays = replayIds.length
      ? await this.deliveryRepo.find({ where: { id: In(replayIds) } })
      : [];
    const statusById = new Map(replays.map((d) => [d.id, d.status]));

    return audits.map((a) => ({
      auditId: a.id,
      originalDeliveryId: a.originalDeliveryId,
      replayDeliveryId: a.replayDeliveryId ?? null,
      requestedBy: a.requestedBy,
      outcome: a.outcome,
      accessBasis: a.accessBasis ?? null,
      reason: a.reason ?? null,
      replayDeliveryStatus: a.replayDeliveryId ? (statusById.get(a.replayDeliveryId) ?? null) : null,
      createdAt: new Date(a.createdAt).toISOString(),
    }));
  }

  private isReplayableFailure(delivery: WebhookDelivery): boolean {
    if (delivery.status === 'permanently_failed') return true;
    // A `failed` delivery with a scheduled retry is still being retried
    // automatically; replaying it would send the event twice.
    return delivery.status === 'failed' && !delivery.nextRetryAt;
  }

  private async resolveAccess(
    actorId: string,
    ownerId: string,
  ): Promise<WebhookReplayAccessBasis | null> {
    if (!actorId) return null;
    if (actorId === ownerId) return 'owner';

    const assignments = await this.userRoleRepo.find({
      where: { userId: actorId, status: AssignmentStatus.ACTIVE },
      relations: ['role'],
    });
    const isOperator = assignments.some(
      (ur) =>
        (typeof ur.isActive !== 'function' || ur.isActive()) &&
        WEBHOOK_REPLAY_OPERATOR_ROLES.includes(String(ur.role?.name ?? '').toLowerCase()),
    );
    return isOperator ? 'operator' : null;
  }
}
