import { RiskManagerService, UserBalance } from './risk-manager.service';

function makeService() {
  const queryBuilder: any = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(0),
    getRawOne: jest.fn().mockResolvedValue({ totalVolume: '0' }),
  };
  const tradeRepository = {
    count: jest.fn().mockResolvedValue(0),
    createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
  };
  const configService = {
    get: jest.fn((_key: string, fallback: unknown) => fallback),
  };
  return new RiskManagerService(tradeRepository as any, configService as any);
}

const dto = {
  userId: '11111111-1111-4111-8111-111111111111',
  signalId: '22222222-2222-4222-8222-222222222222',
  side: 'buy',
  amount: 10,
} as any;

const balance: UserBalance = {
  available: '10000.00000000',
  locked: '0.00000000',
  total: '10000.00000000',
};

describe('RiskManagerService expiry window (#1598)', () => {
  const expiry = new Date('2026-01-01T00:00:00.000Z');
  const signal = { entryPrice: '0.15', status: 'active', expiresAt: expiry };

  it('accepts a signal one millisecond before its UTC expiry', async () => {
    const result = await makeService().validateTrade(
      dto,
      signal,
      balance,
      new Date('2025-12-31T23:59:59.999Z'),
    );

    expect(result.isValid).toBe(true);
    expect(result.errors).not.toContain('Signal has expired');
    expect(result.warnings).toContain('Signal is expiring soon');
  });

  it('rejects a signal exactly at its expiry boundary', async () => {
    const result = await makeService().validateTrade(
      dto,
      signal,
      balance,
      new Date('2026-01-01T00:00:00.000Z'),
    );

    expect(result.isValid).toBe(false);
    expect(result.errors).toContain('Signal has expired');
  });

  it('rejects after expiry and interprets naive strings as UTC', async () => {
    const naiveSignal = {
      ...signal,
      expiresAt: '2026-01-01T00:00:00' as unknown as Date,
    };
    const atBoundary = await makeService().validateTrade(
      dto,
      naiveSignal,
      balance,
      new Date('2026-01-01T00:00:00.000Z'),
    );
    const beforeBoundary = await makeService().validateTrade(
      dto,
      naiveSignal,
      balance,
      new Date('2025-12-31T23:59:59.999Z'),
    );

    expect(atBoundary.errors).toContain('Signal has expired');
    expect(beforeBoundary.errors).not.toContain('Signal has expired');
  });

  it('fails closed for an invalid expiry timestamp', async () => {
    const result = await makeService().validateTrade(
      dto,
      { ...signal, expiresAt: 'invalid' as unknown as Date },
      balance,
      new Date('2025-01-01T00:00:00.000Z'),
    );

    expect(result.isValid).toBe(false);
    expect(result.errors).toContain('Signal has expired');
  });

  it('keeps the inactive status error alongside expiry validation', async () => {
    const result = await makeService().validateTrade(
      dto,
      { ...signal, status: 'closed' },
      balance,
      new Date('2026-01-01T00:00:00.000Z'),
    );

    expect(result.errors.some((e) => e.startsWith('Signal is not active'))).toBe(true);
    expect(result.errors).toContain('Signal has expired');
  });
});
