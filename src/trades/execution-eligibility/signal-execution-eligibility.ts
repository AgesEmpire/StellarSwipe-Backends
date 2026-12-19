/**
 * Signal execution eligibility evidence (#1621).
 *
 * Captures, at the moment a signal execution is accepted or refused, the
 * rule version, the non-secret inputs the decision used, the result and
 * stable reason codes, so support can later explain the decision exactly.
 */

/** Bump whenever the eligibility checks or their order change. */
export const SIGNAL_EXECUTION_ELIGIBILITY_RULE_VERSION = 'signal-exec-eligibility/2026-12-18.1';

/** Stable reason codes. Never rename a value: stored records refer to it. */
export enum EligibilityReasonCode {
  ELIGIBLE = 'ELIGIBLE',
  DUPLICATE_PENDING_TRADE = 'DUPLICATE_PENDING_TRADE',
  SIGNAL_NOT_ACTIVE = 'SIGNAL_NOT_ACTIVE',
  SIGNAL_EXPIRED = 'SIGNAL_EXPIRED',
  BELOW_MIN_POSITION_SIZE = 'BELOW_MIN_POSITION_SIZE',
  ABOVE_MAX_POSITION_SIZE = 'ABOVE_MAX_POSITION_SIZE',
  MAX_OPEN_POSITIONS_REACHED = 'MAX_OPEN_POSITIONS_REACHED',
  DAILY_TRADE_LIMIT_REACHED = 'DAILY_TRADE_LIMIT_REACHED',
  DAILY_VOLUME_LIMIT_EXCEEDED = 'DAILY_VOLUME_LIMIT_EXCEEDED',
  INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
  SLIPPAGE_TOLERANCE_EXCEEDED = 'SLIPPAGE_TOLERANCE_EXCEEDED',
  RISK_VALIDATION_FAILED = 'RISK_VALIDATION_FAILED',
  COMPLIANCE_REJECTED = 'COMPLIANCE_REJECTED',
  VELOCITY_RISK_BLOCKED = 'VELOCITY_RISK_BLOCKED',
  EVALUATION_ERROR = 'EVALUATION_ERROR',
}

const VALIDATION_ERROR_CODES: Array<[RegExp, EligibilityReasonCode]> = [
  [/not active/i, EligibilityReasonCode.SIGNAL_NOT_ACTIVE],
  [/expired/i, EligibilityReasonCode.SIGNAL_EXPIRED],
  [/below minimum position/i, EligibilityReasonCode.BELOW_MIN_POSITION_SIZE],
  [/exceeds maximum position/i, EligibilityReasonCode.ABOVE_MAX_POSITION_SIZE],
  [/open positions/i, EligibilityReasonCode.MAX_OPEN_POSITIONS_REACHED],
  [/daily trades/i, EligibilityReasonCode.DAILY_TRADE_LIMIT_REACHED],
  [/daily volume/i, EligibilityReasonCode.DAILY_VOLUME_LIMIT_EXCEEDED],
  [/insufficient balance/i, EligibilityReasonCode.INSUFFICIENT_BALANCE],
  [/slippage/i, EligibilityReasonCode.SLIPPAGE_TOLERANCE_EXCEEDED],
];

/** Maps risk-manager validation messages to stable codes (deduplicated, in order). */
export function reasonCodesForValidationErrors(errors: string[]): EligibilityReasonCode[] {
  const codes = (errors ?? []).map(
    (message) =>
      VALIDATION_ERROR_CODES.find(([pattern]) => pattern.test(message))?.[1] ??
      EligibilityReasonCode.RISK_VALIDATION_FAILED,
  );
  return codes.length ? [...new Set(codes)] : [EligibilityReasonCode.RISK_VALIDATION_FAILED];
}

const SENSITIVE_KEY = /secret|password|passphrase|token|private|seed|mnemonic|signature|authorization|api[-_]?key|credential|wallet/i;

/**
 * Defense in depth on top of the explicit input allowlist: drops any key that
 * looks sensitive, and anything that is not plain JSON data.
 */
export function sanitizeEligibilityInputs(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeEligibilityInputs(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      const clean = sanitizeEligibilityInputs(v, depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}

export interface EligibilityDecision {
  userId: string;
  signalId: string;
  traceId: string;
  ruleVersion: string;
  decidedAt: Date;
  eligible: boolean;
  reasonCodes: EligibilityReasonCode[];
  /** Stage that produced an ineligible result, e.g. "risk_validation". */
  failedCheck: string | null;
  inputs: Record<string, unknown>;
}

/**
 * Collects inputs while the eligibility checks run, then freezes them into a
 * single decision. Only allowlisted, non-secret fields are accepted.
 */
export class EligibilityEvidenceBuilder {
  private readonly inputs: Record<string, unknown> = {};
  private decision: EligibilityDecision | null = null;
  private pendingFailure: { codes: EligibilityReasonCode[]; check: string } | null = null;

  constructor(
    private readonly userId: string,
    private readonly signalId: string,
    private readonly traceId: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  setRequest(request: {
    side?: string;
    amount?: number;
    slippageTolerance?: number;
    stopLossPrice?: number;
    takeProfitPrice?: number;
    orderTypeOverride?: string;
    source?: string;
  }): this {
    this.inputs.request = {
      side: request.side ?? null,
      amount: request.amount ?? null,
      slippageTolerance: request.slippageTolerance ?? null,
      stopLossPrice: request.stopLossPrice ?? null,
      takeProfitPrice: request.takeProfitPrice ?? null,
      orderTypeOverride: request.orderTypeOverride ?? null,
      source: request.source ?? null,
    };
    return this;
  }

  setInput(section: string, value: Record<string, unknown>): this {
    this.inputs[section] = { ...((this.inputs[section] as object) ?? {}), ...value };
    return this;
  }

  /** Marks the check that failed; the error that follows is then attributed to it. */
  fail(check: string, codes: EligibilityReasonCode[]): this {
    this.pendingFailure ??= { check, codes };
    return this;
  }

  isDecided(): boolean {
    return this.decision !== null;
  }

  eligible(): EligibilityDecision {
    return this.freeze(true, [EligibilityReasonCode.ELIGIBLE], null);
  }

  /** Ineligible decision; checks that did not call fail() become EVALUATION_ERROR. */
  ineligible(stage: string): EligibilityDecision {
    const failure = this.pendingFailure ?? {
      check: stage,
      codes: [EligibilityReasonCode.EVALUATION_ERROR],
    };
    return this.freeze(false, failure.codes, failure.check);
  }

  private freeze(
    eligible: boolean,
    reasonCodes: EligibilityReasonCode[],
    failedCheck: string | null,
  ): EligibilityDecision {
    if (this.decision) return this.decision;
    this.decision = {
      userId: this.userId,
      signalId: this.signalId,
      traceId: this.traceId,
      ruleVersion: SIGNAL_EXECUTION_ELIGIBILITY_RULE_VERSION,
      decidedAt: this.clock(),
      eligible,
      reasonCodes,
      failedCheck,
      inputs: sanitizeEligibilityInputs(this.inputs) as Record<string, unknown>,
    };
    return this.decision;
  }
}
