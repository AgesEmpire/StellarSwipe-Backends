import { BadRequestException } from '@nestjs/common';
import { DependencyUnavailableException } from '../../rpc-circuit/dependency-unavailable.exception';
import { StellarProviderService } from '../../services/stellar-provider.service';
import {
  HorizonBalanceLine,
  TrustlineEligibilityReason as R,
  evaluateTrustlineEligibility,
  fromStroops,
  toStroops,
} from './trustline-eligibility';
import { TrustlineEligibilityService } from './trustline-eligibility.service';

const ACCOUNT = 'GCLWGQPMKXQSPF776IU33AH4PZNOOWNAWGGKVTBQMIC5IMKUNP3E6NVU';
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const USDC = { code: 'USDC', issuer: ISSUER };

function usdcLine(overrides: Partial<HorizonBalanceLine> = {}): HorizonBalanceLine {
  return {
    asset_type: 'credit_alphanum4',
    asset_code: 'USDC',
    asset_issuer: ISSUER,
    balance: '100.0000000',
    limit: '1000.0000000',
    buying_liabilities: '0.0000000',
    selling_liabilities: '0.0000000',
    is_authorized: true,
    is_authorized_to_maintain_liabilities: true,
    is_clawback_enabled: false,
    ...overrides,
  };
}

const xlmLine: HorizonBalanceLine = { asset_type: 'native', balance: '50.0000000' };
const codes = (r: { reasons: { code: R }[] }) => r.reasons.map((x) => x.code);

describe('stroop amount helpers', () => {
  it('parses and formats 7-decimal amounts exactly', () => {
    expect(toStroops('0.1')).toBe(1_000_000n);
    expect(toStroops('922337203685.4775807')).toBe(9_223_372_036_854_775_807n);
    expect(fromStroops(toStroops('0.1')! + toStroops('0.2')!)).toBe('0.3000000');
  });

  it('rejects malformed amounts', () => {
    expect(toStroops('1.12345678')).toBeUndefined();
    expect(toStroops('-1')).toBeUndefined();
    expect(toStroops('1e3')).toBeUndefined();
  });
});

describe('evaluateTrustlineEligibility', () => {
  it('is ineligible with TRUSTLINE_MISSING when the account has no trustline', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy', amount: '10' },
      { balances: [xlmLine, usdcLine({ asset_issuer: 'GOTHERISSUER' })] },
    );

    expect(result.status).toBe('ineligible');
    expect(codes(result)).toEqual([R.TRUSTLINE_MISSING]);
    expect(result.context).toMatchObject({ trustlinePresent: false, authorized: null, limit: null });
  });

  it('is eligible for an authorized trustline and includes authorization and limit context', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy', amount: '250' },
      { balances: [xlmLine, usdcLine({ buying_liabilities: '50' })] },
    );

    expect(result.status).toBe('eligible');
    expect(codes(result)).toEqual([R.TRUSTLINE_AUTHORIZED]);
    expect(result.context).toEqual({
      trustlinePresent: true,
      authorized: true,
      authorizedToMaintainLiabilities: true,
      clawbackEnabled: false,
      balance: '100.0000000',
      limit: '1000.0000000',
      buyingLiabilities: '50.0000000',
      sellingLiabilities: '0.0000000',
      availableToReceive: '850.0000000',
      availableToSend: '100.0000000',
    });
  });

  it('is ineligible when the issuer has not authorized the trustline', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC },
      { balances: [usdcLine({ is_authorized: false, is_authorized_to_maintain_liabilities: false })] },
    );
    expect(result.status).toBe('ineligible');
    expect(codes(result)).toEqual([R.TRUSTLINE_NOT_AUTHORIZED]);
  });

  it('distinguishes maintain-liabilities-only authorization', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'sell', amount: '1' },
      { balances: [usdcLine({ is_authorized: false, is_authorized_to_maintain_liabilities: true })] },
    );
    expect(result.status).toBe('ineligible');
    expect(codes(result)).toEqual([R.TRUSTLINE_MAINTAIN_LIABILITIES_ONLY]);
    expect(result.context?.authorizedToMaintainLiabilities).toBe(true);
  });

  it('is ineligible when receiving the amount would exceed the limit', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy', amount: '900.0000001' },
      { balances: [usdcLine()] },
    );
    expect(result.status).toBe('ineligible');
    expect(codes(result)).toEqual([R.TRUSTLINE_LIMIT_EXCEEDED]);
    expect(result.context?.availableToReceive).toBe('900.0000000');
  });

  it('accepts a buy that fills the limit exactly', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy', amount: '900' },
      { balances: [usdcLine()] },
    );
    expect(result.status).toBe('eligible');
  });

  it('is ineligible for a buy with no amount when the trustline is full', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy' },
      { balances: [usdcLine({ balance: '1000' })] },
    );
    expect(codes(result)).toEqual([R.TRUSTLINE_LIMIT_EXCEEDED]);
  });

  it('is ineligible to sell more than the balance net of selling liabilities', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'sell', amount: '80' },
      { balances: [usdcLine({ selling_liabilities: '30' })] },
    );
    expect(result.status).toBe('ineligible');
    expect(codes(result)).toEqual([R.INSUFFICIENT_ASSET_BALANCE]);
    expect(result.context?.availableToSend).toBe('70.0000000');
  });

  it('reports every applicable ineligible reason', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'sell', amount: '500' },
      { balances: [usdcLine({ is_authorized: false, is_authorized_to_maintain_liabilities: false })] },
    );
    expect(codes(result)).toEqual([R.TRUSTLINE_NOT_AUTHORIZED, R.INSUFFICIENT_ASSET_BALANCE]);
  });

  it('is unknown when the authorization flag is not reported', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC },
      { balances: [usdcLine({ is_authorized: undefined })] },
    );
    expect(result.status).toBe('unknown');
    expect(codes(result)).toEqual([R.AUTHORIZATION_STATE_UNKNOWN]);
  });

  it('is unknown when the limit cannot be read for a buy', () => {
    const result = evaluateTrustlineEligibility(
      { accountId: ACCOUNT, asset: USDC, side: 'buy', amount: '1' },
      { balances: [usdcLine({ limit: undefined })] },
    );
    expect(result.status).toBe('unknown');
    expect(codes(result)).toEqual([R.BALANCE_STATE_UNKNOWN]);
  });

  it('treats the issuer and the native asset as eligible without a trustline', () => {
    expect(
      codes(evaluateTrustlineEligibility({ accountId: ISSUER, asset: USDC, side: 'sell' }, { balances: [] })),
    ).toEqual([R.ISSUER_ACCOUNT]);
    expect(
      codes(evaluateTrustlineEligibility({ accountId: ACCOUNT, asset: { code: 'XLM' } }, { balances: [] })),
    ).toEqual([R.NATIVE_ASSET]);
  });
});

describe('TrustlineEligibilityService', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  let loadAccount: jest.Mock;
  let service: TrustlineEligibilityService;

  beforeEach(() => {
    loadAccount = jest.fn();
    service = new TrustlineEligibilityService({ loadAccount } as unknown as StellarProviderService);
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
  });

  const request = { accountId: ACCOUNT, assetCode: 'USDC', assetIssuer: ISSUER, side: 'buy' as const, amount: '5' };

  it('returns eligible with context from the loaded account', async () => {
    loadAccount.mockResolvedValue({ balances: [xlmLine, usdcLine()] });

    const result = await service.check(request, now);

    expect(loadAccount).toHaveBeenCalledWith(ACCOUNT);
    expect(result).toMatchObject({
      status: 'eligible',
      accountId: ACCOUNT,
      asset: { code: 'USDC', issuer: ISSUER, native: false },
      side: 'buy',
      amount: '5',
      retryAfterSeconds: null,
      checkedAt: now.toISOString(),
    });
    expect(result.context?.authorized).toBe(true);
  });

  it('returns ineligible TRUSTLINE_MISSING for an account without the trustline', async () => {
    loadAccount.mockResolvedValue({ balances: [xlmLine] });

    const result = await service.check(request, now);

    expect(result.status).toBe('ineligible');
    expect(result.reasons).toEqual([
      { code: R.TRUSTLINE_MISSING, message: expect.any(String) },
    ]);
  });

  it('returns ineligible ACCOUNT_NOT_FOUND when Horizon answers 404', async () => {
    loadAccount.mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }));

    const result = await service.check(request, now);

    expect(result.status).toBe('ineligible');
    expect(result.reasons.map((r) => r.code)).toEqual([R.ACCOUNT_NOT_FOUND]);
    expect(result.context).toBeNull();
  });

  it('returns unknown UPSTREAM_UNAVAILABLE with retry-after when the Horizon circuit is open', async () => {
    loadAccount.mockRejectedValue(new DependencyUnavailableException('horizon', 'stellar-horizon-read', 12));

    const result = await service.check(request, now);

    expect(result.status).toBe('unknown');
    expect(result.reasons.map((r) => r.code)).toEqual([R.UPSTREAM_UNAVAILABLE]);
    expect(result.retryAfterSeconds).toBe(12);
    expect(result.context).toBeNull();
  });

  it.each([
    ['a 503 from Horizon', Object.assign(new Error('Service Unavailable'), { response: { status: 503 } })],
    ['a network timeout', new Error('ETIMEDOUT https://horizon.internal/accounts')],
  ])('returns unknown UPSTREAM_ERROR (never ineligible) on %s', async (_label, error) => {
    loadAccount.mockRejectedValue(error);

    const result = await service.check(request, now);

    expect(result.status).toBe('unknown');
    expect(result.reasons.map((r) => r.code)).toEqual([R.UPSTREAM_ERROR]);
    expect(JSON.stringify(result)).not.toContain('horizon.internal');
  });

  it('does not call Horizon for the native asset', async () => {
    const result = await service.check({ accountId: ACCOUNT, assetCode: 'XLM' }, now);

    expect(loadAccount).not.toHaveBeenCalled();
    expect(result.status).toBe('eligible');
    expect(result.asset.native).toBe(true);
  });

  it('rejects an issued asset without an issuer and malformed amounts', async () => {
    await expect(service.check({ accountId: ACCOUNT, assetCode: 'USDC' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.check({ ...request, amount: '1.123456789' })).rejects.toBeInstanceOf(BadRequestException);
    expect(loadAccount).not.toHaveBeenCalled();
  });
});
