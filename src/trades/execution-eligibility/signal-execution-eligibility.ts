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
  UNSUPPORTED_ASSET = 'UNSUPPORTED_ASSET',
  USER_POLICY_BLOCKED = 'USER_POLICY_BLOCKED',
  EVALUATION_ERROR = 'EVALUATION_ERROR',
}

/**
 * Client-safe display context for an ineligible signal (#1514).
 *
 * Allowlisted fields only: never internal risk rules, thresholds, operator
 * details, stack traces or raw exception text. Clients branch on `code`;
 * `message` is a stable, human-readable explanation.
 */
export interface EligibilityDisplayContext {
  code: EligibilityReasonCode;
  message: string;
  retryable: boolean;
  /** Client-safe, non-secret context (e.g. the offending asset code). */
  details?: Record<string, string | number | boolean | null>;
}

export interface EligibilityReasonDefinition {
  code: EligibilityReasonCode;
  message: string;
  retryable: boolean;
}

export const ELIGIBILITY_REASON_CATALOG: Readonly<
  Record<EligibilityReasonCode, EligibilityReasonDefinition>
> = Object.freeze({
  [EligibilityReasonCode.ELIGIBLE]: {
    code: EligibilityReasonCode.ELIGIBLE,
    message: 'The signal is eligible for execution.',
    retryable: false,
  },
  [EligibilityReasonCode.DUPLICATE_PENDING_TRADE]: {
    code: EligibilityReasonCode.DUPLICATE_PENDING_TRADE,
    message: 'A pending trade already exists for this signal.',
    retryable: false,
  },
  [EligibilityReasonCode.SIGNAL_NOT_ACTIVE]: {
    code: EligibilityReasonCode.SIGNAL_NOT_ACTIVE,
    message: 'The signal is no longer active.',
    retryable: false,
  },
  [EligibilityReasonCode.SIGNAL_EXPIRED]: {
    code: EligibilityReasonCode.SIGNAL_EXPIRED,
    message: 'The signal has expired.',
    retryable: false,
  },
  [EligibilityReasonCode.BELOW_MIN_POSITION_SIZE]: {
    code: EligibilityReasonCode.BELOW_MIN_POSITION_SIZE,
    message: 'The trade amount is below the minimum position size.',
    retryable: false,
  },
  [EligibilityReasonCode.ABOVE_MAX_POSITION_SIZE]: {
    code: EligibilityReasonCode.ABOVE_MAX_POSITION_SIZE,
    message: 'The trade amount exceeds the maximum position size.',
    retryable: false,
  },
  [EligibilityReasonCode.MAX_OPEN_POSITIONS_REACHED]: {
    code: EligibilityReasonCode.MAX_OPEN_POSITIONS_REACHED,
    message: 'The maximum number of open positions has been reached.',
    retryable: false,
  },
  [EligibilityReasonCode.DAILY_TRADE_LIMIT_REACHED]: {
    code: EligibilityReasonCode.DAILY_TRADE_LIMIT_REACHED,
    message: 'The daily trade limit has been reached.',
    retryable: false,
  },
  [EligibilityReasonCode.DAILY_VOLUME_LIMIT_EXCEEDED]: {
    code: EligibilityReasonCode.DAILY_VOLUME_LIMIT_EXCEEDED,
    message: 'The trade would exceed the daily volume limit.',
    retryable: false,
  },
  [EligibilityReasonCode.INSUFFICIENT_BALANCE]: {
    code: EligibilityReasonCode.INSUFFICIENT_BALANCE,
    message: 'Insufficient balance to execute this trade.',
    retryable: false,
  },
  [EligibilityReasonCode.SLIPPAGE_TOLERANCE_EXCEEDED]: {
    code: EligibilityReasonCode.SLIPPAGE_TOLERANCE_EXCEEDED,
    message: 'The slippage tolerance exceeds the allowed maximum.',
    retryable: false,
  },
  [EligibilityReasonCode.RISK_VALIDATION_FAILED]: {
    code: EligibilityReasonCode.RISK_VALIDATION_FAILED,
    message: 'The trade did not pass risk validation.',
    retryable: false,
  },
  [EligibilityReasonCode.COMPLIANCE_REJECTED]: {
    code: EligibilityReasonCode.COMPLIANCE_REJECTED,
    message: 'The trade is not permitted by compliance rules.',
    retryable: false,
  },
  [EligibilityReasonCode.VELOCITY_RISK_BLOCKED]: {
    code: EligibilityReasonCode.VELOCITY_RISK_BLOCKED,
    message: 'The trade was blocked by velocity risk checks.',
    retryable: true,
  },
  [EligibilityReasonCode.UNSUPPORTED_ASSET]: {
    code: EligibilityReasonCode.UNSUPPORTED_ASSET,
    message: 'The signal references an asset that is not supported.',
    retryable: false,
  },
  [EligibilityReasonCode.USER_POLICY_BLOCKED]: {
    code: EligibilityReasonCode.USER_POLICY_BLOCKED,
    message: 'The trade is not permitted by your account policy.',
    retryable: false,
  },
  [EligibilityReasonCode.EVALUATION_ERROR]: {
    code: EligibilityReasonCode.EVALUATION_ERROR,
    message: 'The signal eligibility could not be evaluated.',
    retryable: true,
  },
});

/** Allowlisted detail keys that may be shown to clients. */
const DISPLAY_DETAIL_KEYS = new Set(['asset', 'baseAsset', 'counterAsset', 'policy']);

/**
 * Builds the client-safe display context for a decision (#1514). Only the
 * first reason code is surfaced; internal inputs and exception text are
 * never copied into the response.
 */
export function toEligibilityDisplayContext(
  decision: Pick<EligibilityDecision, 'eligible' | 'reasonCodes' | 'inputs'>,
): EligibilityDisplayContext {
  const code = decision.eligible
    ? EligibilityReasonCode.ELIGIBLE
    : decision.reasonCodes[0] ?? EligibilityReasonCode.EVALUATION_ERROR;
  const def = ELIGIBILITY_REASON_CATALOG[code] ?? ELIGIBILITY_REASON_CATALOG[EligibilityReasonCode.EVALUATION_ERROR];
  const details: Record<string, string | number | boolean | null> = {};
  const signal = (decision.inputs?.signal ?? {}) as Record<string, unknown>;
  for (const key of DISPLAY_DETAIL_KEYS) {
    const value = signal[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      details[key] = value;
    }
  }
  return {
    code: def.code,
    message: def.message,
    retryable: def.retryable,
    ...(Object.keys(details).length ? { details } : {}),
  };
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
  [/unsupported asset|asset .*not supported|invalid asset/i, EligibilityReasonCode.UNSUPPORTED_ASSET],
  [/user policy|account policy|policy/i, EligibilityReasonCode.USER_POLICY_BLOCKED],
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
