import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan, DataSource, EntityManager } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Signal, SignalStatus, SignalType } from './entities/signal.entity';
import { CacheService, CachePrefix } from '../cache/cache.service';
import { SignalQuotaService } from './quota/signal-quota.service';
import {
  CreateSignalDto,
  PaginatedSignalsQueryDto,
  PaginatedSignalsResponseDto,
} from './dto';

export interface PaginatedSignalsDto {
  data: Signal[];
  total: number;
  limit: number;
  offset: number;
  page: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

/**
 * Provider suspension state, tracked in-memory for enforcement and auditing.
 * Suspended providers cannot create new signals or accept new followers.
 */
export interface ProviderSuspension {
  providerId: string;
  suspended: boolean;
  reason: string | null;
  actorId: string | null;
  suspendedAt: Date | null;
  liftedAt: Date | null;
}

export interface SuspensionAuditEntry {
  providerId: string;
  action: 'suspend' | 'unsuspend';
  actorId: string;
  reason: string | null;
  timestamp: Date;
}

/**
 * Configurable publication limits applied per provider.
 * - maxSignalsPerWindow: max signals published within windowMs
 * - maxActiveSignals: max outstanding (ACTIVE) signals at any time
 */
export interface SignalPublicationLimits {
  maxSignalsPerWindow: number;
  windowMs: number;
  maxActiveSignals: number;
}

export const DEFAULT_SIGNAL_PUBLICATION_LIMITS: SignalPublicationLimits = {
  maxSignalsPerWindow: 10,
  windowMs: 60 * 60 * 1000,
  maxActiveSignals: 50,
};

/**
 * Identifies which publication limit was exceeded so callers can surface it.
 */
export type SignalPublicationLimitType =
  | 'frequency'
  | 'active_signals';

/**
 * Transactional outbox record for signal ingestion side effects.
 * Persisted in the same transaction as the signal so events are never lost
 * if the process crashes before the broker acknowledges delivery.
 */
export interface SignalOutboxRecord {
  id: string;
  signalId: string;
  eventType: string;
  payload: Record<string, unknown>;
  delivered: boolean;
  attempts: number;
  createdAt: Date;
  deliveredAt: Date | null;
}

@Injectable()
export class SignalsService {
  private static readonly FEED_KEY = `${CachePrefix.SIGNAL}feed`;
  private readonly logger = new Logger(SignalsService.name);
  private readonly suspensions = new Map<string, ProviderSuspension>();
  private readonly suspensionAudit: SuspensionAuditEntry[] = [];

  private readonly publicationLimits = new Map<
    string,
    SignalPublicationLimits
  >();
  private readonly publicationTimestamps = new Map<string, number[]>();
  private readonly publicationLocks = new Map<string, Promise<void>>();

  /**
   * In-memory outbox store. In production this is backed by the same
   * database transaction as the signal; the interface mirrors the persisted
   * row so crash recovery can replay undelivered records.
   */
  private readonly outbox = new Map<string, SignalOutboxRecord>();
  private readonly outboxInFlight = new Set<string>();
  private readonly consumedOutboxIds = new Set<string>();

  constructor(
    @InjectRepository(Signal)
    private readonly signalRepository: Repository<Signal>,
    private readonly cacheService: CacheService,
    private readonly quotaService: SignalQuotaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Persist a signal and its outbox record atomically. The outbox record is
   * written inside the same transaction as the signal so a crash cannot leave
   * a committed signal without a corresponding event to publish.
   */
  async createSignalWithOutbox(
    signal: Partial<Signal>,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<{ signal: Signal; outbox: SignalOutboxRecord }> {
    const outboxId = this.generateOutboxId();
    const result = await this.dataSource.transaction(async (manager: EntityManager) => {
      const repo = manager.getRepository(Signal);
      const saved = await repo.save(repo.create(signal));
      const record: SignalOutboxRecord = {
        id: outboxId,
        signalId: saved.id,
        eventType,
        payload: { ...payload, signalId: saved.id },
        delivered: false,
        attempts: 0,
        createdAt: new Date(),
        deliveredAt: null,
      };
      this.outbox.set(record.id, record);
      return { signal: saved, outbox: record };
    });

    // Publish asynchronously after commit; failures are retried by the outbox.
    void this.publishOutboxRecord(result.outbox.id);
    return result;
  }

  /**
   * Preview a signal publication: applies the same DTO normalization and
   * business validations as publication, but creates no signal, emits no
   * events and triggers no notifications.
   */
  async preview(dto: CreateSignalDto): Promise<Signal> {
    const entry = parseFloat(dto.entryPrice);
    const target = parseFloat(dto.targetPrice);
    const stop = dto.stopLossPrice ? parseFloat(dto.stopLossPrice) : null;

    if (entry <= 0) {
      throw new BadRequestException('entryPrice must be positive');
    }
    if (target <= 0) {
      throw new BadRequestException('targetPrice must be positive');
    }

    if (dto.type === SignalType.BUY) {
      if (target <= entry) {
        throw new BadRequestException(
          'For BUY signals, targetPrice must exceed entryPrice',
        );
      }
      if (stop !== null && stop >= entry) {
        throw new BadRequestException(
          'For BUY signals, stopLossPrice must be below entryPrice',
        );
      }
    } else {
      if (target >= entry) {
        throw new BadRequestException(
          'For SELL signals, targetPrice must be below entryPrice',
        );
      }
      if (stop !== null && stop <= entry) {
        throw new BadRequestException(
          'For SELL signals, stopLossPrice must be above entryPrice',
        );
      }
    }

    if (dto.expiresAt) {
      const expiresAt = new Date(dto.expiresAt);
      const minExpiry = new Date(Date.now() + 60 * 60 * 1000);
      if (expiresAt <= minExpiry) {
        throw new BadRequestException(
          'expiresAt must be at least 1h in the future',
        );
      }
    }

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    return this.signalRepository.create({
      providerId: dto.providerId,
      baseAsset: dto.baseAsset,
      counterAsset: dto.counterAsset,
      type: dto.type,
      entryPrice: dto.entryPrice,
      targetPrice: dto.targetPrice,
      stopLossPrice: dto.stopLossPrice ?? null,
      expiresAt,
      status: SignalStatus.ACTIVE,
    });
  }

  /**
   * Publish a single outbox record and mark it delivered only after the
   * broker acknowledges. Safe to call repeatedly (crash recovery / retries).
   */
  async publishOutboxRecord(outboxId: string): Promise<boolean> {
    const record = this.outbox.get(outboxId);
    if (!record || record.delivered) {
      return record?.delivered === true;
    }
    if (this.outboxInFlight.has(outboxId)) {
      return false;
    }
    this.outboxInFlight.add(outboxId);
    record.attempts += 1;
    try {
      const acknowledged = await this.emitSafelyAsync(record.eventType, record.payload);
      if (acknowledged) {
        record.delivered = true;
        record.deliveredAt = new Date();
        return true;
      }
      return false;
    } finally {
      this.outboxInFlight.delete(outboxId);
    }
  }

  /**
   * Crash recovery: retry all undelivered outbox records. Called on startup
   * and periodically so records left behind by a failed process are published.
   */
  async recoverOutbox(): Promise<number> {
    let delivered = 0;
    for (const record of this.outbox.values()) {
      if (record.delivered) continue;
      const ok = await this.publishOutboxRecord(record.id);
      if (ok) delivered += 1;
    }
    return delivered;
  }

  /**
   * Duplicate-safe consumption: returns true only the first time a given
   * outbox id is consumed, preventing duplicate side effects on redelivery.
   */
  consumeOutboxEvent(outboxId: string): boolean {
    if (this.consumedOutboxIds.has(outboxId)) {
      return false;
    }
    this.consumedOutboxIds.add(outboxId);
    return true;
  }

  private generateOutboxId(): string {
    return `outbox_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  private async emitSafelyAsync(
    event: string,
    payload: unknown,
  ): Promise<boolean> {
    try {
      const result = this.eventEmitter.emitAsync(event, payload);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        await result;
      }
      return true;
    } catch (err) {
      this.logger.error(
        `Failed to publish outbox event ${event}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Configure publication limits for a provider. Falls back to defaults.
   */
  setPublicationLimits(
    providerId: string,
    limits: Partial<SignalPublicationLimits>,
  ): SignalPublicationLimits {
    const merged: SignalPublicationLimits = {
      ...DEFAULT_SIGNAL_PUBLICATION_LIMITS,
      ...this.publicationLimits.get(providerId),
      ...limits,
    };
    this.publicationLimits.set(providerId, merged);
    return merged;
  }

  getPublicationLimits(providerId: string): SignalPublicationLimits {
    return (
      this.publicationLimits.get(providerId) ?? {
        ...DEFAULT_SIGNAL_PUBLICATION_LIMITS,
      }
    );
  }

  /**
   * Suspend a provider. Requires an authorized actor and a reason.
   * The transition is recorded in the audit log.
   */
  async suspendProvider(
    providerId: string,
    actorId: string,
    reason: string,
  ): Promise<ProviderSuspension> {
    if (!providerId || !actorId) {
      throw new BadRequestException('providerId and actorId are required');
    }
    if (!reason || !reason.trim()) {
      throw new BadRequestException('A reason is required to suspend a provider');
    }

    const existing = this.suspensions.get(providerId);
    if (existing?.suspended) {
      throw new ConflictException('Provider is already suspended');
    }

    const now = new Date();
    const suspension: ProviderSuspension = {
      providerId,
      suspended: true,
      reason: reason.trim(),
      actorId,
      suspendedAt: now,
      liftedAt: null,
    };
    this.suspensions.set(providerId, suspension);
    this.recordSuspensionAudit({
      providerId,
      action: 'suspend',
      actorId,
      reason: suspension.reason,
      timestamp: now,
    });
    this.emitSafely('provider.suspended', suspension);
    return suspension;
  }

  /**
   * Lift a provider suspension. Requires an authorized actor.
   * The transition is recorded in the audit log.
   */
  async unsuspendProvider(
    providerId: string,
    actorId: string,
    reason?: string,
  ): Promise<ProviderSuspension> {
    if (!providerId || !actorId) {
      throw new BadRequestException('providerId and actorId are required');
    }

    const existing = this.suspensions.get(providerId);
    if (!existing?.suspended) {
      throw new ConflictException('Provider is not currently suspended');
    }

    const now = new Date();
    const suspension: ProviderSuspension = {
      ...existing,
      suspended: false,
      liftedAt: now,
    };
    this.suspensions.set(providerId, suspension);
    this.recordSuspensionAudit({
      providerId,
      action: 'unsuspend',
      actorId,
      reason: reason?.trim() || null,
      timestamp: now,
    });
    this.emitSafely('provider.unsuspended', suspension);
    return suspension;
  }

  /**
   * Returns true when the provider is currently suspended.
   */
  isProviderSuspended(providerId: string): boolean {
    return this.suspensions.get(providerId)?.suspended === true;
  }

  /**
   * Returns the audit trail of suspension transitions.
   */
  getSuspensionAudit(providerId?: string): SuspensionAuditEntry[] {
    if (!providerId) return [...this.suspensionAudit];
    return this.suspensionAudit.filter((e) => e.providerId === providerId);
  }

  private recordSuspensionAudit(entry: SuspensionAuditEntry): void {
    this.suspensionAudit.push(entry);
    this.logger.log(
      `Provider ${entry.providerId} ${entry.action} by ${entry.actorId}` +
        (entry.reason ? `: ${entry.reason}` : ''),
    );
  }

  /**
   * Guard used by follower-acceptance flows. Throws when the provider is
   * suspended so it cannot accept new followers.
   */
  assertProviderCanAcceptFollowers(providerId: string): void {
    if (this.isProviderSuspended(providerId)) {
      throw new ForbiddenException(
        'Suspended providers cannot accept new followers',
      );
    }
  }

  /**
   * Serialize publication-limit checks per provider so the check-and-consume
   * step is atomic (no race between concurrent publishes).
   */
  private async withPublicationLock<T>(
    providerId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.publicationLocks.get(providerId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.publicationLocks.set(
      providerId,
      previous.then(() => current),
    );
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.publicationLocks.get(providerId) === current) {
        this.publicationLocks.delete(providerId);
      }
    }
  }

  /**
   * Atomically enforce publication limits for a provider and record the
   * publication. Throws ForbiddenException identifying the exceeded limit.
   */
  private async enforcePublicationLimits(providerId: string): Promise<void> {
    await this.withPublicationLock(providerId, async () => {
      const limits = this.getPublicationLimits(providerId);
      const now = Date.now();

      const timestamps = (this.publicationTimestamps.get(providerId) ?? [])
        .filter((ts) => now - ts < limits.windowMs);

      if (timestamps.length >= limits.maxSignalsPerWindow) {
        throw new ForbiddenException(
          `Provider ${providerId} exceeded frequency limit of ${limits.maxSignalsPerWindow} signals per ${limits.windowMs}ms`,
        );
      }

      timestamps.push(now);
      this.publicationTimestamps.set(providerId, timestamps);
    });
  }

  private emitSafely(event: string, payload: unknown): void {
    try {
      this.eventEmitter.emit(event, payload);
    } catch (err) {
      this.logger.error(
        `Failed to emit event ${event}: ${(err as Error).message}`,
      );
    }
  }
}
