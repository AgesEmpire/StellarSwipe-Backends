import { ProcessExpirationsJob } from './process-expirations.job';

function makeJob(signalExpirationService: any, expirationHandlerService: any) {
  const notificationService = {
    sendExpirationWarning: jest.fn(),
    sendExpirationNotification: jest.fn(),
  };
  return new ProcessExpirationsJob(
    signalExpirationService,
    expirationHandlerService,
    notificationService as any,
  );
}

describe('ProcessExpirationsJob delayed expiration handling (#1598)', () => {
  it('marks a signal expired when a delayed check finds the validity window ended', async () => {
    const marked = { id: 'sig-1', status: 'expired' };
    const signalExpirationService = {
      checkSignalExpiration: jest.fn().mockResolvedValue({
        signalId: 'sig-1',
        isExpired: true,
        isInGracePeriod: false,
        gracePeriodEndsAt: null,
        openPositionsCount: 0,
      }),
      markSignalExpired: jest.fn().mockResolvedValue(marked),
    };
    const expirationHandlerService = {
      handleSignalExpiration: jest.fn().mockResolvedValue({ positionsClosed: 1, errors: [] }),
    };
    const job = makeJob(signalExpirationService, expirationHandlerService);

    const result = await job.handleCheckSignalExpiration({
      data: { signalId: 'sig-1' },
    } as any);

    expect(signalExpirationService.checkSignalExpiration).toHaveBeenCalledWith('sig-1');
    expect(signalExpirationService.markSignalExpired).toHaveBeenCalledWith('sig-1', 30);
    expect(expirationHandlerService.handleSignalExpiration).toHaveBeenCalledWith(marked);
    expect(result).toEqual({
      success: true,
      result: { positionsClosed: 1, errors: [] },
    });
  });

  it('leaves a signal untouched when it is still inside its validity window', async () => {
    const checkResult = {
      signalId: 'sig-1',
      isExpired: false,
      isInGracePeriod: false,
      gracePeriodEndsAt: null,
      openPositionsCount: 0,
    };
    const signalExpirationService = {
      checkSignalExpiration: jest.fn().mockResolvedValue(checkResult),
      markSignalExpired: jest.fn(),
    };
    const expirationHandlerService = {
      handleSignalExpiration: jest.fn(),
    };
    const job = makeJob(signalExpirationService, expirationHandlerService);

    const result = await job.handleCheckSignalExpiration({
      data: { signalId: 'sig-1' },
    } as any);

    expect(signalExpirationService.markSignalExpired).not.toHaveBeenCalled();
    expect(expirationHandlerService.handleSignalExpiration).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, result: checkResult });
  });

  it('does not mark a signal twice while it is already in its grace period', async () => {
    const signalExpirationService = {
      checkSignalExpiration: jest.fn().mockResolvedValue({
        signalId: 'sig-1',
        isExpired: true,
        isInGracePeriod: true,
        gracePeriodEndsAt: new Date('2026-01-01T00:30:00.000Z'),
        openPositionsCount: 1,
      }),
      markSignalExpired: jest.fn(),
    };
    const expirationHandlerService = {
      handleSignalExpiration: jest.fn(),
    };
    const job = makeJob(signalExpirationService, expirationHandlerService);

    const result = await job.handleCheckSignalExpiration({
      data: { signalId: 'sig-1' },
    } as any);

    expect(signalExpirationService.markSignalExpired).not.toHaveBeenCalled();
    expect(expirationHandlerService.handleSignalExpiration).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  it('reports errors from a failed expiration check without throwing', async () => {
    const signalExpirationService = {
      checkSignalExpiration: jest.fn().mockRejectedValue(new Error('db down')),
      markSignalExpired: jest.fn(),
    };
    const job = makeJob(signalExpirationService, { handleSignalExpiration: jest.fn() });

    const result = await job.handleCheckSignalExpiration({
      data: { signalId: 'sig-1' },
    } as any);

    expect(result).toEqual({ success: false, error: 'db down' });
  });
});
