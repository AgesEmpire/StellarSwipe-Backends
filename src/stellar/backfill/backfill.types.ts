import type { HorizonStreamEvent } from '../interfaces/horizon-event.interface';

export type BackfillSourceKind =
  | 'account_transactions'
  | 'account_effects'
  | 'contract_events';

export const BACKFILL_SOURCE_KINDS: readonly BackfillSourceKind[] = [
  'account_transactions',
  'account_effects',
  'contract_events',
];

export const DEFAULT_BACKFILL_PAGE_SIZE = 50;
export const MAX_BACKFILL_PAGE_SIZE = 200;
export const DEFAULT_BACKFILL_CONCURRENCY = 2;
export const MAX_BACKFILL_CONCURRENCY = 8;
export const DEFAULT_BACKFILL_MAX_PAGES_PER_RANGE = 100;
export const MAX_BACKFILL_MAX_PAGES_PER_RANGE = 1000;
export const DEFAULT_BACKFILL_MAX_RETRIES = 3;
export const MAX_BACKFILL_MAX_RETRIES = 8;
export const DEFAULT_BACKFILL_RETRY_BASE_DELAY_MS = 250;
export const MAX_BACKFILL_RETRY_BASE_DELAY_MS = 10_000;
export const MAX_BACKFILL_RETRY_DELAY_MS = 30_000;
export const MAX_BACKFILL_RANGES = 50;

export const BACKFILL_CHECKPOINT_PREFIX = 'backfill:';
export const BACKFILL_FETCHER = Symbol('BACKFILL_FETCHER');
export const BACKFILL_SLEEP = Symbol('BACKFILL_SLEEP');

export const BACKFILL_PROGRESS_EVENT = 'stellar.backfill.progress';
export const BACKFILL_CONTRACT_EVENT = 'stellar.contract_event';
export const BACKFILL_ACCOUNT_TRANSACTION_EVENT = 'horizon.transaction';
export const BACKFILL_ACCOUNT_EFFECT_EVENT = 'horizon.effect';

export type BackfillRangeStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'paused'
  | 'failed'
  | 'cancelled';

export type BackfillJobStatus =
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'paused'
  | 'completed_with_errors'
  | 'cancelled';

export interface NormalizedBackfillRange {
  id: string;
  source: BackfillSourceKind;
  target: string;
  fromCursor?: string;
  toCursor?: string;
  fromLedger?: number;
  resume: boolean;
  checkpointKey: string;
}

export interface BackfillJobOptions {
  pageSize: number;
  concurrency: number;
  maxPagesPerRange: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
}

export interface BackfillRecord {
  pagingToken: string;
  payload: any;
}

export interface BackfillPage {
  records: BackfillRecord[];
}

export interface BackfillPageRequest {
  range: NormalizedBackfillRange;
  cursor?: string;
  pageSize: number;
}

export interface BackfillFetcher {
  fetchPage(request: BackfillPageRequest): Promise<BackfillPage>;
}

export type BackfillSleepFn = (ms: number) => Promise<void>;

export interface BackfillRangeProgress {
  id: string;
  source: BackfillSourceKind;
  target: string;
  status: BackfillRangeStatus;
  startCursor: string | null;
  currentCursor: string | null;
  endCursor: string | null;
  resumedFromCheckpoint: boolean;
  pagesProcessed: number;
  eventsProcessed: number;
  attempts: number;
  retries: number;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface BackfillRangeError {
  rangeId: string;
  message: string;
}

export interface BackfillJobSnapshot {
  id: string;
  status: BackfillJobStatus;
  cancelRequested: boolean;
  options: BackfillJobOptions;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  totalPagesProcessed: number;
  totalEventsProcessed: number;
  ranges: BackfillRangeProgress[];
  errors: BackfillRangeError[];
}

export interface BackfillAccountEventPayload {
  accountId: string;
  event: HorizonStreamEvent;
  source: 'backfill';
}

export interface BackfillContractEventPayload {
  contractId: string;
  pagingToken: string;
  event: any;
  source: 'backfill';
}

const NUMERIC_CURSOR_PATTERN = /^\d+(?:-\d+)*$/;

/**
 * Orders Horizon paging tokens and decimal contract-event cursors. Numeric
 * tokens compare part by part as BigInt values (`123-4`), while opaque cursors
 * fall back to a stable lexicographic order.
 */
export function compareBackfillCursors(a: string, b: string): number {
  if (a === b) return 0;
  if (NUMERIC_CURSOR_PATTERN.test(a) && NUMERIC_CURSOR_PATTERN.test(b)) {
    const pa = a.split('-');
    const pb = b.split('-');
    const length = Math.max(pa.length, pb.length);
    for (let i = 0; i < length; i++) {
      const x = BigInt(pa[i] ?? '0');
      const y = BigInt(pb[i] ?? '0');
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }
  return a < b ? -1 : 1;
}
