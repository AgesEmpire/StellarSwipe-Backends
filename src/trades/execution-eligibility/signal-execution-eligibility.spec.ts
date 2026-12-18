import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  EligibilityEvidenceBuilder,
  EligibilityReasonCode,
  SIGNAL_EXECUTION_ELIGIBILITY_RULE_VERSION,
  reasonCodesForValidationErrors,
  sanitizeEligibilityInputs,
} from './signal-execution-eligibility';
import { SignalExecutionEligibilityRecorder } from './signal-execution-eligibility.recorder';
import { TradeExecutionOrchestratorService } from '../services/trade-execution-orchestrator.service';
import { TradeSide } from '../entities/trade.entity';

const USER = '11111111-1111-1111-1111-111111111111';
const SIGNAL = '22222222-2222-2222-2222-222222222222';

describe('signal execution eligibility evidence (#1621)', () => {
  const fixedNow = new Date('2026-12-18T10:00:00Z');

  it('records timestamp, rule version, result and reason code', () => {
    const decision = new EligibilityEvidenceBuilder(USER, SIGNAL, 'trace-1', () => fixedNow)
      .setRequest({ side: 'buy', amount: 10 })
      .eligible();
    expect(decision).toMatchObject({
      userId: USER,
      signalId: SIGNAL,
      traceId: 'trace-1',
      ruleVersion: SIGNAL_EXECUTION_ELIGIBILITY_RULE_VERSION,
      decidedAt: fixedNow,
      eligible: true,
      reasonCodes: [EligibilityReasonCode.ELIGIBLE],
      failedCheck: null,
    });
    expect(decision.inputs).toMatchObject({ request: { side: 'buy', amount: 10 } });
  });

  it('attributes an ineligible decision to the failed check', () => {
    const decision = new EligibilityEvidenceBuilder(USER, SIGNAL, 't')
      .fail('duplicate_check', [EligibilityReasonCode.DUPLICATE_PENDING_TRADE])
      .ineligible('account_validation');
    expect(decision.eligible).toBe(false);
    expect(decision.failedCheck).toBe('duplicate_check');
    expect(decision.reasonCodes).toEqual([EligibilityReasonCode.DUPLICATE_PENDING_TRADE]);
  });

  it('falls back to EVALUATION_ERROR for unexpected failures', () => {
    const decision = new EligibilityEvidenceBuilder(USER, SIGNAL, 't').ineligible('account_validation');
    expect(decision.reasonCodes).toEqual([EligibilityReasonCode.EVALUATION_ERROR]);
    expect(decision.failedCheck).toBe('account_validation');
  });

  it('freezes the first decision so it cannot be rewritten', () => {
    const builder = new EligibilityEvidenceBuilder(USER, SIGNAL, 't');
    const first = builder.eligible();
    expect(builder.ineligible('later')).toBe(first);
  });

  it('maps validation messages to stable reason codes', () => {
    expect(
      reasonCodesForValidationErrors([
        'Signal has expired',
        'Insufficient balance. Required: 10, Available: 1',
        'Something new',
      ]),
    ).toEqual([
      EligibilityReasonCode.SIGNAL_EXPIRED,
      EligibilityReasonCode.INSUFFICIENT_BALANCE,
      EligibilityReasonCode.RISK_VALIDATION_FAILED,
    ]);
    expect(reasonCodesForValidationErrors([])).toEqual([EligibilityReasonCode.RISK_VALIDATION_FAILED]);
  });

  it('drops secret-looking fields from inputs', () => {
    expect(
      sanitizeEligibilityInputs({
        amount: 1,
        walletAddress: 'GABC',
        apiKey: 'k',
        nested: { accessToken: 't', privateKey: 'p', ok: true },
        when: fixedNow,
        fn: () => 1,
      }),
    ).toEqual({ amount: 1, nested: { ok: true }, when: fixedNow.toISOString() });
  });
});

describe('SignalExecutionEligibilityRecorder (#1621)', () => {
  let rows: any[];
  let repo: any;
  let recorder: SignalExecutionEligibilityRecorder;

  beforeEach(() => {
    rows = [];
    repo = {
      findOne: jest.fn(async ({ where }) =>
        rows
          .filter((r) => r.userId === where.userId && r.signalId === where.signalId)
          .sort((a, b) => b.attempt - a.attempt)[0] ?? null,
      ),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => {
        if (rows.some((r) => r.userId === v.userId && r.signalId === v.signalId && r.attempt === v.attempt)) {
          throw { code: '23505' };
        }
        const row = { id: `rec-${rows.length + 1}`, ...v };
        rows.push(row);
        return { ...row };
      }),
      find: jest.fn(async () => [...rows].sort((a, b) => a.attempt - b.attempt)),
    };
    recorder = new SignalExecutionEligibilityRecorder(repo);
  });

  const decision = (eligible: boolean, traceId: string) =>
    (eligible
      ? new EligibilityEvidenceBuilder(USER, SIGNAL, traceId).eligible()
      : new EligibilityEvidenceBuilder(USER, SIGNAL, traceId)
          .fail('risk_validation', [EligibilityReasonCode.INSUFFICIENT_BALANCE])
          .ineligible('account_validation'));

  it('appends retries without overwriting the original evidence', async () => {
    const original = await recorder.record(decision(false, 'trace-1'));
    const snapshot = JSON.parse(JSON.stringify(rows[0]));
    const retry = await recorder.record(decision(true, 'trace-2'));

    expect(original.attempt).toBe(1);
    expect(retry.attempt).toBe(2);
    expect(JSON.parse(JSON.stringify(rows[0]))).toEqual(snapshot);
    expect(rows[0]).toMatchObject({ eligible: false, traceId: 'trace-1', reasonCodes: ['INSUFFICIENT_BALANCE'] });
    expect(repo.save).toHaveBeenCalledTimes(2);
  });

  it('retries with the next attempt number when a concurrent insert wins', async () => {
    repo.findOne.mockResolvedValueOnce(null); // stale read: both writers see no rows
    rows.push({ id: 'rec-x', userId: USER, signalId: SIGNAL, attempt: 1, traceId: 'other' });
    const saved = await recorder.record(decision(true, 'trace-2'));
    expect(saved.attempt).toBe(2);
    expect(rows.find((r) => r.attempt === 1).traceId).toBe('other');
  });

  it('never throws from recordSafely', async () => {
    repo.save.mockRejectedValue(new Error('db down'));
    await expect(recorder.recordSafely(decision(true, 't'))).resolves.toBeUndefined();
  });
});

describe('TradeExecutionOrchestratorService eligibility recording (#1621)', () => {
  const intent = {
    userId: USER,
    signalId: SIGNAL,
    side: TradeSide.BUY,
    amount: 100,
    walletAddress: 'GSECRETISH',
    source: 'gesture' as const,
  };

  const build = (overrides: Record<string, any> = {}) => {
    const recorded: any[] = [];
    const recorder = { recordSafely: jest.fn(async (d) => void recorded.push(d)) };
    const riskManager = {
      checkDuplicateTrade: jest.fn().mockResolvedValue(false),
      validateTrade: jest.fn().mockResolvedValue({ isValid: true, errors: [], warnings: [] }),
      ...overrides.riskManager,
    };
    const compliance = {
      evaluateTrade: jest.fn().mockResolvedValue({ outcome: 'approved', decisionId: 'dec-1' }),
      ...overrides.compliance,
    };
    const velocity = { validateTrade: jest.fn().mockResolvedValue(undefined), ...overrides.velocity };
    const saga = {
      executeTradeSaga: jest.fn().mockResolvedValue({ success: false, error: 'saga failed' }),
    };
    const txBuilder = { buildMarketOrder: jest.fn().mockReturnValue({}), buildLimitOrder: jest.fn() };
    const service = new TradeExecutionOrchestratorService(
      { findOneOrFail: jest.fn() } as any,
      riskManager as any,
      {} as any,
      velocity as any,
      compliance as any,
      txBuilder as any,
      saga as any,
      recorder as any,
    );
    return { service, recorded };
  };

  it('records an eligible decision once, even when execution later fails', async () => {
    const { service, recorded } = build();
    const result = await service.orchestrate(intent);

    expect(result.success).toBe(false); // saga failure is not an eligibility failure
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      eligible: true,
      reasonCodes: ['ELIGIBLE'],
      ruleVersion: SIGNAL_EXECUTION_ELIGIBILITY_RULE_VERSION,
      inputs: {
        account: { duplicatePendingTrade: false, availableBalance: expect.any(String) },
        compliance: { outcome: 'approved', decisionId: 'dec-1' },
        signal: { id: SIGNAL, status: 'active' },
        validation: { isValid: true },
        velocityRisk: { passed: true },
      },
    });
    expect(JSON.stringify(recorded[0].inputs)).not.toContain('GSECRETISH');
  });

  it('records DUPLICATE_PENDING_TRADE', async () => {
    const { service, recorded } = build({
      riskManager: { checkDuplicateTrade: jest.fn().mockResolvedValue(true) },
    });
    await service.orchestrate(intent);
    expect(recorded[0]).toMatchObject({
      eligible: false,
      failedCheck: 'duplicate_check',
      reasonCodes: ['DUPLICATE_PENDING_TRADE'],
    });
  });

  it('records validation reason codes', async () => {
    const { service, recorded } = build({
      riskManager: {
        validateTrade: jest.fn().mockResolvedValue({
          isValid: false,
          errors: ['Signal is not active. Current status: closed', 'Signal has expired'],
          warnings: [],
        }),
      },
    });
    await service.orchestrate(intent);
    expect(recorded[0]).toMatchObject({
      eligible: false,
      failedCheck: 'risk_validation',
      reasonCodes: ['SIGNAL_NOT_ACTIVE', 'SIGNAL_EXPIRED'],
    });
  });

  it('records compliance rejections with the compliance decision ID', async () => {
    const { service, recorded } = build({
      compliance: {
        evaluateTrade: jest
          .fn()
          .mockRejectedValue(new ForbiddenException({ message: 'no', decisionId: 'dec-9' })),
      },
    });
    await service.orchestrate(intent);
    expect(recorded[0]).toMatchObject({
      eligible: false,
      reasonCodes: ['COMPLIANCE_REJECTED'],
      inputs: { compliance: { outcome: 'rejected', decisionId: 'dec-9' } },
    });
  });

  it('records velocity risk blocks', async () => {
    const { service, recorded } = build({
      velocity: { validateTrade: jest.fn().mockRejectedValue(new BadRequestException('too fast')) },
    });
    await service.orchestrate(intent);
    expect(recorded[0]).toMatchObject({
      eligible: false,
      failedCheck: 'velocity_risk',
      reasonCodes: ['VELOCITY_RISK_BLOCKED'],
    });
  });
});
