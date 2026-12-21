import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { WebhookDeliveryReplayService } from './webhook-delivery-replay.service';

const OWNER = 'owner-1';
const OPERATOR = 'operator-1';
const STRANGER = 'stranger-1';
const WEBHOOK = 'webhook-1';
const DELIVERY = 'delivery-1';

describe('WebhookDeliveryReplayService (#1616)', () => {
  let deliveries: any[];
  let audits: any[];
  let deliveryRepo: any;
  let auditRepo: any;
  let userRoleRepo: any;
  let queue: { add: jest.Mock };
  let service: WebhookDeliveryReplayService;

  const failedDelivery = (overrides: any = {}) => ({
    id: DELIVERY,
    webhookId: WEBHOOK,
    webhook: { id: WEBHOOK, userId: OWNER, active: true, paused: false },
    eventType: 'trade.executed',
    eventId: 'evt-1',
    payload: { event: 'trade.executed', deliveryId: 'orig', data: { id: 't1' } },
    schemaVersion: 2,
    status: 'permanently_failed',
    nextRetryAt: null,
    ...overrides,
  });

  const inFlightMatch = (d: any, where: any) =>
    d.replayOfDeliveryId === where.replayOfDeliveryId &&
    ['pending', 'failed'].includes(d.status);

  beforeEach(() => {
    deliveries = [failedDelivery()];
    audits = [];
    deliveryRepo = {
      findOne: jest.fn(async ({ where }) => {
        if (where.id) return deliveries.find((d) => d.id === where.id) ?? null;
        return deliveries.find((d) => inFlightMatch(d, where)) ?? null;
      }),
      find: jest.fn(async () => deliveries),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => {
        const row = { id: `replay-${deliveries.length}`, ...v };
        deliveries.push(row);
        return row;
      }),
      update: jest.fn(async (id, patch) => {
        Object.assign(deliveries.find((d) => d.id === id), patch);
      }),
    };
    auditRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => {
        const row = { id: `audit-${audits.length + 1}`, createdAt: new Date(), ...v };
        audits.push(row);
        return row;
      }),
      find: jest.fn(async () => [...audits].reverse()),
    };
    userRoleRepo = {
      find: jest.fn(async ({ where }) =>
        where.userId === OPERATOR
          ? [{ isActive: () => true, role: { name: 'webhook_operator' } }]
          : [],
      ),
    };
    queue = { add: jest.fn().mockResolvedValue(undefined) };
    service = new WebhookDeliveryReplayService(deliveryRepo, auditRepo, userRoleRepo, queue as any);
  });

  it('lets the subscription owner replay a failed delivery and links it to the original', async () => {
    const result = await service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY);

    expect(result.accessBasis).toBe('owner');
    expect(result.originalDeliveryId).toBe(DELIVERY);
    const replay = deliveries.find((d) => d.id === result.replayDeliveryId);
    expect(replay.replayOfDeliveryId).toBe(DELIVERY);
    expect(replay.payload).toMatchObject({ isReplay: true, originalDeliveryId: DELIVERY });
    expect(replay.schemaVersion).toBe(2);
    expect(queue.add).toHaveBeenCalledWith(
      'deliver-webhook',
      { deliveryId: replay.id, manualRetry: true },
      expect.objectContaining({ jobId: `webhook-replay-${replay.id}` }),
    );
    expect(audits).toEqual([
      expect.objectContaining({
        outcome: 'queued',
        originalDeliveryId: DELIVERY,
        replayDeliveryId: replay.id,
        accessBasis: 'owner',
        requestedBy: OWNER,
      }),
    ]);
  });

  it('lets an operator replay deliveries on a subscription they do not own', async () => {
    const result = await service.replayFailedDelivery(OPERATOR, WEBHOOK, DELIVERY);
    expect(result.accessBasis).toBe('operator');
    expect(audits[0]).toMatchObject({ outcome: 'queued', accessBasis: 'operator' });
  });

  it('denies and audits users without access', async () => {
    await expect(service.replayFailedDelivery(STRANGER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(queue.add).not.toHaveBeenCalled();
    expect(audits[0]).toMatchObject({ outcome: 'denied', reason: 'ACCESS_DENIED' });
  });

  it('requires the delivery to belong to the given subscription', async () => {
    await expect(
      service.replayFailedDelivery(OWNER, 'other-webhook', DELIVERY),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(audits.every((a) => a.outcome === 'denied')).toBe(true);
  });

  it.each([
    ['success', null],
    ['pending', null],
    ['failed', new Date(Date.now() + 60_000)],
  ])('rejects deliveries that are not terminally failed (%s)', async (status, nextRetryAt) => {
    deliveries[0] = failedDelivery({ status, nextRetryAt });
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('accepts a failed delivery with no retry scheduled', async () => {
    deliveries[0] = failedDelivery({ status: 'failed', nextRetryAt: null });
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).resolves.toBeDefined();
  });

  it('rejects a second replay while one is in flight', async () => {
    await service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY);
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(audits.map((a) => a.outcome)).toEqual(['queued', 'duplicate']);
  });

  it('turns a concurrent insert race (unique violation) into a duplicate', async () => {
    deliveryRepo.save.mockRejectedValueOnce({ driverError: { code: '23505' } });
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
    expect(audits[0]).toMatchObject({ outcome: 'duplicate', reason: 'IN_FLIGHT:concurrent' });
  });

  it('allows a new replay once the previous one has finished', async () => {
    const first = await service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY);
    deliveries.find((d) => d.id === first.replayDeliveryId).status = 'permanently_failed';
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).resolves.toBeDefined();
    expect(queue.add).toHaveBeenCalledTimes(2);
  });

  it('releases the in-flight slot when the queue is unavailable', async () => {
    queue.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    const replay = deliveries.find((d) => d.replayOfDeliveryId === DELIVERY);
    expect(replay.status).toBe('permanently_failed');
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).resolves.toBeDefined();
  });

  it('rejects replays to paused or inactive webhooks', async () => {
    deliveries[0] = failedDelivery({
      webhook: { id: WEBHOOK, userId: OWNER, active: true, paused: true },
    });
    await expect(service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns replay history linked to the original delivery', async () => {
    const result = await service.replayFailedDelivery(OWNER, WEBHOOK, DELIVERY);
    const history = await service.getReplayHistory(OWNER, WEBHOOK, DELIVERY);
    expect(history[0]).toMatchObject({
      originalDeliveryId: DELIVERY,
      replayDeliveryId: result.replayDeliveryId,
      outcome: 'queued',
      replayDeliveryStatus: 'pending',
    });
    await expect(service.getReplayHistory(STRANGER, WEBHOOK, DELIVERY)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
