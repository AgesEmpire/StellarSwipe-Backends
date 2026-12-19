import { TradesService } from './trades.service';
import { SignalExpiredException } from './exceptions/signal-expired.exception';

const dto = {
  userId: '11111111-1111-4111-8111-111111111111',
  signalId: '22222222-2222-4222-8222-222222222222',
  side: 'buy',
  amount: 10,
} as any;

function makeService() {
  const riskManager = {
    checkDuplicateTrade: jest.fn().mockResolvedValue(false),
    validateTrade: jest.fn().mockResolvedValue({
      isValid: true,
      errors: [],
      warnings: [],
    }),
  };
  const tradeLatency = {
    startFlow: jest.fn(),
    measureStage: jest.fn(
      async (_id: string, _stage: any, fn: () => Promise<unknown>) => fn(),
    ),
    endFlow: jest.fn(),
  };
  const complianceRuleEngine = {
    evaluateTrade: jest.fn().mockResolvedValue(undefined),
  };
  const velocityRiskManager = {
    validateTrade: jest.fn(),
  };
  const slippageGuard = {
    verifySlippage: jest.fn(),
  };
  const service = new TradesService(
    {} as any,
    {} as any,
    riskManager as any,
    {} as any,
    velocityRiskManager as any,
    {} as any,
    complianceRuleEngine as any,
    tradeLatency as any,
    slippageGuard as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return {
    service,
    riskManager,
    tradeLatency,
    complianceRuleEngine,
    velocityRiskManager,
    slippageGuard,
  };
}

function signalData(overrides: Record<string, any> = {}) {
  return {
    id: dto.signalId,
    entryPrice: '0.15000000',
    status: 'active',
    expiresAt: new Date(Date.now() + 3_600_000),
    baseAsset: 'XLM',
    counterAsset: 'USDC',
    ...overrides,
  };
}

describe('TradesService expired signal rejection (#1598)', () => {
  it('rejects execution before balance/risk checks when the signal is expired', async () => {
    const {
      service,
      riskManager,
      tradeLatency,
      complianceRuleEngine,
      velocityRiskManager,
      slippageGuard,
    } = makeService();
    (service as any).getSignalData = jest
      .fn()
      .mockResolvedValue(signalData({ expiresAt: new Date(Date.now() - 1000) }));

    const error = await service.executeTrade(dto).catch((err) => err);

    expect(error).toBeInstanceOf(SignalExpiredException);
    expect(error.code).toBe('TRADE_SIGNAL_EXPIRED');
    expect(error.signalId).toBe(dto.signalId);
    expect(riskManager.validateTrade).not.toHaveBeenCalled();
    expect(complianceRuleEngine.evaluateTrade).not.toHaveBeenCalled();
    expect(velocityRiskManager.validateTrade).not.toHaveBeenCalled();
    expect(slippageGuard.verifySlippage).not.toHaveBeenCalled();
    expect(tradeLatency.endFlow).toHaveBeenCalledWith(expect.any(String), 'failure');
  });

  it('maps an expiry validation failure to the typed error instead of generic 400', async () => {
    const { service, riskManager, complianceRuleEngine } = makeService();
    (service as any).getSignalData = jest.fn().mockResolvedValue(signalData());
    riskManager.validateTrade.mockResolvedValue({
      isValid: false,
      errors: ['Signal has expired'],
      warnings: [],
    });

    const error = await service.executeTrade(dto).catch((err) => err);

    expect(error).toBeInstanceOf(SignalExpiredException);
    expect(error.code).toBe('TRADE_SIGNAL_EXPIRED');
    expect(complianceRuleEngine.evaluateTrade).toHaveBeenCalled();
  });

  it('still returns the generic validation error when expiry is not the cause', async () => {
    const { service, riskManager } = makeService();
    (service as any).getSignalData = jest.fn().mockResolvedValue(signalData());
    riskManager.validateTrade.mockResolvedValue({
      isValid: false,
      errors: ['Amount is below minimum position size of 1'],
      warnings: [],
    });

    const error = await service.executeTrade(dto).catch((err) => err);

    expect(error).not.toBeInstanceOf(SignalExpiredException);
    expect(error.getResponse()).toMatchObject({
      code: 'TRADE_VALIDATION_FAILED',
      errors: ['Amount is below minimum position size of 1'],
    });
  });
});
