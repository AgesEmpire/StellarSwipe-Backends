jest.mock('../services/safe-webhook-http', () => ({
  sendWithValidatedRedirects: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { sendWithValidatedRedirects } from '../services/safe-webhook-http';
import { SignatureGeneratorService } from '../services/signature-generator.service';
import { WebhookSenderService } from '../services/webhook-sender.service';
import {
  WEBHOOK_BODY_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  buildSignedWebhookHeaders,
  endpointSigningSecrets,
  serializeWebhookBody,
  signWebhookBody,
  unixSeconds,
  verifyWebhookBodySignature,
} from './webhook-body-signature';

const SECRET_A = 'a'.repeat(24) + 'endpoint-A-secret-value';
const SECRET_B = 'b'.repeat(24) + 'endpoint-B-secret-value';
const NEXT_SECRET = 'n'.repeat(24) + 'rotated-secret-value';
const NOW = new Date('2026-12-19T12:00:00Z');
const T = unixSeconds(NOW);

const payload = {
  event: 'trade.executed',
  deliveryId: 'd-1',
  timestamp: NOW.toISOString(),
  data: { tradeId: 't-1', amount: '10.5000000', memo: 'üñí€' },
};
const body = serializeWebhookBody(payload);

describe('webhook body signatures', () => {
  it('signs `${t}.${rawBody}` with HMAC-SHA256 and verifies the exact body', () => {
    const header = signWebhookBody(body, [SECRET_A], T);
    const expected = crypto.createHmac('sha256', SECRET_A).update(`${T}.${body}`).digest('hex');

    expect(header).toBe(`t=${T},v1=${expected}`);
    expect(verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }))
      .toEqual({ valid: true, timestamp: T, matchedSecretIndex: 0 });
    expect(
      verifyWebhookBodySignature({ rawBody: Buffer.from(body, 'utf8'), signatureHeader: header, secrets: [SECRET_A], now: NOW })
        .valid,
    ).toBe(true);
  });

  describe('tampered bodies', () => {
    const header = signWebhookBody(body, [SECRET_A], T);

    it.each([
      ['a changed value', body.replace('10.5000000', '99.5000000')],
      ['an added field', body.replace('"event"', '"admin":true,"event"')],
      ['re-serialized with whitespace', JSON.stringify(payload, null, 2)],
      ['reordered keys', JSON.stringify({ deliveryId: payload.deliveryId, ...payload })],
      ['a trailing newline', `${body}\n`],
      ['an empty body', ''],
    ])('rejects %s', (_label, tampered) => {
      expect(tampered).not.toBe(body);
      expect(
        verifyWebhookBodySignature({ rawBody: tampered, signatureHeader: header, secrets: [SECRET_A], now: NOW }),
      ).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
    });

    it('rejects a timestamp swapped into a valid signature', () => {
      const forged = header.replace(`t=${T}`, `t=${T + 60}`);
      expect(
        verifyWebhookBodySignature({ rawBody: body, signatureHeader: forged, secrets: [SECRET_A], now: NOW }),
      ).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
    });
  });

  describe('timestamps', () => {
    it('rejects a stale timestamp even with a correct signature', () => {
      const header = signWebhookBody(body, [SECRET_A], T - 301);
      expect(
        verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }),
      ).toEqual({ valid: false, reason: 'STALE_TIMESTAMP' });
    });

    it('accepts a timestamp exactly at the tolerance edge', () => {
      const header = signWebhookBody(body, [SECRET_A], T - 300);
      expect(
        verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }).valid,
      ).toBe(true);
    });

    it('honours a custom tolerance', () => {
      const header = signWebhookBody(body, [SECRET_A], T - 31);
      expect(
        verifyWebhookBodySignature({
          rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW, toleranceSeconds: 30,
        }),
      ).toEqual({ valid: false, reason: 'STALE_TIMESTAMP' });
    });

    it('rejects a timestamp too far in the future', () => {
      const header = signWebhookBody(body, [SECRET_A], T + 301);
      expect(
        verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }),
      ).toEqual({ valid: false, reason: 'FUTURE_TIMESTAMP' });
    });
  });

  it.each([
    ['missing', undefined, 'MISSING_HEADER'],
    ['without timestamp', `v1=${'0'.repeat(64)}`, 'MALFORMED_HEADER'],
    ['without signature', `t=${T}`, 'MALFORMED_HEADER'],
    ['with a non-hex signature', `t=${T},v1=zz`, 'MALFORMED_HEADER'],
    ['with a non-numeric timestamp', `t=abc,v1=${'0'.repeat(64)}`, 'MALFORMED_HEADER'],
    ['with a duplicated timestamp', `t=${T},t=${T},v1=${'0'.repeat(64)}`, 'MALFORMED_HEADER'],
  ])('rejects a header %s', (_label, header, reason) => {
    expect(
      verifyWebhookBodySignature({ rawBody: body, signatureHeader: header as string, secrets: [SECRET_A], now: NOW }),
    ).toEqual({ valid: false, reason });
  });

  it('ignores unknown signature schemes', () => {
    const header = `${signWebhookBody(body, [SECRET_A], T)},v9=whatever`;
    expect(
      verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }).valid,
    ).toBe(true);
  });

  it('is endpoint-scoped: another endpoint secret does not verify', () => {
    const header = signWebhookBody(body, [SECRET_A], T);
    expect(
      verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_B], now: NOW }),
    ).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
  });

  describe('rotation overlap', () => {
    const rotating = {
      secret: SECRET_A,
      nextSecret: NEXT_SECRET,
      rotationStartedAt: new Date(NOW.getTime() - 60_000),
      rotationFinalizesAt: new Date(NOW.getTime() + 3_600_000),
    };

    it('signs with the new and the current secret while a rotation is in progress', () => {
      expect(endpointSigningSecrets(rotating, NOW)).toEqual([NEXT_SECRET, SECRET_A]);

      const headers = buildSignedWebhookHeaders(body, rotating, NOW);
      const header = headers[WEBHOOK_BODY_SIGNATURE_HEADER];
      expect(header.match(/v1=/g)).toHaveLength(2);
      expect(headers[WEBHOOK_TIMESTAMP_HEADER]).toBe(String(T));

      // A receiver still on the old secret and one already on the new secret both verify.
      expect(verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }).valid)
        .toBe(true);
      expect(verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [NEXT_SECRET], now: NOW }).valid)
        .toBe(true);
    });

    it('keeps signing with both after the window until the rotation is finalized', () => {
      const late = new Date(rotating.rotationFinalizesAt.getTime() + 1_000);
      expect(endpointSigningSecrets(rotating, late)).toEqual([NEXT_SECRET, SECRET_A]);
    });

    it('signs with only the current secret before a rotation and after finalization', () => {
      expect(endpointSigningSecrets({ secret: SECRET_A }, NOW)).toEqual([SECRET_A]);
      expect(endpointSigningSecrets({ secret: NEXT_SECRET, nextSecret: null }, NOW)).toEqual([NEXT_SECRET]);
      expect(
        endpointSigningSecrets({ ...rotating, rotationStartedAt: new Date(NOW.getTime() + 60_000) }, NOW),
      ).toEqual([SECRET_A]);
    });

    it('the retired secret stops verifying once rotation is finalized', () => {
      const header = buildSignedWebhookHeaders(body, { secret: NEXT_SECRET }, NOW)[WEBHOOK_BODY_SIGNATURE_HEADER];
      expect(verifyWebhookBodySignature({ rawBody: body, signatureHeader: header, secrets: [SECRET_A], now: NOW }))
        .toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
    });
  });

  it('never exposes secrets in errors or output', () => {
    let message = '';
    try {
      signWebhookBody(body, [SECRET_A], -1);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/timestamp/);
    expect(message).not.toContain(SECRET_A);
    expect(() => signWebhookBody(body, [], T)).toThrow('no signing secret');
    expect(signWebhookBody(body, [SECRET_A], T)).not.toContain(SECRET_A);
    expect(verifyWebhookBodySignature({ rawBody: body, signatureHeader: 'x', secrets: [], now: NOW }))
      .toEqual({ valid: false, reason: 'NO_SECRETS' });
  });
});

describe('WebhookSenderService delivery signing', () => {
  const send = sendWithValidatedRedirects as jest.MockedFunction<typeof sendWithValidatedRedirects>;
  let logSpies: jest.SpyInstance[];

  const webhookFor = (secret: string, overrides: Record<string, unknown> = {}) => ({
    id: 'wh-1',
    userId: 'user-1',
    url: 'https://receiver.example.com/hooks',
    secret,
    active: true,
    paused: false,
    consecutiveFailures: 0,
    ...overrides,
  });

  function makeSender(webhook: ReturnType<typeof webhookFor>) {
    const delivery = {
      id: 'del-1',
      webhookId: webhook.id,
      webhook,
      eventType: payload.event,
      eventId: payload.deliveryId,
      payload,
      schemaVersion: 1,
      attempts: 0,
      status: 'pending',
    };
    const deliveryRepo = {
      findOne: jest.fn().mockResolvedValue(delivery),
      save: jest.fn().mockImplementation(async (d) => d),
    };
    const webhookRepo = {
      update: jest.fn().mockResolvedValue(undefined),
      increment: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue({ ...webhook, consecutiveFailures: 1 }),
    };
    const sender = new WebhookSenderService(
      deliveryRepo as any,
      webhookRepo as any,
      { add: jest.fn() } as any,
      new SignatureGeneratorService(),
      { emit: jest.fn() } as any,
      { send: jest.fn().mockResolvedValue(undefined) } as any,
    );
    return { sender, delivery };
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    send.mockReset();
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const loggedText = () => JSON.stringify(logSpies.flatMap((spy) => spy.mock.calls));

  it('sends exactly the signed body, verifiable with the endpoint secret only', async () => {
    send.mockResolvedValue({ status: 200, data: { ok: true } } as any);
    const { sender } = makeSender(webhookFor(SECRET_A));

    await sender.deliverQueuedDelivery('del-1', 1);

    const request = send.mock.calls[0][0];
    expect(typeof request.data).toBe('string');
    expect(request.data).toBe(body);
    const headers = request.headers as Record<string, string>;
    expect(headers[WEBHOOK_TIMESTAMP_HEADER]).toBe(String(T));
    expect(headers['X-StellarSwipe-Signature']).toMatch(/^v1=[a-f0-9]{64}$/);

    const verify = (secrets: string[]) =>
      verifyWebhookBodySignature({
        rawBody: request.data as string,
        signatureHeader: headers[WEBHOOK_BODY_SIGNATURE_HEADER],
        secrets,
        now: NOW,
      });
    expect(verify([SECRET_A]).valid).toBe(true);
    expect(verify([SECRET_B])).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
  });

  it('signs with both secrets during rotation', async () => {
    send.mockResolvedValue({ status: 204, data: undefined } as any);
    const { sender } = makeSender(
      webhookFor(SECRET_A, {
        nextSecret: NEXT_SECRET,
        rotationStartedAt: new Date(NOW.getTime() - 1_000),
        rotationFinalizesAt: new Date(NOW.getTime() + 60_000),
      }),
    );

    await sender.deliverQueuedDelivery('del-1', 1);

    const headers = send.mock.calls[0][0].headers as Record<string, string>;
    for (const secret of [SECRET_A, NEXT_SECRET]) {
      expect(
        verifyWebhookBodySignature({
          rawBody: body, signatureHeader: headers[WEBHOOK_BODY_SIGNATURE_HEADER], secrets: [secret], now: NOW,
        }).valid,
      ).toBe(true);
    }
  });

  it('never logs a secret on success, retryable failure or permanent failure', async () => {
    const rotating = webhookFor(SECRET_A, {
      nextSecret: NEXT_SECRET,
      rotationStartedAt: new Date(NOW.getTime() - 1_000),
      rotationFinalizesAt: new Date(NOW.getTime() + 60_000),
    });

    send.mockResolvedValueOnce({ status: 200, data: { echoed: 'ok' } } as any);
    await makeSender(rotating).sender.deliverQueuedDelivery('del-1', 1);

    const failure = Object.assign(new Error('Request failed with status code 500'), {
      isAxiosError: true,
      response: { status: 500, data: { error: 'boom' } },
    });
    send.mockRejectedValue(failure);
    await expect(makeSender(rotating).sender.deliverQueuedDelivery('del-1', 1, false)).rejects.toThrow();
    await expect(makeSender(rotating).sender.deliverQueuedDelivery('del-1', 8, true)).rejects.toThrow();

    const logs = loggedText();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(SECRET_A);
    expect(logs).not.toContain(NEXT_SECRET);
  });
});
