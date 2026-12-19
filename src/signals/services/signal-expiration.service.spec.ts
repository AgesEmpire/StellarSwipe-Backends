import { SignalStatus, SignalOutcome } from '../entities/signal.entity';
import { SignalExpirationService } from './signal-expiration.service';

function makeSignal(overrides: Record<string, any> = {}) {
  return {
    id: 'sig-1',
    status: SignalStatus.ACTIVE,
    outcome: SignalOutcome.PENDING,
    expiresAt: new Date('2026-01-01T00:00:00.000Z'),
    gracePeriodEndsAt: null,
    closedAt: null,
    copiedPositions: [],
    ...overrides,
  } as any;
}

function makeService(signals: any[] = []) {
  const qb: any = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(signals),
  };
  const signalRepository = {
    find: jest.fn().mockResolvedValue(signals),
    findOne: jest.fn(async ({ where }: any) =>
      signals.find((signal) => signal.id === where.id) ?? null,
    ),
    findOneOrFail: jest.fn(async ({ where }: any) => {
      const found = signals.find((signal) => signal.id === where.id);
      if (!found) throw new Error('not found');
      return found;
    }),
    createQueryBuilder: jest.fn().mockReturnValue(qb),
    save: jest.fn(async (signal: any) => signal),
  };
  const positionRepository = {
    find: jest.fn().mockResolvedValue([]),
  };
  const service = new SignalExpirationService(
    signalRepository as any,
    positionRepository as any,
  );
  return { service, signalRepository, positionRepository, qb };
}

describe('SignalExpirationService UTC boundaries (#1598)', () => {
  const expiry = new Date('2026-01-01T00:00:00.000Z');
  const justBefore = new Date('2025-12-31T23:59:59.999Z');
  const exact = new Date('2026-01-01T00:00:00.000Z');
  const after = new Date('2026-01-01T00:00:00.001Z');

  it('checks expiry just before, exactly at, and after the boundary', async () => {
    const { service, signalRepository } = makeService([makeSignal({ expiresAt: expiry })]);

    await expect(service.checkSignalExpiration('sig-1', justBefore)).resolves.toMatchObject({
      isExpired: false,
      isInGracePeriod: false,
    });
    await expect(service.checkSignalExpiration('sig-1', exact)).resolves.toMatchObject({
      isExpired: true,
      isInGracePeriod: false,
    });
    await expect(service.checkSignalExpiration('sig-1', after)).resolves.toMatchObject({
      isExpired: true,
      isInGracePeriod: false,
    });
    expect(signalRepository.findOne).toHaveBeenCalledWith({
      where: { id: 'sig-1' },
      relations: ['copiedPositions'],
    });
  });

  it('keeps grace period active until its UTC end boundary', async () => {
    const graceEnd = new Date('2026-01-01T00:30:00.000Z');
    const { service } = makeService([
      makeSignal({
        status: SignalStatus.EXPIRED,
        outcome: SignalOutcome.EXPIRED,
        expiresAt: expiry,
        gracePeriodEndsAt: graceEnd,
      }),
    ]);

    await expect(
      service.checkSignalExpiration('sig-1', new Date('2026-01-01T00:29:59.999Z')),
    ).resolves.toMatchObject({ isExpired: true, isInGracePeriod: true });
    await expect(
      service.checkSignalExpiration('sig-1', graceEnd),
    ).resolves.toMatchObject({ isExpired: true, isInGracePeriod: false });
  });

  it('queries expired signals using the provided UTC instant', async () => {
    const { service, signalRepository } = makeService([]);

    await service.findExpiredSignals(exact);

    expect(signalRepository.find).toHaveBeenCalledWith({
      where: {
        status: SignalStatus.ACTIVE,
        expiresAt: expect.objectContaining({ _value: exact }),
      },
      relations: ['copiedPositions'],
    });
  });

  it('queries approaching expiration within the UTC window', async () => {
    const { service, signalRepository, qb } = makeService([]);

    await service.findSignalsApproachingExpiration(5, exact);

    expect(signalRepository.createQueryBuilder).toHaveBeenCalledWith('signal');
    expect(qb.andWhere).toHaveBeenCalledWith('signal.expiresAt <= :threshold', {
      threshold: new Date('2026-01-01T00:05:00.000Z'),
    });
    expect(qb.andWhere).toHaveBeenCalledWith('signal.expiresAt > :now', { now: exact });
  });

  it('marks a signal expired at the current instant without grace', async () => {
    const signal = makeSignal();
    const { service, signalRepository } = makeService([signal]);

    const result = await service.markSignalExpired('sig-1', undefined, exact);

    expect(result.status).toBe(SignalStatus.EXPIRED);
    expect(result.outcome).toBe(SignalOutcome.EXPIRED);
    expect(result.closedAt).toEqual(exact);
    expect(result.gracePeriodEndsAt).toBeNull();
    expect(signalRepository.save).toHaveBeenCalledWith(signal);
  });

  it('computes grace period end from the supplied delayed-job clock', async () => {
    const delayedNow = new Date('2026-01-01T02:00:00.000Z');
    const { service } = makeService([makeSignal()]);

    const result = await service.markSignalExpired('sig-1', 30, delayedNow);

    expect(result.gracePeriodEndsAt).toEqual(new Date('2026-01-01T02:30:00.000Z'));
  });

  it('uses the supplied clock for closed, cancelled, and summary timestamps', async () => {
    const closed = makeService([makeSignal()]);
    const closedResult = await closed.service.markSignalClosed(
      'sig-1',
      SignalOutcome.MANUALLY_CLOSED,
      exact,
    );
    expect(closedResult.closedAt).toEqual(exact);

    const cancelled = makeService([makeSignal()]);
    const cancelledResult = await cancelled.service.cancelSignal('sig-1', exact);
    expect(cancelledResult.closedAt).toEqual(exact);

    const expiredSignal = makeSignal({ id: 'sig-expired' });
    const graceSignal = makeSignal({
      id: 'sig-grace',
      status: SignalStatus.EXPIRED,
      outcome: SignalOutcome.EXPIRED,
      gracePeriodEndsAt: new Date('2026-01-01T00:10:00.000Z'),
    });
    const summary = makeService([expiredSignal, graceSignal]);
    summary.signalRepository.find
      .mockResolvedValueOnce([expiredSignal])
      .mockResolvedValueOnce([graceSignal]);

    const result = await summary.service.getExpirationSummary(exact);

    expect(result.checkedAt).toEqual(exact);
    expect(result.totalExpired).toBe(1);
    expect(result.totalInGracePeriod).toBe(1);
    expect(result.signals).toHaveLength(2);
  });

  it('throws when checking an unknown signal', async () => {
    const { service } = makeService([]);
    await expect(service.checkSignalExpiration('missing', exact)).rejects.toThrow(
      'Signal missing not found',
    );
  });
});
