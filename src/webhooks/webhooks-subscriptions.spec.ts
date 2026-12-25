/**
 * Issue #1766 — Webhook subscription endpoints
 *
 * POST /webhooks  — registers a URL and event type for delivery
 * DELETE /webhooks/:id — removes the subscription and stops future deliveries
 * Events are delivered via Bull queue with retry on failure
 */
jest.mock('uuid', () => ({ v4: () => 'mock-uuid' }));

import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { SUPPORTED_WEBHOOK_EVENTS } from './entities/webhook.entity';

describe('Webhook subscriptions (Issue #1766)', () => {
  let controller: WebhooksController;
  let service: jest.Mocked<Partial<WebhooksService>>;

  const userId = 'user-123';
  const webhookId = 'wh-abc';

  beforeEach(async () => {
    service = {
      register: jest.fn(),
      findAllForUser: jest.fn(),
      findOne: jest.fn(),
      remove: jest.fn(),
      update: jest.fn(),
      getSupportedEvents: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [WebhooksController],
      providers: [{ provide: WebhooksService, useValue: service }],
    }).compile();

    controller = module.get(WebhooksController);
  });

  afterEach(() => jest.clearAllMocks());

  // ── POST /webhooks ─────────────────────────────────────────────────────────

  describe('POST /webhooks', () => {
    it('registers a webhook and returns the subscription', async () => {
      const dto = { url: 'https://example.com/hook', events: ['trade.executed' as any] };
      const created = { id: webhookId, userId, url: dto.url, events: dto.events, active: true, secret: 's', createdAt: new Date() };
      (service.register as jest.Mock).mockResolvedValue(created);

      const result = await controller.register({ user: { id: userId } }, dto as any) as any;

      expect(service.register).toHaveBeenCalledWith(userId, dto);
      expect(result.id).toBe(webhookId);
    });
  });

  // ── DELETE /webhooks/:id ───────────────────────────────────────────────────

  describe('DELETE /webhooks/:id', () => {
    it('removes the subscription', async () => {
      (service.remove as jest.Mock).mockResolvedValue(undefined);
      await controller.remove({ user: { id: userId } }, webhookId);
      expect(service.remove).toHaveBeenCalledWith(userId, webhookId);
    });

    it('throws NotFoundException when webhook does not exist', async () => {
      (service.remove as jest.Mock).mockRejectedValue(new NotFoundException());
      await expect(controller.remove({ user: { id: userId } }, webhookId)).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when webhook belongs to another user', async () => {
      (service.remove as jest.Mock).mockRejectedValue(new ForbiddenException());
      await expect(controller.remove({ user: { id: userId } }, webhookId)).rejects.toThrow(ForbiddenException);
    });
  });

  // ── Event types ────────────────────────────────────────────────────────────

  describe('supported event types', () => {
    it('includes match.created for new-match notifications', () => {
      expect(SUPPORTED_WEBHOOK_EVENTS).toContain('match.created');
    });

    it('includes message.created for new-message notifications', () => {
      expect(SUPPORTED_WEBHOOK_EVENTS).toContain('message.created');
    });
  });
});
