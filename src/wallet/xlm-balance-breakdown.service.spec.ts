import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { NotFoundError } from '@stellar/stellar-sdk';
import {
  fromStroops,
  HorizonBalanceSource,
  toStroops,
  XlmBalanceBreakdownService,
} from './xlm-balance-breakdown.service';

const ACCOUNT = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const BASE_RESERVE_STROOPS = 5_000_000; // 0.5 XLM

interface AccountFixture {
  balance?: string;
  sellingLiabilities?: string;
  subentryCount?: number;
  numSponsoring?: number;
  numSponsored?: number;
  includeNative?: boolean;
}

function makeAccount(f: AccountFixture = {}) {
  const balances: any[] = [
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: 'GISSUER',
      balance: '500.0000000',
      selling_liabilities: '0.0000000',
    },
  ];
  if (f.includeNative !== false) {
    balances.push({
      asset_type: 'native',
      balance: f.balance ?? '100.0000000',
      selling_liabilities: f.sellingLiabilities ?? '0.0000000',
      buying_liabilities: '0.0000000',
    });
  }
  return {
    id: ACCOUNT,
    subentry_count: f.subentryCount ?? 0,
    num_sponsoring: f.numSponsoring ?? 0,
    num_sponsored: f.numSponsored ?? 0,
    balances,
  };
}

function makeHorizon(options: {
  account?: any;
  accountError?: unknown;
  ledgerError?: unknown;
  ledgerRecords?: any[];
}) {
  const call = jest.fn(async () => {
    if (options.ledgerError) throw options.ledgerError;
    return {
      records: options.ledgerRecords ?? [
        {
          sequence: 51234567,
          closed_at: '2026-12-18T10:00:00Z',
          base_reserve_in_stroops: BASE_RESERVE_STROOPS,
        },
      ],
    };
  });
  const builder = { order: jest.fn(), limit: jest.fn(), call };
  builder.order.mockReturnValue(builder);
  builder.limit.mockReturnValue(builder);

  const horizon = {
    loadAccount: jest.fn(async () => {
      if (options.accountError) throw options.accountError;
      return options.account ?? makeAccount();
    }),
    ledgers: jest.fn(() => builder),
  };
  return { horizon: horizon as unknown as HorizonBalanceSource, builder, raw: horizon };
}

describe('XlmBalanceBreakdownService (#1601)', () => {
  describe('reserve calculation across subentry counts', () => {
    it.each([
      // subentries, sponsoring, sponsored, expected entries, expected minimum
      [0, 0, 0, 2, '1.0000000'],
      [1, 0, 0, 3, '1.5000000'],
      [5, 0, 0, 7, '3.5000000'],
      [3, 2, 0, 7, '3.5000000'],
      [3, 0, 2, 3, '1.5000000'],
      [999, 0, 0, 1001, '500.5000000'],
    ])(
      'subentries=%i sponsoring=%i sponsored=%i -> %i entries, %s XLM minimum',
      async (subentryCount, numSponsoring, numSponsored, entries, minimum) => {
        const { horizon } = makeHorizon({
          account: makeAccount({ balance: '1000.0000000', subentryCount, numSponsoring, numSponsored }),
        });
        const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);

        expect(result.reserve.reserveEntries).toBe(entries);
        expect(result.reserve.minimumBalance).toBe(minimum);
        expect(result.reservedBalance).toBe(minimum);
        expect(toStroops(result.spendableBalance) + toStroops(result.reservedBalance)).toBe(
          toStroops(result.currentBalance),
        );
      },
    );

    it('uses the base reserve reported by the latest ledger, not a constant', async () => {
      const { horizon, builder } = makeHorizon({
        account: makeAccount({ balance: '10.0000000', subentryCount: 2 }),
        ledgerRecords: [
          { sequence: 7, closed_at: '2026-12-18T10:00:00Z', base_reserve_in_stroops: 10_000_000 },
        ],
      });
      const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);

      expect(builder.order).toHaveBeenCalledWith('desc');
      expect(builder.limit).toHaveBeenCalledWith(1);
      expect(result.reserve.baseReserve).toBe('1.0000000');
      expect(result.reserve.minimumBalance).toBe('4.0000000');
      expect(result.spendableBalance).toBe('6.0000000');
      expect(result.ledgerSequence).toBe(7);
    });
  });

  it('returns every component with exact 7-decimal precision', async () => {
    const { horizon } = makeHorizon({
      account: makeAccount({
        balance: '12.3456789',
        sellingLiabilities: '2.0000001',
        subentryCount: 3,
      }),
    });
    const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);

    expect(result).toMatchObject({
      accountId: ACCOUNT,
      asset: 'XLM',
      currentBalance: '12.3456789',
      reservedBalance: '4.5000001', // 2.5 minimum + 2.0000001 liabilities
      spendableBalance: '7.8456788',
      reserveShortfall: '0.0000000',
      reserve: {
        baseReserve: '0.5000000',
        subentryCount: 3,
        numSponsoring: 0,
        numSponsored: 0,
        reserveEntries: 5,
        minimumBalance: '2.5000000',
        sellingLiabilities: '2.0000001',
      },
      ledgerSequence: 51234567,
      ledgerClosedAt: '2026-12-18T10:00:00Z',
    });
  });

  it('stamps the calculation time', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-18T12:34:56.789Z'));
    try {
      const { horizon } = makeHorizon({});
      const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);
      expect(result.calculatedAt).toBe('2026-12-18T12:34:56.789Z');
    } finally {
      jest.useRealTimers();
    }
  });

  it('never reports negative spendable XLM and exposes the shortfall', async () => {
    const { horizon } = makeHorizon({
      account: makeAccount({ balance: '1.2000000', subentryCount: 2 }), // needs 2.0
    });
    const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);

    expect(result.spendableBalance).toBe('0.0000000');
    expect(result.reservedBalance).toBe('1.2000000');
    expect(result.reserveShortfall).toBe('0.8000000');
  });

  it('treats a missing native balance line as zero', async () => {
    const { horizon } = makeHorizon({ account: makeAccount({ includeNative: false }) });
    const result = await new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT);

    expect(result.currentBalance).toBe('0.0000000');
    expect(result.spendableBalance).toBe('0.0000000');
    expect(result.reserveShortfall).toBe('1.0000000');
  });

  describe('Horizon failures', () => {
    it('maps an unfunded account (404) to NotFoundException', async () => {
      const { horizon } = makeHorizon({
        accountError: new NotFoundError('Not Found', { status: 404 }),
      });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('maps an axios-style 404 response to NotFoundException', async () => {
      const { horizon } = makeHorizon({ accountError: { response: { status: 404 } } });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns 503 instead of partial figures when the account lookup fails', async () => {
      const { horizon } = makeHorizon({ accountError: new Error('socket hang up') });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('returns 503 when the base reserve cannot be read', async () => {
      const { horizon } = makeHorizon({ ledgerError: new Error('503 Service Unavailable') });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('returns 503 when Horizon returns no ledger', async () => {
      const { horizon } = makeHorizon({ ledgerRecords: [] });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('returns 503 when Horizon returns a malformed amount', async () => {
      const { horizon } = makeHorizon({ account: makeAccount({ balance: 'abc' }) });
      await expect(new XlmBalanceBreakdownService(horizon).getBreakdown(ACCOUNT)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('stroop conversion', () => {
    it.each([
      ['0', 0n],
      ['1', 10_000_000n],
      ['0.0000001', 1n],
      ['12.3456789', 123_456_789n],
      ['5.5', 55_000_000n],
      ['922337203685.4775807', 9_223_372_036_854_775_807n],
    ])('%s XLM <-> %s stroops', (xlm, stroops) => {
      expect(toStroops(xlm)).toBe(stroops);
      expect(toStroops(fromStroops(stroops))).toBe(stroops);
    });

    it('rejects amounts with more than 7 decimals', () => {
      expect(() => toStroops('1.00000001')).toThrow(ServiceUnavailableException);
    });
  });
});
