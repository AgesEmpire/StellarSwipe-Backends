import { StellarBackfillFetcher } from './stellar-backfill.fetcher';
import { NormalizedBackfillRange } from './backfill.types';

function range(overrides: Partial<NormalizedBackfillRange> = {}): NormalizedBackfillRange {
  return {
    id: 'r1',
    source: 'account_transactions',
    target: 'GACCOUNT',
    resume: true,
    checkpointKey: 'backfill:job-1:r1',
    ...overrides,
  };
}

function makeHorizonBuilder(response: any) {
  const builder: any = {
    cursor: jest.fn(() => builder),
    order: jest.fn(() => builder),
    limit: jest.fn(() => builder),
    call: jest.fn(async () => response),
  };
  return builder;
}

describe('StellarBackfillFetcher', () => {
  let fetcher: StellarBackfillFetcher;
  let transactions: jest.Mock;
  let effects: jest.Mock;
  let transactionForAccount: jest.Mock;
  let effectForAccount: jest.Mock;
  let getEvents: jest.Mock;

  beforeEach(() => {
    fetcher = new StellarBackfillFetcher({
      horizonUrl: 'https://horizon-testnet.stellar.org',
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    } as any);
    transactionForAccount = jest.fn();
    effectForAccount = jest.fn();
    transactions = jest.fn(() => ({ forAccount: transactionForAccount }));
    effects = jest.fn(() => ({ forAccount: effectForAccount }));
    (fetcher as any).horizon = { transactions, effects };
    getEvents = jest.fn();
    (fetcher as any).soroban = { getEvents };
  });

  it('fetches account transactions in ascending order from the given cursor', async () => {
    const builder = makeHorizonBuilder({
      records: [{ id: 'tx-1', paging_token: '101', successful: true }],
    });
    transactionForAccount.mockReturnValue(builder);

    const page = await fetcher.fetchPage({
      range: range(),
      cursor: '100',
      pageSize: 25,
    });

    expect(transactions).toHaveBeenCalledTimes(1);
    expect(transactionForAccount).toHaveBeenCalledWith('GACCOUNT');
    expect(builder.cursor).toHaveBeenCalledWith('100');
    expect(builder.order).toHaveBeenCalledWith('asc');
    expect(builder.limit).toHaveBeenCalledWith(25);
    expect(builder.call).toHaveBeenCalledTimes(1);
    expect(page.records).toEqual([
      {
        pagingToken: '101',
        payload: { id: 'tx-1', paging_token: '101', successful: true },
      },
    ]);
  });

  it('fetches account effects without setting a cursor when none is supplied', async () => {
    const builder = makeHorizonBuilder({
      records: [{ id: 'fx-1', paging_token: '201', account: 'GACCOUNT' }],
    });
    effectForAccount.mockReturnValue(builder);

    const page = await fetcher.fetchPage({
      range: range({ source: 'account_effects' }),
      cursor: undefined,
      pageSize: 10,
    });

    expect(effects).toHaveBeenCalledTimes(1);
    expect(effectForAccount).toHaveBeenCalledWith('GACCOUNT');
    expect(builder.cursor).not.toHaveBeenCalled();
    expect(builder.order).toHaveBeenCalledWith('asc');
    expect(builder.limit).toHaveBeenCalledWith(10);
    expect(page.records[0].pagingToken).toBe('201');
  });

  it('fetches contract events in cursor mode without mixing pagination modes', async () => {
    getEvents.mockResolvedValue({
      events: [{ pagingToken: '55', contractId: 'CCONTRACT', topic: [], value: 'v' }],
    });

    const page = await fetcher.fetchPage({
      range: range({ source: 'contract_events', target: 'CCONTRACT', fromLedger: 100 }),
      cursor: '54',
      pageSize: 20,
    });

    expect(getEvents).toHaveBeenCalledWith({
      filters: [{ type: 'contract', contractIds: ['CCONTRACT'] }],
      limit: 20,
      cursor: '54',
    });
    expect(page.records).toEqual([
      {
        pagingToken: '55',
        payload: { pagingToken: '55', contractId: 'CCONTRACT', topic: [], value: 'v' },
      },
    ]);
  });

  it('fetches contract events in ledger mode when no cursor exists', async () => {
    getEvents.mockResolvedValue({
      events: [{ pagingToken: '56', contractId: 'CCONTRACT' }],
    });

    await fetcher.fetchPage({
      range: range({ source: 'contract_events', target: 'CCONTRACT', fromLedger: 100 }),
      cursor: undefined,
      pageSize: 20,
    });

    expect(getEvents).toHaveBeenCalledWith({
      filters: [{ type: 'contract', contractIds: ['CCONTRACT'] }],
      limit: 20,
      startLedger: 100,
    });
  });

  it('rejects a contract range with neither cursor nor start ledger', async () => {
    await expect(
      fetcher.fetchPage({
        range: range({ source: 'contract_events', target: 'CCONTRACT', fromLedger: undefined }),
        cursor: undefined,
        pageSize: 20,
      }),
    ).rejects.toThrow('requires fromCursor, a stored checkpoint, or fromLedger');
    expect(getEvents).not.toHaveBeenCalled();
  });

  it('rejects upstream records that do not expose a paging token', async () => {
    const builder = makeHorizonBuilder({
      records: [{ id: 'tx-without-token', successful: true }],
    });
    transactionForAccount.mockReturnValue(builder);

    await expect(
      fetcher.fetchPage({ range: range(), cursor: '100', pageSize: 10 }),
    ).rejects.toThrow('missing a paging token');
  });
});
