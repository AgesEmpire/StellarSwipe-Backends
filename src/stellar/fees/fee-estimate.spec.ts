import { BadRequestException } from '@nestjs/common';
import { StellarConfigService } from '../../config/stellar.service';
import { DependencyUnavailableException } from '../rpc-circuit/dependency-unavailable.exception';
import { StellarProviderService } from '../services/stellar-provider.service';
import {
  FeeStatsSnapshot,
  InvalidOperationCountError,
  estimateFee,
  sourceAgeSeconds,
  stroopsToXlm,
} from './fee-estimate';
import { FeeEstimateService } from './fee-estimate.service';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const secondsAgo = (s: number) => new Date(NOW.getTime() - s * 1000).toISOString();

function stats(overrides: Partial<FeeStatsSnapshot> = {}): FeeStatsSnapshot {
  return {
    last_ledger: '51234567',
    last_ledger_base_fee: '100',
    ledger_capacity_usage: '0.42',
    fee_charged: { min: '100', mode: '100', p10: '100', p50: '150', p90: '1200', max: '5000' },
    ...overrides,
  };
}

const baseInput = {
  network: 'testnet',
  operationCount: 1,
  priority: 'medium' as const,
  feeStats: stats(),
  sourceTimestamp: secondsAgo(5),
  maxAgeSeconds: 60,
  now: NOW,
};

describe('estimateFee', () => {
  it('returns fee units, source timestamp, network and a fresh status', () => {
    const result = estimateFee(baseInput);

    expect(result).toMatchObject({
      kind: 'estimate',
      status: 'fresh',
      network: 'testnet',
      feeUnit: 'stroops',
      perOperationFee: '150',
      totalFee: '150',
      totalFeeXlm: '0.0000150',
      baseFee: '100',
      sourceLedger: 51234567,
      sourceTimestamp: secondsAgo(5),
      sourceAgeSeconds: 5,
      ledgerCapacityUsage: 0.42,
      estimatedAt: NOW.toISOString(),
    });
  });

  it('distinguishes the estimate from the final network fee', () => {
    const result = estimateFee(baseInput);

    expect(result.kind).toBe('estimate');
    expect(result.finalNetworkFee).toBeNull();
  });

  it.each([
    [1, '150'],
    [2, '300'],
    [10, '1500'],
    [100, '15000'],
  ])('scales the total fee with %i operation(s)', (operationCount, expectedTotal) => {
    const result = estimateFee({ ...baseInput, operationCount });

    expect(result.operationCount).toBe(operationCount);
    expect(result.perOperationFee).toBe('150');
    expect(result.totalFee).toBe(expectedTotal);
  });

  it.each([0, -1, 1.5, 101, Number.NaN])('rejects operation count %p', (operationCount) => {
    expect(() => estimateFee({ ...baseInput, operationCount })).toThrow(InvalidOperationCountError);
  });

  it('maps priority to fee-charged percentiles', () => {
    expect(estimateFee({ ...baseInput, priority: 'low' }).perOperationFee).toBe('100');
    expect(estimateFee({ ...baseInput, priority: 'medium' }).perOperationFee).toBe('150');
    expect(estimateFee({ ...baseInput, priority: 'high' }).perOperationFee).toBe('1200');
  });

  it('never bids below the ledger base fee or the protocol minimum', () => {
    const surge = stats({
      last_ledger_base_fee: '500',
      fee_charged: { min: '100', mode: '100', p10: '100', p50: '200', p90: '400', max: '400' },
    });
    expect(estimateFee({ ...baseInput, feeStats: surge, operationCount: 3 })).toMatchObject({
      perOperationFee: '500',
      totalFee: '1500',
    });

    const malformed = stats({
      last_ledger_base_fee: 'n/a',
      fee_charged: { min: '', mode: '', p10: '', p50: 'abc', p90: '', max: '' },
    });
    expect(estimateFee({ ...baseInput, feeStats: malformed }).perOperationFee).toBe('100');
  });

  it('marks fee data older than the max age as stale but still returns figures', () => {
    const result = estimateFee({ ...baseInput, sourceTimestamp: secondsAgo(61), operationCount: 4 });

    expect(result.status).toBe('stale');
    expect(result.sourceAgeSeconds).toBe(61);
    expect(result.totalFee).toBe('600');
  });

  it('treats data exactly at the max age as fresh', () => {
    expect(estimateFee({ ...baseInput, sourceTimestamp: secondsAgo(60) }).status).toBe('fresh');
  });

  it('treats a missing or unparseable source timestamp as stale', () => {
    expect(estimateFee({ ...baseInput, sourceTimestamp: null }).status).toBe('stale');
    expect(estimateFee({ ...baseInput, sourceTimestamp: 'not-a-date' }).status).toBe('stale');
  });

  it('is unavailable with no fee figures when fee stats are missing', () => {
    const result = estimateFee({ ...baseInput, feeStats: null, sourceTimestamp: null });

    expect(result).toMatchObject({
      kind: 'estimate',
      status: 'unavailable',
      network: 'testnet',
      perOperationFee: null,
      totalFee: null,
      finalNetworkFee: null,
    });
  });
});

describe('fee helpers', () => {
  it('formats stroops as XLM', () => {
    expect(stroopsToXlm(100n)).toBe('0.0000100');
    expect(stroopsToXlm(12_345_678n)).toBe('1.2345678');
  });

  it('clamps future source timestamps to age 0', () => {
    expect(sourceAgeSeconds(new Date(NOW.getTime() + 10_000).toISOString(), NOW)).toBe(0);
  });
});

describe('FeeEstimateService', () => {
  const config = { network: 'public', feeStatsMaxAgeSeconds: 60 } as unknown as StellarConfigService;

  function serviceWith(fetchFeeStats: jest.Mock) {
    const provider = { fetchFeeStats } as unknown as StellarProviderService;
    return new FeeEstimateService(provider, config);
  }

  it('estimates from live fee stats for the configured network', async () => {
    const fetchFeeStats = jest.fn().mockResolvedValue({ feeStats: stats(), ledgerClosedAt: secondsAgo(3) });

    const result = await serviceWith(fetchFeeStats).estimate({ operationCount: 3 }, NOW);

    expect(result).toMatchObject({
      network: 'public',
      status: 'fresh',
      priority: 'medium',
      totalFee: '450',
      sourceTimestamp: secondsAgo(3),
      retryAfterSeconds: null,
    });
  });

  it('reports stale fee stats as stale', async () => {
    const fetchFeeStats = jest.fn().mockResolvedValue({ feeStats: stats(), ledgerClosedAt: secondsAgo(600) });

    const result = await serviceWith(fetchFeeStats).estimate({ operationCount: 2 }, NOW);

    expect(result.status).toBe('stale');
    expect(result.sourceAgeSeconds).toBe(600);
    expect(result.totalFee).toBe('300');
  });

  it('returns unavailable with retry-after when the Horizon circuit is open', async () => {
    const fetchFeeStats = jest
      .fn()
      .mockRejectedValue(new DependencyUnavailableException('horizon', 'stellar-horizon-read', 12));

    const result = await serviceWith(fetchFeeStats).estimate({ operationCount: 1 }, NOW);

    expect(result).toMatchObject({ status: 'unavailable', totalFee: null, retryAfterSeconds: 12 });
  });

  it('returns unavailable on other upstream errors', async () => {
    const fetchFeeStats = jest.fn().mockRejectedValue(new Error('timeout'));

    const result = await serviceWith(fetchFeeStats).estimate({ operationCount: 1 }, NOW);

    expect(result).toMatchObject({ status: 'unavailable', retryAfterSeconds: null });
  });

  it('rejects an invalid operation count before calling Horizon', async () => {
    const fetchFeeStats = jest.fn();

    await expect(serviceWith(fetchFeeStats).estimate({ operationCount: 0 }, NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fetchFeeStats).not.toHaveBeenCalled();
  });
});
