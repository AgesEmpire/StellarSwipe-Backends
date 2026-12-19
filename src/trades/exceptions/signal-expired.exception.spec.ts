import { BadRequestException } from '@nestjs/common';
import { TradeExecutionFailedException } from '../errors/trade-failure-codes';
import { SignalExpiredException } from './signal-expired.exception';

describe('SignalExpiredException (#1598)', () => {
  const checkedAt = new Date('2026-01-01T00:00:00.000Z');

  it('is a typed 400 trade failure with expiry details', () => {
    const ex = new SignalExpiredException(
      'sig-1',
      new Date('2025-12-31T23:59:59.000Z'),
      checkedAt,
    );

    expect(ex).toBeInstanceOf(BadRequestException);
    expect(ex).toBeInstanceOf(TradeExecutionFailedException);
    expect(ex.getStatus()).toBe(400);
    expect(ex.code).toBe('TRADE_SIGNAL_EXPIRED');
    expect(ex.signalId).toBe('sig-1');
    expect(ex.expiresAt).toBe('2025-12-31T23:59:59.000Z');
    expect(ex.checkedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(ex.getResponse()).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: 'TRADE_SIGNAL_EXPIRED',
      message: 'The signal has expired.',
      retryable: false,
      details: {
        signalId: 'sig-1',
        expiresAt: '2025-12-31T23:59:59.000Z',
        checkedAt: '2026-01-01T00:00:00.000Z',
      },
    });
  });

  it('normalizes naive UTC strings and keeps invalid expiry as null', () => {
    const naive = new SignalExpiredException('sig-2', '2026-01-01T00:00:00', checkedAt);
    expect(naive.expiresAt).toBe('2026-01-01T00:00:00.000Z');

    const invalid = new SignalExpiredException('sig-3', 'not-a-date', checkedAt);
    expect(invalid.expiresAt).toBeNull();
    expect((invalid.getResponse() as any).details.expiresAt).toBeNull();
  });
});
