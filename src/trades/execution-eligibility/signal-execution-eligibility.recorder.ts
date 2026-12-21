import { Injectable, Logger, Module } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EligibilityDecision } from './signal-execution-eligibility';
import { SignalExecutionEligibilityRecord } from './signal-execution-eligibility-record.entity';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_INSERT_ATTEMPTS = 5;

/** Persists eligibility decisions append-only (#1621). */
@Injectable()
export class SignalExecutionEligibilityRecorder {
  private readonly logger = new Logger(SignalExecutionEligibilityRecorder.name);

  constructor(
    @InjectRepository(SignalExecutionEligibilityRecord)
    private readonly repo: Repository<SignalExecutionEligibilityRecord>,
  ) {}

  /**
   * Inserts the decision as the next attempt for (user, signal). Earlier
   * attempts, including the original, are never updated. Concurrent retries
   * that pick the same attempt number collide on the unique index and retry
   * with the next one.
   */
  async record(decision: EligibilityDecision): Promise<SignalExecutionEligibilityRecord> {
    for (let i = 0; i < MAX_INSERT_ATTEMPTS; i++) {
      const last = await this.repo.findOne({
        where: { userId: decision.userId, signalId: decision.signalId },
        order: { attempt: 'DESC' },
      });
      const attempt = (last?.attempt ?? 0) + 1;
      try {
        return await this.repo.save(
          this.repo.create({
            userId: decision.userId,
            signalId: decision.signalId,
            attempt,
            traceId: decision.traceId,
            ruleVersion: decision.ruleVersion,
            decidedAt: decision.decidedAt,
            eligible: decision.eligible,
            reasonCodes: decision.reasonCodes,
            failedCheck: decision.failedCheck,
            inputs: decision.inputs,
          }),
        );
      } catch (error) {
        const code = (error as any)?.code ?? (error as any)?.driverError?.code;
        if (code !== PG_UNIQUE_VIOLATION) throw error;
      }
    }
    throw new Error(
      `Could not record eligibility for user=${decision.userId} signal=${decision.signalId} after ${MAX_INSERT_ATTEMPTS} attempts`,
    );
  }

  /** Recording must never block or alter the trade decision itself. */
  async recordSafely(decision: EligibilityDecision): Promise<void> {
    try {
      await this.record(decision);
    } catch (error) {
      this.logger.error(
        `[${decision.traceId}] Failed to record eligibility evidence: ${(error as Error).message}`,
      );
    }
  }

  /** All decisions for one (user, signal), original first. */
  history(userId: string, signalId: string): Promise<SignalExecutionEligibilityRecord[]> {
    return this.repo.find({ where: { userId, signalId }, order: { attempt: 'ASC' } });
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([SignalExecutionEligibilityRecord])],
  providers: [SignalExecutionEligibilityRecorder],
  exports: [SignalExecutionEligibilityRecorder],
})
export class SignalExecutionEligibilityModule {}
