export enum RebalancingTradeAction {
  BUY = 'buy',
  SELL = 'sell',
}

export enum RebalancingStatus {
  PENDING_APPROVAL = 'pending_approval',
  EXECUTING = 'executing',
  COMPLETED = 'completed',
  FAILED = 'failed',
  SKIPPED = 'skipped', // drift below threshold
  REJECTED = 'rejected', // violates Stellar minimum reserve requirements
}

/** Per-asset reserve impact of a proposed operation set */
export class ReserveImpactDto {
  assetCode!: string;
  /** Reserve requirement in XLM before the operation set */
  requiredBeforeXlm!: number;
  /** Reserve requirement in XLM after the operation set */
  requiredAfterXlm!: number;
  /** Net change in required reserve (positive = more reserve locked) */
  deltaXlm!: number;
  /** Balance available in XLM after the operation set */
  availableAfterXlm!: number;
  /** True when the account would fall below its required reserve */
  violatesReserve!: boolean;
}

/** Combined Stellar minimum reserve impact of a rebalancing plan */
export class ReserveImpactSummaryDto {
  /** Base reserve per entry (Stellar network parameter, in XLM) */
  baseReserveXlm!: number;
  /** Number of subentries (trustlines/offers/data) before the plan */
  subentriesBefore!: number;
  /** Number of subentries after the plan */
  subentriesAfter!: number;
  /** Total required reserve before the plan, in XLM */
  requiredBeforeXlm!: number;
  /** Total required reserve after the plan, in XLM */
  requiredAfterXlm!: number;
  /** Net change in required reserve, in XLM */
  deltaXlm!: number;
  /** XLM balance available after the plan, in XLM */
  availableAfterXlm!: number;
  /** True when the plan would leave the account below its required reserve */
  violatesReserve!: boolean;
  /** Asset code of the operation that blocks the plan, when violating */
  blockingAssetCode?: string;
  /** Human-readable description of the blocking operation */
  blockingOperation?: string;
  /** Per-asset breakdown of the reserve impact */
  perAsset!: ReserveImpactDto[];
}

/** Current state of a single asset inside the portfolio */
export class AssetAllocationStateDto {
  assetCode!: string;
  assetIssuer?: string;
  currentValue!: number;       // USD equivalent
  currentPercentage!: number;  // As a percent of total portfolio
  targetPercentage!: number;
  driftPercent!: number;       // currentPercentage - targetPercentage
  requiresRebalancing!: boolean;
}

/** A single proposed trade within a rebalancing plan */
export class RebalancingTradeDto {
  assetCode!: string;
  assetIssuer?: string;
  action!: RebalancingTradeAction;
  /** Amount of the asset to buy/sell */
  amount!: number;
  /** Estimated value of the trade in USD */
  estimatedValueUsd!: number;
  /** Counter-asset used for the trade (usually USDC) */
  counterAssetCode!: string;
  counterAssetIssuer?: string;
  /** Expected transaction cost in USD (fee) */
  estimatedFeeUsd!: number;
  /** Net benefit: how much this trade reduces drift */
  driftReduction!: number;
}

/** Full rebalancing plan returned to caller */
export class RebalancingPlanDto {
  planId!: string;
  userId!: string;
  createdAt!: Date;

  /** Total portfolio value in USD at time of analysis */
  portfolioValueUsd!: number;

  currentAllocations!: AssetAllocationStateDto[];
  proposedTrades!: RebalancingTradeDto[];

  /** Aggregate estimated transaction costs */
  totalEstimatedFeeUsd!: number;

  /** Whether any asset exceeds the configured drift threshold */
  rebalancingRequired!: boolean;

  /** Maximum absolute drift across all assets */
  maxDriftPercent!: number;

  status!: RebalancingStatus;

  /** Combined Stellar minimum reserve impact of the proposed operation set */
  reserveImpact?: ReserveImpactSummaryDto;

  /** Set after execution attempt */
  executionResult?: RebalancingExecutionResultDto;
}

/** Result of executing the rebalancing trades */
export class RebalancingExecutionResultDto {
  executedAt!: Date;
  tradesExecuted!: number;
  tradesFailed!: number;
  totalFeesPaidUsd!: number;
  transactionHashes!: string[];
  errors?: string[];
}

/** Response wrapper for drift-check endpoint */
export class DriftAnalysisDto {
  userId!: string;
  analysedAt!: Date;
  portfolioValueUsd!: number;
  currentAllocations!: AssetAllocationStateDto[];
  maxDriftPercent!: number;
  driftThresholdPercent!: number;
  rebalancingRequired!: boolean;
}

/** Query DTO to trigger a rebalancing run */
export class ExecuteRebalancingDto {
  /** If true, actually submit trades. If false, return plan for approval. */
  autoExecute?: boolean;
}
