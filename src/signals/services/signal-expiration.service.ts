import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThanOrEqual, In } from 'typeorm';
import {
  Signal,
  SignalStatus,
  SignalOutcome,
} from '../entities/signal.entity';
import {
  CopiedPosition,
  PositionStatus,
} from '../entities/copied-position.entity';
import {
  isSignalExpired,
  isWithinGracePeriod,
  parseUtcInstant,
} from '../expiration-window';

export interface ExpirationCheckResult {
  signalId: string;
  isExpired: boolean;
  isInGracePeriod: boolean;
  gracePeriodEndsAt: Date | null;
  openPositionsCount: number;
}

export interface ExpiredSignalsSummary {
  checkedAt: Date;
  totalExpired: number;
  totalInGracePeriod: number;
  signals: ExpirationCheckResult[];
}

@Injectable()
export class SignalExpirationService {
  private readonly logger = new Logger(SignalExpirationService.name);

  constructor(
    @InjectRepository(Signal)
    private signalRepository: Repository<Signal>,
    @InjectRepository(CopiedPosition)
    private positionRepository: Repository<CopiedPosition>,
  ) {}

  private utcNow(now: Date = new Date()): Date {
    return parseUtcInstant(now) ?? new Date();
  }

  async findExpiredSignals(now: Date = new Date()): Promise<Signal[]> {
    const reference = this.utcNow(now);
    return this.signalRepository.find({
      where: {
        status: SignalStatus.ACTIVE,
        expiresAt: LessThanOrEqual(reference),
      },
      relations: ['copiedPositions'],
    });
  }

  async findSignalsInGracePeriod(now: Date = new Date()): Promise<Signal[]> {
    const reference = this.utcNow(now);
    return this.signalRepository.find({
      where: {
        status: SignalStatus.EXPIRED,
        outcome: SignalOutcome.EXPIRED,
        gracePeriodEndsAt: LessThanOrEqual(reference),
      },
      relations: ['copiedPositions'],
    });
  }

  async findSignalsApproachingExpiration(
    minutesBefore: number,
    now: Date = new Date(),
  ): Promise<Signal[]> {
    const reference = this.utcNow(now);
    const threshold = new Date(
      reference.getTime() + minutesBefore * 60 * 1000,
    );

    const signals = await this.signalRepository
      .createQueryBuilder('signal')
      .where('signal.status = :status', { status: SignalStatus.ACTIVE })
      .andWhere('signal.expiresAt <= :threshold', { threshold })
      .andWhere('signal.expiresAt > :now', { now: reference })
      .leftJoinAndSelect('signal.copiedPositions', 'positions')
      .getMany();

    return signals;
  }

  async checkSignalExpiration(
    signalId: string,
    now: Date = new Date(),
  ): Promise<ExpirationCheckResult> {
    const signal = await this.signalRepository.findOne({
      where: { id: signalId },
      relations: ['copiedPositions'],
    });

    if (!signal) {
      throw new Error(`Signal ${signalId} not found`);
    }

    const reference = this.utcNow(now);
    const isExpired = isSignalExpired(signal.expiresAt, reference);
    const isInGracePeriod =
      isExpired && isWithinGracePeriod(signal.gracePeriodEndsAt, reference);

    const openPositionsCount = signal.copiedPositions?.filter(
      (p) => p.status === PositionStatus.OPEN,
    ).length ?? 0;

    return {
      signalId: signal.id,
      isExpired,
      isInGracePeriod,
      gracePeriodEndsAt: signal.gracePeriodEndsAt,
      openPositionsCount,
    };
  }

  async markSignalExpired(
    signalId: string,
    gracePeriodMinutes?: number,
    now: Date = new Date(),
  ): Promise<Signal> {
    const signal = await this.signalRepository.findOneOrFail({
      where: { id: signalId },
    });

    const reference = this.utcNow(now);
    signal.status = SignalStatus.EXPIRED;
    signal.outcome = SignalOutcome.EXPIRED;

    if (gracePeriodMinutes && gracePeriodMinutes > 0) {
      signal.gracePeriodEndsAt = new Date(
        reference.getTime() + gracePeriodMinutes * 60 * 1000,
      );
    } else {
      signal.closedAt = reference;
    }

    await this.signalRepository.save(signal);
    this.logger.log(
      `Signal ${signalId} marked as expired. Grace period: ${gracePeriodMinutes ?? 0} minutes`,
    );

    return signal;
  }

  async markSignalClosed(
    signalId: string,
    outcome: SignalOutcome,
    now: Date = new Date(),
  ): Promise<Signal> {
    const signal = await this.signalRepository.findOneOrFail({
      where: { id: signalId },
    });

    const reference = this.utcNow(now);
    signal.status = SignalStatus.CLOSED;
    signal.outcome = outcome;
    signal.closedAt = reference;

    await this.signalRepository.save(signal);
    this.logger.log(`Signal ${signalId} closed with outcome: ${outcome}`);

    return signal;
  }

  async cancelSignal(signalId: string, now: Date = new Date()): Promise<Signal> {
    const signal = await this.signalRepository.findOneOrFail({
      where: { id: signalId },
    });

    const reference = this.utcNow(now);
    signal.status = SignalStatus.CANCELLED;
    signal.outcome = SignalOutcome.CANCELLED;
    signal.closedAt = reference;

    await this.signalRepository.save(signal);
    this.logger.log(`Signal ${signalId} cancelled by provider`);

    return signal;
  }

  async getOpenPositionsForSignal(signalId: string): Promise<CopiedPosition[]> {
    return this.positionRepository.find({
      where: {
        signalId,
        status: PositionStatus.OPEN,
      },
    });
  }

  async getOpenPositionsByUserIds(userIds: string[]): Promise<CopiedPosition[]> {
    if (userIds.length === 0) return [];

    return this.positionRepository.find({
      where: {
        userId: In(userIds),
        status: PositionStatus.OPEN,
      },
      relations: ['signal'],
    });
  }

  async getExpirationSummary(
    now: Date = new Date(),
  ): Promise<ExpiredSignalsSummary> {
    const reference = this.utcNow(now);
    const expiredSignals = await this.findExpiredSignals(reference);
    const gracePeriodSignals = await this.findSignalsInGracePeriod(reference);

    const checkResults = await Promise.all(
      [...expiredSignals, ...gracePeriodSignals].map((signal) =>
        this.checkSignalExpiration(signal.id, reference),
      ),
    );

    return {
      checkedAt: reference,
      totalExpired: expiredSignals.length,
      totalInGracePeriod: gracePeriodSignals.length,
      signals: checkResults,
    };
  }
}
