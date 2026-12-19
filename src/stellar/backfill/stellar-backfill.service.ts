import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { parseRetryAfterMs } from '../../http/rate-limit-response.config';
import { IngestionCheckpoint } from '../entities/ingestion-checkpoint.entity';
import { HorizonStreamEvent } from '../interfaces/horizon-event.interface';
import { StartBackfillDto } from './dto/start-backfill.dto';
import {
  BACKFILL_ACCOUNT_EFFECT_EVENT,
  BACKFILL_ACCOUNT_TRANSACTION_EVENT,
  BACKFILL_CHECKPOINT_PREFIX,
  BACKFILL_CONTRACT_EVENT,
  BACKFILL_FETCHER,
  BACKFILL_PROGRESS_EVENT,
  BACKFILL_SLEEP,
  BACKFILL_SOURCE_KINDS,
  BackfillContractEventPayload,
  BackfillFetcher,
  BackfillJobOptions,
  BackfillJobSnapshot,
  BackfillJobStatus,
  BackfillPage,
  BackfillRangeError,
  BackfillRangeProgress,
  BackfillRecord,
  BackfillSleepFn,
  BackfillSourceKind,
  DEFAULT_BACKFILL_CONCURRENCY,
  DEFAULT_BACKFILL_MAX_PAGES_PER_RANGE,
  DEFAULT_BACKFILL_MAX_RETRIES,
  DEFAULT_BACKFILL_PAGE_SIZE,
  DEFAULT_BACKFILL_RETRY_BASE_DELAY_MS,
  MAX_BACKFILL_CONCURRENCY,
  MAX_BACKFILL_MAX_PAGES_PER_RANGE,
  MAX_BACKFILL_MAX_RETRIES,
  MAX_BACKFILL_PAGE_SIZE,
  MAX_BACKFILL_RANGES,
  MAX_BACKFILL_RETRY_BASE_DELAY_MS,
  MAX_BACKFILL_RETRY_DELAY_MS,
  NormalizedBackfillRange,
  compareBackfillCursors,
} from './backfill.types';

interface InternalBackfillRange {
  normalized: NormalizedBackfillRange;
  progress: BackfillRangeProgress;
}

interface InternalBackfillJob {
  id: string;
  status: BackfillJobStatus;
  cancelRequested: boolean;
  options: BackfillJobOptions;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  totalPagesProcessed: number;
  totalEventsProcessed: number;
  ranges: InternalBackfillRange[];
  errors: BackfillRangeError[];
  runPromise: Promise<BackfillJobSnapshot> | null;
}

class BackfillCancelledError extends Error {
  constructor() {
    super('Backfill job was cancelled');
    this.name = 'BackfillCancelledError';
  }
}

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'ECONNABORTED',
]);

const defaultSleep: BackfillSleepFn = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Controlled, resumable historical Stellar backfill worker.
 *
 * A job is a list of cursor-bounded ranges. Ranges run with bounded
 * concurrency and bounded page size; each successfully processed page advances
 * a durable checkpoint in `ingestion_checkpoints`, so a restarted job resumes
 * from the last complete page without gaps. Transient upstream failures
 * (429/5xx/network) are retried with exponential backoff, honouring a
 * Retry-After header when present. Per-range progress and errors are exposed
 * through snapshots and `stellar.backfill.progress` events.
 */
@Injectable()
export class StellarBackfillService {
  private readonly logger = new Logger(StellarBackfillService.name);
  private readonly jobs = new Map<string, InternalBackfillJob>();

  constructor(
    @InjectRepository(IngestionCheckpoint)
    private readonly checkpoints: Repository<IngestionCheckpoint>,
    @Inject(BACKFILL_FETCHER)
    private readonly fetcher: BackfillFetcher,
    private readonly events: EventEmitter2,
    @Optional()
    @Inject(BACKFILL_SLEEP)
    private readonly sleep: BackfillSleepFn = defaultSleep,
  ) {}

  /**
   * Creates (or resumes an inactive job with the same id) and starts it in the
   * background. The returned snapshot contains the initial state; poll
   * `getJob` or subscribe to `stellar.backfill.progress` for updates.
   */
  startJob(dto: StartBackfillDto): BackfillJobSnapshot {
    const job = this.createOrResumeJob(dto);
    const run = this.executeJob(job.id);
    const snapshot = this.toJobSnapshot(job);
    void run.catch((error) => {
      this.logger.error(`Backfill job ${job.id} crashed: ${this.errorMessage(error)}`);
    });
    return snapshot;
  }

  /** Creates (or resumes) a job and resolves once this run has settled. */
  async runJob(dto: StartBackfillDto): Promise<BackfillJobSnapshot> {
    const job = this.createOrResumeJob(dto);
    return this.executeJob(job.id);
  }

  /** Executes an existing job, returning the shared promise when already running. */
  executeJob(jobId: string): Promise<BackfillJobSnapshot> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return Promise.reject(new NotFoundException(`Backfill job ${jobId} not found`));
    }
    if (job.runPromise) {
      return job.runPromise;
    }

    const run = this.runJobInternal(job);
    job.runPromise = run;
    void run.then(
      () => {
        job.runPromise = null;
      },
      () => {
        job.runPromise = null;
      },
    );
    return run;
  }

  getJob(jobId: string): BackfillJobSnapshot {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(`Backfill job ${jobId} not found`);
    }
    return this.toJobSnapshot(job);
  }

  listJobs(): BackfillJobSnapshot[] {
    return Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((job) => this.toJobSnapshot(job));
  }

  /** Requests cancellation. Running ranges stop after the current page or retry wait. */
  cancelJob(jobId: string): BackfillJobSnapshot {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(`Backfill job ${jobId} not found`);
    }
    if (job.status === 'cancelled' || job.status === 'cancelling') {
      return this.toJobSnapshot(job);
    }
    if (job.status === 'completed' || job.status === 'completed_with_errors') {
      throw new ConflictException(`Backfill job ${jobId} has already finished`);
    }

    job.cancelRequested = true;
    if (job.runPromise) {
      job.status = 'cancelling';
      return this.toJobSnapshot(job);
    }

    const finishedAt = this.now().toISOString();
    for (const range of job.ranges) {
      if (range.progress.status !== 'completed') {
        range.progress.status = 'cancelled';
        range.progress.completedAt = finishedAt;
      }
    }
    job.status = 'cancelled';
    job.completedAt = this.now();
    this.emitProgress(job);
    return this.toJobSnapshot(job);
  }

  private createOrResumeJob(dto: StartBackfillDto): InternalBackfillJob {
    const jobId = dto?.jobId ?? crypto.randomUUID();
    this.assertIdentifier(jobId, 64, 'jobId');
    const existing = this.jobs.get(jobId);
    if (existing) {
      if (existing.runPromise || existing.status === 'running' || existing.status === 'cancelling') {
        throw new ConflictException(`Backfill job ${jobId} is already running`);
      }
      if (existing.status === 'completed') {
        throw new ConflictException(`Backfill job ${jobId} has already completed`);
      }
      // Reuse the job definition and durable checkpoints when resuming.
      return existing;
    }

    const options = this.normalizeOptions(dto);
    const ranges = this.normalizeRanges(jobId, dto?.ranges);
    const job: InternalBackfillJob = {
      id: jobId,
      status: 'running',
      cancelRequested: false,
      options,
      createdAt: this.now(),
      startedAt: null,
      completedAt: null,
      totalPagesProcessed: 0,
      totalEventsProcessed: 0,
      ranges,
      errors: [],
      runPromise: null,
    };
    this.jobs.set(jobId, job);
    return job;
  }

  private normalizeOptions(dto: StartBackfillDto): BackfillJobOptions {
    return {
      pageSize: this.boundedInt(
        dto?.pageSize,
        DEFAULT_BACKFILL_PAGE_SIZE,
        1,
        MAX_BACKFILL_PAGE_SIZE,
        'pageSize',
      ),
      concurrency: this.boundedInt(
        dto?.concurrency,
        DEFAULT_BACKFILL_CONCURRENCY,
        1,
        MAX_BACKFILL_CONCURRENCY,
        'concurrency',
      ),
      maxPagesPerRange: this.boundedInt(
        dto?.maxPagesPerRange,
        DEFAULT_BACKFILL_MAX_PAGES_PER_RANGE,
        1,
        MAX_BACKFILL_MAX_PAGES_PER_RANGE,
        'maxPagesPerRange',
      ),
      maxRetries: this.boundedInt(
        dto?.maxRetries,
        DEFAULT_BACKFILL_MAX_RETRIES,
        0,
        MAX_BACKFILL_MAX_RETRIES,
        'maxRetries',
      ),
      retryBaseDelayMs: this.boundedInt(
        dto?.retryBaseDelayMs,
        DEFAULT_BACKFILL_RETRY_BASE_DELAY_MS,
        0,
        MAX_BACKFILL_RETRY_BASE_DELAY_MS,
        'retryBaseDelayMs',
      ),
      retryMaxDelayMs: MAX_BACKFILL_RETRY_DELAY_MS,
    };
  }

  private boundedInt(
    value: number | undefined,
    fallback: number,
    min: number,
    max: number,
    name: string,
  ): number {
    if (value === undefined || value === null) return fallback;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new BadRequestException(`${name} must be an integer between ${min} and ${max}`);
    }
    return value;
  }

  private normalizeRanges(
    jobId: string,
    ranges: StartBackfillDto['ranges'],
  ): InternalBackfillRange[] {
    if (!Array.isArray(ranges) || ranges.length === 0) {
      throw new BadRequestException('At least one backfill range is required');
    }
    if (ranges.length > MAX_BACKFILL_RANGES) {
      throw new BadRequestException(`At most ${MAX_BACKFILL_RANGES} ranges are allowed`);
    }

    const seen = new Set<string>();
    return ranges.map((range, index) => {
      const id = range?.id ?? `range-${index + 1}`;
      this.assertIdentifier(id, 32, 'range id');
      if (seen.has(id)) {
        throw new BadRequestException(`Duplicate backfill range id: ${id}`);
      }
      seen.add(id);

      if (!BACKFILL_SOURCE_KINDS.includes(range?.source as BackfillSourceKind)) {
        throw new BadRequestException(
          `range ${id} source must be one of ${BACKFILL_SOURCE_KINDS.join(', ')}`,
        );
      }
      const target = typeof range?.target === 'string' ? range.target.trim() : '';
      if (!target || target.length > 128) {
        throw new BadRequestException(`range ${id} target must be 1-128 characters`);
      }

      const fromCursor = this.optionalCursor(range?.fromCursor, id, 'fromCursor');
      const toCursor = this.optionalCursor(range?.toCursor, id, 'toCursor');
      if (fromCursor && toCursor && compareBackfillCursors(fromCursor, toCursor) >= 0) {
        throw new BadRequestException(`range ${id} fromCursor must be before toCursor`);
      }
      if (range?.fromLedger !== undefined && range?.fromLedger !== null) {
        if (
          !Number.isInteger(range.fromLedger) ||
          range.fromLedger < 1 ||
          range.fromLedger > 4294967295
        ) {
          throw new BadRequestException(`range ${id} fromLedger must be a positive ledger sequence`);
        }
      }

      const checkpointKey = `${BACKFILL_CHECKPOINT_PREFIX}${jobId}:${id}`;
      if (checkpointKey.length > 128) {
        throw new BadRequestException(`range ${id} checkpoint key exceeds 128 characters`);
      }

      const normalized: NormalizedBackfillRange = {
        id,
        source: range.source,
        target,
        fromCursor,
        toCursor,
        fromLedger: range.fromLedger ?? undefined,
        resume: range.resume !== false,
        checkpointKey,
      };
      const progress: BackfillRangeProgress = {
        id,
        source: normalized.source,
        target: normalized.target,
        status: 'pending',
        startCursor: fromCursor ?? null,
        currentCursor: null,
        endCursor: toCursor ?? null,
        resumedFromCheckpoint: false,
        pagesProcessed: 0,
        eventsProcessed: 0,
        attempts: 0,
        retries: 0,
        startedAt: null,
        completedAt: null,
        error: null,
      };
      return { normalized, progress };
    });
  }

  private assertIdentifier(value: string, maxLength: number, label: string): void {
    const pattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
    if (typeof value !== 'string' || value.length > maxLength || !pattern.test(value)) {
      throw new BadRequestException(
        `${label} must be 1-${maxLength} characters of letters, digits, dot, colon, underscore or dash`,
      );
    }
  }

  private optionalCursor(
    value: string | undefined,
    rangeId: string,
    label: string,
  ): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
      throw new BadRequestException(`range ${rangeId} ${label} must be 1-128 characters`);
    }
    return value;
  }

  private async runJobInternal(job: InternalBackfillJob): Promise<BackfillJobSnapshot> {
    this.prepareJobForRun(job);
    this.emitProgress(job);

    const queue = [...job.ranges].filter((range) => range.progress.status !== 'completed');
    const workerCount = Math.min(job.options.concurrency, Math.max(1, queue.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (!job.cancelRequested) {
        const next = queue.shift();
        if (!next) return;
        await this.processRange(job, next);
      }
    });

    try {
      await Promise.all(workers);
    } finally {
      const finishedAt = this.now().toISOString();
      for (const range of job.ranges) {
        if (range.progress.status === 'pending') {
          range.progress.status = 'cancelled';
          range.progress.completedAt = finishedAt;
        }
      }

      const anyFailed = job.ranges.some((range) => range.progress.status === 'failed');
      const anyPaused = job.ranges.some((range) => range.progress.status === 'paused');
      const allCompleted = job.ranges.every(
        (range) => range.progress.status === 'completed',
      );
      if (job.cancelRequested && !allCompleted) {
        job.status = 'cancelled';
      } else if (anyFailed) {
        job.status = 'completed_with_errors';
      } else if (anyPaused) {
        job.status = 'paused';
      } else {
        job.status = 'completed';
      }
      job.completedAt = job.status === 'paused' ? null : this.now();
      this.emitProgress(job);
    }

    return this.toJobSnapshot(job);
  }

  private prepareJobForRun(job: InternalBackfillJob): void {
    job.status = 'running';
    job.cancelRequested = false;
    job.startedAt = this.now();
    job.completedAt = null;
    job.errors = [];
    for (const range of job.ranges) {
      if (range.progress.status === 'completed') continue;
      range.progress.status = 'pending';
      range.progress.error = null;
      range.progress.completedAt = null;
    }
  }

  private async processRange(
    job: InternalBackfillJob,
    internal: InternalBackfillRange,
  ): Promise<void> {
    const range = internal.normalized;
    const progress = internal.progress;
    progress.status = 'running';
    progress.error = null;
    progress.completedAt = null;
    progress.startedAt = this.now().toISOString();
    progress.endCursor = range.toCursor ?? null;

    try {
      let cursor = range.fromCursor;
      if (range.resume) {
        const checkpoint = await this.loadCheckpoint(range.checkpointKey);
        if (checkpoint) {
          cursor = checkpoint;
          progress.resumedFromCheckpoint = true;
        }
      }
      progress.startCursor = range.fromCursor ?? null;
      progress.currentCursor = cursor ?? null;

      if (range.source === 'contract_events' && !cursor && range.fromLedger === undefined) {
        throw new Error(
          'contract_events range requires fromCursor, a stored checkpoint, or fromLedger',
        );
      }

      this.emitProgress(job, progress.id);

      if (cursor && range.toCursor && compareBackfillCursors(cursor, range.toCursor) >= 0) {
        progress.status = 'completed';
        progress.completedAt = this.now().toISOString();
        this.emitProgress(job, progress.id);
        return;
      }

      let pagesThisRun = 0;
      while (true) {
        if (job.cancelRequested) {
          throw new BackfillCancelledError();
        }
        if (pagesThisRun >= job.options.maxPagesPerRange) {
          progress.status = 'paused';
          progress.completedAt = null;
          this.emitProgress(job, progress.id);
          return;
        }

        const page = await this.fetchPageWithRetry(job, internal, cursor);
        pagesThisRun++;
        progress.pagesProcessed++;
        job.totalPagesProcessed++;

        const rawRecords = page?.records ?? [];
        for (const record of rawRecords) {
          this.assertFetchedRecord(record);
        }

        const bounded: BackfillRecord[] = [];
        let sawBeyondEnd = false;
        for (const record of rawRecords) {
          if (range.toCursor && compareBackfillCursors(record.pagingToken, range.toCursor) > 0) {
            sawBeyondEnd = true;
            continue;
          }
          bounded.push(record);
        }

        if (bounded.length > 0) {
          for (const record of bounded) {
            this.dispatchRecord(range, record);
          }
          progress.eventsProcessed += bounded.length;
          job.totalEventsProcessed += bounded.length;
          cursor = bounded[bounded.length - 1].pagingToken;
          await this.saveCheckpoint(range.checkpointKey, cursor);
          progress.currentCursor = cursor;
        }

        this.emitProgress(job, progress.id);

        const reachedEnd =
          !!cursor &&
          !!range.toCursor &&
          compareBackfillCursors(cursor, range.toCursor) >= 0;
        const noMorePages = rawRecords.length < job.options.pageSize;

        if (
          rawRecords.length === 0 ||
          sawBeyondEnd ||
          reachedEnd ||
          noMorePages
        ) {
          progress.status = 'completed';
          progress.completedAt = this.now().toISOString();
          this.emitProgress(job, progress.id);
          return;
        }
      }
    } catch (error) {
      if (error instanceof BackfillCancelledError) {
        progress.status = 'cancelled';
        progress.completedAt = this.now().toISOString();
        this.emitProgress(job, progress.id);
        return;
      }
      const message = this.errorMessage(error);
      progress.status = 'failed';
      progress.error = message;
      progress.completedAt = this.now().toISOString();
      job.errors.push({ rangeId: progress.id, message });
      this.emitProgress(job, progress.id);
    }
  }

  private assertFetchedRecord(record: BackfillRecord): void {
    if (
      !record ||
      typeof record.pagingToken !== 'string' ||
      record.pagingToken.length === 0
    ) {
      throw new Error('Backfill fetcher returned a record without a pagingToken');
    }
  }

  private async loadCheckpoint(key: string): Promise<string | undefined> {
    const row = await this.checkpoints.findOne({ where: { key } });
    return row?.cursor ? row.cursor : undefined;
  }

  private async saveCheckpoint(key: string, cursor: string): Promise<void> {
    await this.checkpoints.upsert({ key, cursor }, ['key']);
  }

  private async fetchPageWithRetry(
    job: InternalBackfillJob,
    internal: InternalBackfillRange,
    cursor: string | undefined,
  ): Promise<BackfillPage> {
    const progress = internal.progress;
    const range = internal.normalized;
    let attempt = 0;

    while (true) {
      if (job.cancelRequested) {
        throw new BackfillCancelledError();
      }
      attempt++;
      progress.attempts++;

      try {
        return await this.fetcher.fetchPage({
          range,
          cursor,
          pageSize: job.options.pageSize,
        });
      } catch (error) {
        if (error instanceof BackfillCancelledError) {
          throw error;
        }
        const retriesUsed = attempt - 1;
        if (retriesUsed >= job.options.maxRetries || !this.isRetryable(error)) {
          throw error;
        }
        const delay = this.computeRetryDelay(job.options, attempt, error);
        progress.retries++;
        this.emitProgress(job, progress.id);
        await this.sleep(delay);
      }
    }
  }

  private isRetryable(error: any): boolean {
    const status = this.statusOf(error);
    if (status !== undefined) {
      return RETRYABLE_STATUS_CODES.has(status);
    }
    const code = error?.code ?? error?.cause?.code;
    if (typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code)) {
      return true;
    }
    return error?.name === 'AbortError' || error?.name === 'TimeoutError';
  }

  private statusOf(error: any): number | undefined {
    const raw =
      error?.status ??
      error?.statusCode ??
      error?.response?.status ??
      error?.response?.statusCode;
    if (raw === undefined || raw === null) return undefined;
    const status = typeof raw === 'string' ? Number(raw) : raw;
    return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
  }

  private computeRetryDelay(
    options: BackfillJobOptions,
    attempt: number,
    error: unknown,
  ): number {
    const retryAfterMs = this.retryAfterMs(error);
    if (retryAfterMs !== undefined) {
      return Math.min(retryAfterMs, options.retryMaxDelayMs);
    }
    const exponential =
      options.retryBaseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
    return Math.min(options.retryMaxDelayMs, Math.max(0, Math.round(exponential)));
  }

  private retryAfterMs(error: any): number | undefined {
    const headers = error?.response?.headers ?? error?.headers;
    if (!headers) return undefined;
    let raw: any;
    try {
      if (typeof headers.get === 'function') {
        raw = headers.get('retry-after');
        if (raw === undefined || raw === null) {
          raw = headers.get('Retry-After');
        }
      }
      if (raw === undefined || raw === null) {
        raw = headers['retry-after'] ?? headers['Retry-After'];
      }
      if (raw === undefined || raw === null) return undefined;
      const parsed = parseRetryAfterMs(raw);
      return parsed === undefined ? undefined : Math.max(0, parsed);
    } catch {
      return undefined;
    }
  }

  private dispatchRecord(range: NormalizedBackfillRange, record: BackfillRecord): void {
    const payload = record.payload ?? {};

    if (range.source === 'account_transactions') {
      const streamEvent: HorizonStreamEvent = {
        id: payload.id ?? record.pagingToken,
        paging_token: record.pagingToken,
        successful: Boolean(payload.successful),
        hash: payload.hash ?? '',
        ledger: Number(payload.ledger ?? 0),
        created_at: payload.created_at ?? '',
        source_account: payload.source_account ?? range.target,
        type: 'transaction',
        data: payload,
      };
      this.events.emit(BACKFILL_ACCOUNT_TRANSACTION_EVENT, {
        accountId: range.target,
        event: streamEvent,
        source: 'backfill',
      });
      return;
    }

    if (range.source === 'account_effects') {
      const streamEvent: HorizonStreamEvent = {
        id: payload.id ?? record.pagingToken,
        paging_token: record.pagingToken,
        successful: true,
        hash: payload.transaction_hash || '',
        ledger: 0,
        created_at: payload.created_at ?? '',
        source_account: payload.account ?? range.target,
        type: 'effect',
        data: payload,
      };
      this.events.emit(BACKFILL_ACCOUNT_EFFECT_EVENT, {
        accountId: range.target,
        event: streamEvent,
        source: 'backfill',
      });
      return;
    }

    const contractEvent: BackfillContractEventPayload = {
      contractId: range.target,
      pagingToken: record.pagingToken,
      event: payload,
      source: 'backfill',
    };
    this.events.emit(BACKFILL_CONTRACT_EVENT, contractEvent);
  }

  private emitProgress(job: InternalBackfillJob, rangeId?: string): void {
    try {
      this.events.emit(BACKFILL_PROGRESS_EVENT, {
        ...this.toJobSnapshot(job),
        rangeId,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to emit backfill progress for job ${job.id}: ${this.errorMessage(error)}`,
      );
    }
  }

  private toJobSnapshot(job: InternalBackfillJob): BackfillJobSnapshot {
    return {
      id: job.id,
      status: job.status,
      cancelRequested: job.cancelRequested,
      options: { ...job.options },
      createdAt: job.createdAt.toISOString(),
      startedAt: job.startedAt ? job.startedAt.toISOString() : null,
      completedAt: job.completedAt ? job.completedAt.toISOString() : null,
      totalPagesProcessed: job.totalPagesProcessed,
      totalEventsProcessed: job.totalEventsProcessed,
      ranges: job.ranges.map((range) => ({ ...range.progress })),
      errors: job.errors.map((error) => ({ ...error })),
    };
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
  }

  private now(): Date {
    return new Date();
  }
}
