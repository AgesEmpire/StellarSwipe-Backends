import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Repository } from 'typeorm';
import { Queue } from 'bullmq';
import { AxiosError, AxiosResponse } from 'axios';
import { NotificationChannel } from '../../notifications/entities/notification.entity';
import { NotificationService } from '../../notifications/notification.service';
import { Webhook } from '../entities/webhook.entity';
import { WebhookDelivery } from '../entities/webhook-delivery.entity';
import { WebhookPayload } from '../dto/webhook-event.dto';
import {
  CURRENT_SIGNATURE_VERSION,
  SignatureGeneratorService,
} from './signature-generator.service';
import { WebhookDeliveryMetricsService } from './webhook-delivery-metrics.service';
import { sendWithValidatedRedirects } from './safe-webhook-http';
import {
  buildSignedWebhookHeaders,
  serializeWebhookBody,
} from '../signing/webhook-body-signature';
import {
  WEBHOOK_CONNECT_TIMEOUT_MS,
  WEBHOOK_DELIVERY_JOB,
  WEBHOOK_DELIVERY_JOB_OPTIONS,
  WEBHOOK_DELIVERY_QUEUE,
  WEBHOOK_FAILURE_DISABLE_THRESHOLD,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_MAX_RESPONSE_BYTES,
  WEBHOOK_PAUSE_RETENTION_MS,
  WEBHOOK_PAYLOAD_SCHEMA_VERSION,
  WEBHOOK_PERMANENTLY_FAILED_EVENT,
  WEBHOOK_REQUEST_TIMEOUT_MS,
  WEBHOOK_RESPONSE_BODY_MAX_CHARS,
  WEBHOOK_VERIFICATION_EVENT,
  WebhookDeliveryJobData,
  WebhookFailureKind,
  calculateWebhookBackoffDelay,
  classifyWebhookFailure,
} from '../jobs/webhook-delivery.constants';

export interface WebhookVerificationChallenge {
  event: typeof WEBHOOK_VERIFICATION_EVENT;
  webhookId: string;
  token: string;
  expiresAt: string;
}

@Injectable()
export class WebhookSenderService {
  private readonly logger = new Logger(WebhookSenderService.name);

  constructor(
    @InjectRepository(WebhookDelivery)
    private readonly deliveryRepo: Repository<WebhookDelivery>,
    @InjectRepository(Webhook)
    private readonly webhookRepo: Repository<Webhook>,
    @InjectQueue(WEBHOOK_DELIVERY_QUEUE)
    private readonly deliveryQueue: Queue<WebhookDeliveryJobData>,
    private readonly signatureGenerator: SignatureGeneratorService,
    private readonly eventEmitter: EventEmitter2,
    private readonly notificationService: NotificationService,
    @Optional()
    private readonly metrics?: WebhookDeliveryMetricsService,
  ) {}

  async deliverWebhook(
    webhook: Webhook,
    payload: WebhookPayload,
    schemaVersion = WEBHOOK_PAYLOAD_SCHEMA_VERSION,
  ): Promise<WebhookDelivery> {
    // Paused endpoints keep the event on record but never enqueue it; resume
    // releases it (see releasePausedDeliveries).
    const paused = webhook.paused;
    const delivery = this.deliveryRepo.create({
      webhookId: webhook.id,
      eventType: payload.event,
      eventId: payload.deliveryId,
      payload: payload as unknown as Record<string, unknown>,
      schemaVersion,
      status: 'pending',
      attempts: 0,
    });
    const saved = await this.deliveryRepo.save(delivery);

    if (!paused) await this.enqueueDelivery(saved.id, false);
    return saved;
  }

  /**
   * Moves held deliveries for a resumed endpoint back into the queue. Events
   * older than WEBHOOK_PAUSE_RETENTION_MS are expired rather than sent late.
   */
  async releasePausedDeliveries(
    webhookId: string,
    now = new Date(),
  ): Promise<{ released: number; expired: number }> {
    const held = await this.deliveryRepo.find({
      where: { webhookId, status: 'paused' },
      order: { createdAt: 'ASC' },
    });
    const cutoff = now.getTime() - WEBHOOK_PAUSE_RETENTION_MS;

    let released = 0;
    let expired = 0;
    for (const delivery of held) {
      if (delivery.createdAt.getTime() < cutoff) {
        delivery.status = 'expired';
        delivery.errorMessage = 'Expired while endpoint was paused';
        await this.deliveryRepo.save(delivery);
        expired++;
        continue;
      }
      delivery.status = 'pending';
      await this.deliveryRepo.save(delivery);
      await this.enqueueDelivery(delivery.id, false);
      released++;
    }

    this.logger.log(
      `Released paused deliveries: webhook=${webhookId} released=${released} expired=${expired}`,
    );
    return { released, expired };
  }

  /**
   * Sends an ownership-verification challenge to a destination that has not
   * been verified yet. Returns false instead of throwing on delivery failure so
   * the caller can let the owner request a new challenge.
   */
  async sendVerificationChallenge(
    webhook: Webhook,
    url: string,
    challenge: WebhookVerificationChallenge,
  ): Promise<boolean> {
    // signWithWebhookSecret already returns a versioned `v1=<hex>` value so
    // the destination can identify the signing algorithm up front.
    const signature = this.signatureGenerator.signWithWebhookSecret(
      challenge,
      webhook,
    );

    try {
      // #1615 — send the exact bytes that were signed.
      const body = serializeWebhookBody(challenge);
      // #1377 — validated/bounded redirect following instead of a raw
      // axios.post, so a verification destination can't redirect this
      // request into a private/internal address.
      await sendWithValidatedRedirects({
        url,
        method: 'post',
        data: body,
        headers: {
          'Content-Type': 'application/json',
          'X-StellarSwipe-Signature': signature,
          'X-StellarSwipe-Signature-Version': CURRENT_SIGNATURE_VERSION,
          'X-StellarSwipe-Event': WEBHOOK_VERIFICATION_EVENT,
          ...buildSignedWebhookHeaders(body, webhook),
        },
        timeout: WEBHOOK_REQUEST_TIMEOUT_MS,
        transitional: { clarifyTimeoutError: true },
        maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
      });
      return true;
    } catch (err) {
      this.logger.warn(
        `Webhook verification challenge failed: webhook=${webhook.id} url=${url} error=${(err as Error).message}`,
      );
      return false;
    }
  }

  async retryDelivery(deliveryId: string): Promise<void> {
    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
      relations: ['webhook'],
    });

    if (!delivery) {
      throw new Error(`Delivery not found: ${deliveryId}`);
    }

    if (!delivery.webhook.active) {
      throw new Error('Cannot retry delivery for an inactive webhook');
    }
    if (delivery.webhook.paused) {
      throw new Error('Cannot retry delivery for a paused webhook');
    }

    delivery.status = 'pending';
    delivery.nextRetryAt = undefined;
    delivery.errorMessage = undefined;
    await this.deliveryRepo.save(delivery);

    await this.enqueueDelivery(delivery.id, true);
  }

  async deliverQueuedDelivery(
    deliveryId: string,
    attempt: number,
    isFinalAttempt = false,
  ): Promise<void> {
    const delivery = await this.getDeliveryForAttempt(deliveryId);
    const webhook = delivery.webhook;

    // Paused after this job was queued: hold it without an HTTP attempt so it
    // is neither retried nor counted as a failure.
    if (webhook.paused) {
      delivery.status = 'paused';
      await this.deliveryRepo.save(delivery);
      return;
    }

    const payload = delivery.payload as unknown as WebhookPayload;

    // Issue #1030: during a rotation window, sign with nextSecret so the
    // consumer adopts the new key. Falls back to the current secret when no
    // rotation is in progress.
    const signingSecret = this.resolveSigningSecret(webhook);
    const signature = this.signatureGenerator.generateVersionedSignatureHeader(
      payload,
      signingSecret,
    );

    delivery.attempts = attempt;

    try {
      const response = await this.postAttempt(
        webhook,
        payload,
        signature,
        attempt,
        delivery.schemaVersion,
      );

      await this.recordDeliverySuccess(
        delivery,
        response.status,
        response.data,
      );
    } catch (err) {
      await this.recordDeliveryFailure(
        delivery,
        err as AxiosError,
        attempt,
        isFinalAttempt,
      );
      throw err;
    }
  }

  /**
   * Performs a single HTTP delivery attempt on an EXISTING delivery record,
   * updating it in-place. Used by the reconciliation job to avoid creating
   * duplicate delivery records.
   *
   * Returns true if delivery succeeded, false otherwise.
   */
  async retryInPlace(delivery: WebhookDelivery): Promise<boolean> {
    const webhook = delivery.webhook;
    if (!webhook?.active || webhook.paused) {
      this.logger.warn(
        `Skipping reconciliation retry: webhook inactive or paused: delivery=${delivery.id} webhookId=${delivery.webhookId}`,
      );
      return false;
    }

    const payload = delivery.payload as unknown as WebhookPayload;
    const signingSecret = this.resolveSigningSecret(webhook);
    const signature = this.signatureGenerator.generateVersionedSignatureHeader(
      payload,
      signingSecret,
    );

    delivery.attempts += 1;

    try {
      const response = await this.postAttempt(
        webhook,
        payload,
        signature,
        delivery.attempts,
        delivery.schemaVersion,
      );

      await this.recordDeliverySuccess(
        delivery,
        response.status,
        response.data,
      );

      this.logger.log(
        `Reconciliation delivery succeeded: delivery=${delivery.id} event=${payload.event} attempt=${delivery.attempts}`,
      );
      return true;
    } catch (err) {
      const isFinalAttempt = delivery.attempts >= WEBHOOK_MAX_ATTEMPTS;
      await this.recordDeliveryFailure(
        delivery,
        err as AxiosError,
        delivery.attempts,
        isFinalAttempt,
      );

      this.logger.warn(
        `Reconciliation delivery attempt ${delivery.attempts} failed: delivery=${delivery.id} event=${payload.event} error=${(err as Error).message}`,
      );
      return false;
    }
  }

  private resolveSigningSecret(webhook: Webhook, now = new Date()): string {
    const inRotationWindow =
      !!webhook.nextSecret &&
      !!webhook.rotationStartedAt &&
      !!webhook.rotationFinalizesAt &&
      now >= webhook.rotationStartedAt &&
      now <= webhook.rotationFinalizesAt;

    return inRotationWindow ? webhook.nextSecret! : webhook.secret;
  }

  /** Sends one HTTP attempt and records its latency and outcome. */
  private async postAttempt(
    webhook: Webhook,
    payload: WebhookPayload,
    signature: string,
    attempt: number,
    schemaVersion: number,
  ): Promise<AxiosResponse> {
    const startedAt = process.hrtime.bigint();
    const elapsedSeconds = () =>
      Number(process.hrtime.bigint() - startedAt) / 1e9;

    try {
      // #1615 — serialize once and send exactly the signed string, so the
      // receiver's HMAC over the raw body matches byte for byte.
      const body = serializeWebhookBody(payload);
      const headers = {
        ...this.buildHeaders(payload, signature, schemaVersion),
        ...buildSignedWebhookHeaders(body, webhook),
      };

      // #1377 — see sendWithValidatedRedirects: revalidates every redirect
      // hop against the SSRF rules instead of letting axios auto-follow a
      // 3xx straight into a private/internal address.
      const response = await sendWithValidatedRedirects({
        url: webhook.url,
        method: 'post',
        data: body,
        headers,
        timeout: WEBHOOK_REQUEST_TIMEOUT_MS,
        transitional: { clarifyTimeoutError: true },
        maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
        maxBodyLength: Infinity,
      });
      this.metrics?.recordAttempt({
        outcome: 'success',
        status: response.status,
        attempt,
        durationSeconds: elapsedSeconds(),
      });
      return response;
    } catch (err) {
      this.metrics?.recordAttempt({
        outcome: classifyWebhookFailure(err),
        status: (err as AxiosError).response?.status,
        attempt,
        durationSeconds: elapsedSeconds(),
      });
      throw err;
    }
  }

  private async enqueueDelivery(
    deliveryId: string,
    manualRetry: boolean,
  ): Promise<void> {
    await this.deliveryQueue.add(
      WEBHOOK_DELIVERY_JOB,
      { deliveryId, manualRetry },
      WEBHOOK_DELIVERY_JOB_OPTIONS,
    );
  }

  private async getDeliveryForAttempt(
    deliveryId: string,
  ): Promise<WebhookDelivery> {
    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
      relations: ['webhook'],
    });

    if (!delivery) {
      throw new Error(`Delivery not found: ${deliveryId}`);
    }

    if (!delivery.webhook?.active) {
      throw new Error('Cannot deliver webhook for an inactive registration');
    }

    return delivery;
  }

  private async recordDeliverySuccess(
    delivery: WebhookDelivery,
    responseStatus: number,
    responseData: unknown,
  ): Promise<void> {
    delivery.status = 'success';
    delivery.responseStatus = responseStatus;
    delivery.responseBody = this.serializeResponseBody(responseData);
    delivery.deliveredAt = new Date();
    delivery.nextRetryAt = undefined;
    delivery.errorMessage = undefined;
    await this.deliveryRepo.save(delivery);
    this.metrics?.recordFinalOutcome('delivered', delivery.attempts);

    await this.webhookRepo.update(delivery.webhook.id, {
      consecutiveFailures: 0,
    });

    this.logger.log(
      `Webhook delivered: webhook=${delivery.webhook.id} event=${delivery.eventType} attempt=${delivery.attempts}`,
    );
  }

  private async recordDeliveryFailure(
    delivery: WebhookDelivery,
    error: AxiosError,
    attempt: number,
    isFinalAttempt: boolean,
  ): Promise<void> {
    const kind: WebhookFailureKind = classifyWebhookFailure(error);
    delivery.attempts = attempt;
    delivery.responseStatus = error.response?.status;
    delivery.responseBody = error.response
      ? this.serializeResponseBody(error.response.data)
      : undefined;
    delivery.errorMessage = `[${kind}] ${error.message}`;

    if (isFinalAttempt) {
      delivery.status = 'permanently_failed';
      delivery.nextRetryAt = undefined;
      await this.deliveryRepo.save(delivery);
      this.metrics?.recordFinalOutcome('permanently_failed', attempt);
      await this.handlePermanentFailure(delivery, error);
      return;
    }

    const delayMs = calculateWebhookBackoffDelay(attempt);
    delivery.status = 'failed';
    delivery.nextRetryAt = new Date(Date.now() + delayMs);
    await this.deliveryRepo.save(delivery);
    this.metrics?.recordRetryScheduled(kind);

    this.logger.warn(
      `Webhook delivery attempt ${attempt}/${WEBHOOK_MAX_ATTEMPTS} failed [${kind}]: webhook=${delivery.webhook.id} event=${delivery.eventType} error=${error.message} nextRetry=${delivery.nextRetryAt.toISOString()}`,
    );
  }

  private async handlePermanentFailure(
    delivery: WebhookDelivery,
    error: AxiosError,
  ): Promise<void> {
    const failureState = await this.incrementConsecutiveFailures(
      delivery.webhook,
    );
    const event = {
      webhookId: delivery.webhook.id,
      deliveryId: delivery.id,
      userId: delivery.webhook.userId,
      url: delivery.webhook.url,
      eventType: delivery.eventType,
      eventId: delivery.eventId,
      attempts: delivery.attempts,
      consecutiveFailures: failureState.consecutiveFailures,
      disabled: failureState.disabled,
      error: error.message,
      occurredAt: new Date(),
    };

    this.eventEmitter.emit(WEBHOOK_PERMANENTLY_FAILED_EVENT, event);
    await this.notifyPermanentFailure(event);

    this.logger.error(
      `Webhook permanently failed: webhook=${delivery.webhook.id} delivery=${delivery.id} attempts=${delivery.attempts} error=${error.message}`,
    );
  }

  private async incrementConsecutiveFailures(
    webhook: Webhook,
  ): Promise<{ consecutiveFailures: number; disabled: boolean }> {
    await this.webhookRepo.increment(
      { id: webhook.id },
      'consecutiveFailures',
      1,
    );

    const fresh = await this.webhookRepo.findOne({ where: { id: webhook.id } });
    const consecutiveFailures =
      fresh?.consecutiveFailures ?? webhook.consecutiveFailures + 1;
    const disabled = consecutiveFailures >= WEBHOOK_FAILURE_DISABLE_THRESHOLD;

    if (disabled) {
      await this.webhookRepo.update(webhook.id, { active: false });
      this.logger.warn(
        `Webhook disabled after ${WEBHOOK_FAILURE_DISABLE_THRESHOLD} consecutive failures: ${webhook.id} url=${webhook.url}`,
      );
    }

    return { consecutiveFailures, disabled };
  }

  private async notifyPermanentFailure(event: {
    userId: string;
    webhookId: string;
    deliveryId: string;
    url: string;
    eventType: string;
    eventId: string;
    attempts: number;
    consecutiveFailures: number;
    disabled: boolean;
    error: string;
  }): Promise<void> {
    try {
      await this.notificationService.send({
        userId: event.userId,
        type: 'WEBHOOK_PERMANENTLY_FAILED',
        title: 'Webhook Delivery Permanently Failed',
        message: `Webhook delivery to ${event.url} failed permanently after ${event.attempts} attempts.`,
        channel: NotificationChannel.IN_APP,
        metadata: {
          webhookId: event.webhookId,
          deliveryId: event.deliveryId,
          eventType: event.eventType,
          eventId: event.eventId,
          consecutiveFailures: event.consecutiveFailures,
          disabled: event.disabled,
          error: event.error,
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to notify webhook owner ${event.userId} for delivery ${event.deliveryId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * `signature` is already a versioned `<version>=<hex>` value (see
   * `SignatureGeneratorService.generateVersionedSignatureHeader`), so it's
   * sent as-is. `X-StellarSwipe-Signature-Version` repeats the version in
   * its own header for subscribers that prefer not to parse it out of the
   * signature value.
   *
   * #1615 adds X-StellarSwipe-Timestamp and X-StellarSwipe-Webhook-Signature
   * (timestamped, exact-body, endpoint-secret signature) in postAttempt; see
   * signing/webhook-body-signature.ts. The legacy header is kept unchanged
   * for existing subscribers.
   */
  private buildHeaders(
    payload: WebhookPayload,
    signature: string,
    schemaVersion: number,
  ): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-StellarSwipe-Signature': signature,
      'X-StellarSwipe-Signature-Version': CURRENT_SIGNATURE_VERSION,
      'X-StellarSwipe-Event': payload.event,
      'X-StellarSwipe-Delivery-Id': payload.deliveryId,
      'X-StellarSwipe-Payload-Version': String(schemaVersion),
    };
  }

  private serializeResponseBody(data: unknown): string | undefined {
    if (data === undefined) return undefined;

    try {
      return JSON.stringify(data).slice(0, WEBHOOK_RESPONSE_BODY_MAX_CHARS);
    } catch {
      return String(data).slice(0, WEBHOOK_RESPONSE_BODY_MAX_CHARS);
    }
  }
}
