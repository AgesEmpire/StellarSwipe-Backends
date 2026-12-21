import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { StellarConfigService } from '../../config/stellar.service';
import { StellarProviderService } from '../services/stellar-provider.service';
import { isDependencyUnavailable } from '../rpc-circuit/dependency-unavailable.exception';
import {
  FeeEstimate,
  FeePriority,
  FeeStatsSnapshot,
  MAX_OPERATIONS_PER_TRANSACTION,
  estimateFee,
  isValidOperationCount,
} from './fee-estimate';

export interface FeeEstimateRequest {
  operationCount: number;
  priority?: FeePriority;
}

export interface FeeEstimateResult extends FeeEstimate {
  /** Seconds to wait before retrying, set only when the network is unavailable. */
  retryAfterSeconds: number | null;
}

/**
 * #1611 — Estimates Stellar transaction fees from live Horizon fee stats for
 * the configured network and the caller's operation count.
 *
 * The result is always an estimate (`kind: "estimate"`, `finalNetworkFee:
 * null`): the fee the network finally charges is only known from the
 * transaction result. Stale fee data is returned with `status: "stale"`;
 * a failed fee-stats read is `status: "unavailable"` rather than an error, so
 * callers can fall back or retry.
 */
@Injectable()
export class FeeEstimateService {
  private readonly logger = new Logger(FeeEstimateService.name);

  constructor(
    private readonly provider: StellarProviderService,
    private readonly stellarConfig: StellarConfigService,
  ) {}

  async estimate(request: FeeEstimateRequest, now = new Date()): Promise<FeeEstimateResult> {
    if (!isValidOperationCount(request.operationCount)) {
      throw new BadRequestException(
        `operationCount must be an integer between 1 and ${MAX_OPERATIONS_PER_TRANSACTION}`,
      );
    }

    const input = {
      network: this.stellarConfig.network,
      operationCount: request.operationCount,
      priority: request.priority ?? 'medium',
      maxAgeSeconds: this.stellarConfig.feeStatsMaxAgeSeconds,
      now,
    };

    try {
      const { feeStats, ledgerClosedAt } = await this.provider.fetchFeeStats();
      return {
        ...estimateFee({
          ...input,
          feeStats: feeStats as unknown as FeeStatsSnapshot,
          sourceTimestamp: ledgerClosedAt,
        }),
        retryAfterSeconds: null,
      };
    } catch (error) {
      // Log only the error name: upstream messages can echo URLs or request data.
      this.logger.warn(
        `Fee estimate: fee stats unavailable on ${input.network} (${(error as Error)?.name ?? 'unknown error'})`,
      );
      return {
        ...estimateFee({ ...input, feeStats: null, sourceTimestamp: null }),
        retryAfterSeconds: isDependencyUnavailable(error) ? error.retryAfterSeconds : null,
      };
    }
  }
}
