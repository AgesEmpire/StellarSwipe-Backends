import { NotFoundException } from '@nestjs/common';
import {
  SettlementCheckOutcome,
  SettlementSnapshot,
  SettlementState,
  applyObservation,
  ledgerConfirmations,
  resolveFinalityPolicy,
} from './settlement-finality';
import { classifyLookupError } from './settlement-ledger.reader';
import { TransactionSettlementService } from './transaction-settlement.service';

const policy = { requiredLedgerConfirmations: 2 };
const now = new Date('2026-12-18T10:00:00Z');
const submitted: SettlementSnapshot = { state: SettlementState.SUBMITTED };

describe('settlement finality policy (#1612)', () => {
  it('moves submitted → included → final as ledgers close', () => {
    const included = applyObservation(
      submitted,
      { kind: 'found', successful: true, ledger: 100, latestLedger: 100 },
      policy,
      now,
    );
    expect(included.state).toBe(SettlementState.INCLUDED);
    expect(included.ledger).toBe(100);
    expect(included.lastCheckedAt).toBe(now);

    const final = applyObservation(
      included,
      { kind: 'found', successful: true, ledger: 100, latestLedger: 101 },
      policy,
      now,
    );
    expect(final.state).toBe(SettlementState.FINAL);
    expect(final.finalizedAt).toBe(now);
  });

  it('does not downgrade an included or final status after a lookup failure', () => {
    for (const state of [SettlementState.INCLUDED, SettlementState.FINAL]) {
      const next = applyObservation(
        { state, ledger: 100, latestLedgerSeen: 101 },
        { kind: 'lookup_failed', errorCode: 'UPSTREAM_UNAVAILABLE' },
        policy,
        now,
      );
      expect(next.state).toBe(state);
      expect(next.ledger).toBe(100);
      expect(next.lastCheckOutcome).toBe(SettlementCheckOutcome.LOOKUP_FAILED);
      expect(next.lastCheckErrorCode).toBe('UPSTREAM_UNAVAILABLE');
      expect(next.lastCheckedAt).toBe(now);
    }
  });

  it('does not downgrade after a not-found from a lagging node', () => {
    const next = applyObservation(
      { state: SettlementState.INCLUDED, ledger: 100 },
      { kind: 'not_found' },
      policy,
      now,
    );
    expect(next.state).toBe(SettlementState.INCLUDED);
    expect(next.lastCheckOutcome).toBe(SettlementCheckOutcome.NOT_FOUND);
  });

  it('marks failed only from submitted', () => {
    const failed = applyObservation(
      submitted,
      { kind: 'found', successful: false, ledger: 90, latestLedger: 95 },
      policy,
      now,
    );
    expect(failed.state).toBe(SettlementState.FAILED);

    const stillIncluded = applyObservation(
      { state: SettlementState.INCLUDED, ledger: 100 },
      { kind: 'found', successful: false, ledger: 100, latestLedger: 101 },
      policy,
      now,
    );
    expect(stillIncluded.state).toBe(SettlementState.INCLUDED);
  });

  it('keeps the first inclusion ledger', () => {
    const next = applyObservation(
      { state: SettlementState.INCLUDED, ledger: 100, latestLedgerSeen: 100 },
      { kind: 'found', successful: true, ledger: 999, latestLedger: 101 },
      policy,
      now,
    );
    expect(next.ledger).toBe(100);
    expect(next.state).toBe(SettlementState.FINAL);
  });

  it('reads the policy from config with a safe default', () => {
    expect(resolveFinalityPolicy('5').requiredLedgerConfirmations).toBe(5);
    expect(resolveFinalityPolicy(undefined).requiredLedgerConfirmations).toBe(2);
    expect(resolveFinalityPolicy(0).requiredLedgerConfirmations).toBe(2);
    expect(resolveFinalityPolicy('abc').requiredLedgerConfirmations).toBe(2);
  });

  it('counts confirmations including the inclusion ledger', () => {
    expect(ledgerConfirmations(100, 100)).toBe(1);
    expect(ledgerConfirmations(100, 104)).toBe(5);
    expect(ledgerConfirmations(null, 104)).toBe(0);
  });

  it('classifies lookup errors without leaking raw messages', () => {
    expect(classifyLookupError({ response: { status: 503 } })).toBe('UPSTREAM_UNAVAILABLE');
    expect(classifyLookupError({ response: { status: 429 } })).toBe('RATE_LIMITED');
    expect(classifyLookupError({ code: 'ETIMEDOUT' })).toBe('TIMEOUT');
    expect(classifyLookupError(new Error('connect https://10.0.0.5:8000 failed'))).toBe('LOOKUP_ERROR');
  });
});

describe('TransactionSettlementService (#1612)', () => {
  const HASH = 'a'.repeat(64);
  let rows: any[];
  let statusRepo: any;
  let tradeRepo: any;
  let reader: { observe: jest.Mock };
  let service: TransactionSettlementService;

  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) => row[k] === v);

  beforeEach(() => {
    rows = [];
    statusRepo = {
      findOne: jest.fn(async ({ where }) => rows.find((r) => matches(r, where)) ?? null),
      findOneOrFail: jest.fn(async ({ where }) => {
        const row = rows.find((r) => matches(r, where));
        if (!row) throw new Error('not found');
        return { ...row };
      }),
      update: jest.fn(async (criteria, patch) => {
        const row = rows.find((r) => matches(r, criteria));
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      }),
      createQueryBuilder: jest.fn(() => {
        let values: any;
        const qb: any = {
          insert: () => qb,
          into: () => qb,
          values: (v: any) => ((values = v), qb),
          orIgnore: () => qb,
          execute: async () => {
            if (!rows.some((r) => r.transactionHash === values.transactionHash)) {
              rows.push({ id: `id-${rows.length + 1}`, version: 1, ...values });
            }
          },
        };
        return qb;
      }),
    };
    tradeRepo = { findOne: jest.fn() };
    reader = { observe: jest.fn() };
    service = new TransactionSettlementService(statusRepo, tradeRepo, reader as any, {
      get: () => 2,
    } as any);
  });

  it('records submission idempotently', async () => {
    const a = await service.recordSubmission(HASH, 'trade-1');
    const b = await service.recordSubmission(HASH, 'trade-1');
    expect(a.id).toBe(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe(SettlementState.SUBMITTED);
  });

  it('exposes submitted, included and final states with hash and last checked time', async () => {
    tradeRepo.findOne.mockResolvedValue({ id: 'trade-1', transactionHash: HASH, createdAt: now });
    reader.observe.mockResolvedValueOnce({ kind: 'not_found' });
    let view = await service.getStatusForTrade('trade-1');
    expect(view.state).toBe(SettlementState.SUBMITTED);
    expect(view.transactionHash).toBe(HASH);
    expect(view.lastCheckedAt).not.toBeNull();

    rows[0].lastCheckedAt = new Date(0);
    reader.observe.mockResolvedValueOnce({ kind: 'found', successful: true, ledger: 10, latestLedger: 10 });
    view = await service.getStatusForTrade('trade-1');
    expect(view.state).toBe(SettlementState.INCLUDED);
    expect(view.confirmations).toBe(1);

    rows[0].lastCheckedAt = new Date(0);
    reader.observe.mockResolvedValueOnce({ kind: 'found', successful: true, ledger: 10, latestLedger: 11 });
    view = await service.getStatusForTrade('trade-1');
    expect(view.state).toBe(SettlementState.FINAL);
    expect(view.isFinal).toBe(true);
    expect(view.requiredConfirmations).toBe(2);
  });

  it('keeps a confirmed status when the lookup later fails', async () => {
    await service.recordSubmission(HASH, 'trade-1');
    reader.observe.mockResolvedValueOnce({ kind: 'found', successful: true, ledger: 10, latestLedger: 10 });
    await service.refresh(HASH);
    reader.observe.mockResolvedValueOnce({ kind: 'lookup_failed', errorCode: 'TIMEOUT' });
    const after = await service.refresh(HASH);
    expect(after.state).toBe(SettlementState.INCLUDED);
    expect(after.lastCheckOutcome).toBe(SettlementCheckOutcome.LOOKUP_FAILED);
    expect(after.lastCheckErrorCode).toBe('TIMEOUT');
  });

  it('does not regress when a concurrent writer finalized first', async () => {
    await service.recordSubmission(HASH, 'trade-1');
    reader.observe.mockImplementationOnce(async () => {
      // Another worker finalizes while this lookup is in flight.
      Object.assign(rows[0], { state: SettlementState.FINAL, ledger: 10, latestLedgerSeen: 12, version: 2 });
      return { kind: 'lookup_failed', errorCode: 'TIMEOUT' };
    });
    const result = await service.refresh(HASH);
    expect(result.state).toBe(SettlementState.FINAL);
    expect(rows[0].state).toBe(SettlementState.FINAL);
  });

  it('does not look up terminal records', async () => {
    await service.recordSubmission(HASH, 'trade-1');
    rows[0].state = SettlementState.FINAL;
    await service.refresh(HASH);
    expect(reader.observe).not.toHaveBeenCalled();
  });

  it('404s when the trade has no submitted transaction', async () => {
    tradeRepo.findOne.mockResolvedValue({ id: 'trade-1' });
    await expect(service.getStatusForTrade('trade-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
