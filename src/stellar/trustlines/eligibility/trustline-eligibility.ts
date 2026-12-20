/**
 * #1603 — Trustline eligibility for a proposed issued-asset trade.
 *
 * Pure evaluation of an account's trustline state (as returned by Horizon's
 * account endpoint) against a proposed trade. No I/O happens here; see
 * TrustlineEligibilityService for loading the account and mapping upstream
 * failures to `unknown`.
 *
 * Side semantics:
 *  - `buy`  — the account would RECEIVE the asset: needs an authorized
 *             trustline with room under its limit.
 *  - `sell` — the account would SEND the asset: needs an authorized
 *             trustline holding enough unencumbered balance.
 *  - omitted — only the trustline and its authorization are checked.
 *
 * All amounts are compared as integer stroops (7 decimal places), never as
 * floats.
 */

export type TrustlineEligibilityStatus = 'eligible' | 'ineligible' | 'unknown';
export type TradeSide = 'buy' | 'sell';

export enum TrustlineEligibilityReason {
  // eligible
  NATIVE_ASSET = 'NATIVE_ASSET',
  ISSUER_ACCOUNT = 'ISSUER_ACCOUNT',
  TRUSTLINE_AUTHORIZED = 'TRUSTLINE_AUTHORIZED',
  // ineligible
  ACCOUNT_NOT_FOUND = 'ACCOUNT_NOT_FOUND',
  TRUSTLINE_MISSING = 'TRUSTLINE_MISSING',
  TRUSTLINE_NOT_AUTHORIZED = 'TRUSTLINE_NOT_AUTHORIZED',
  TRUSTLINE_MAINTAIN_LIABILITIES_ONLY = 'TRUSTLINE_MAINTAIN_LIABILITIES_ONLY',
  TRUSTLINE_LIMIT_EXCEEDED = 'TRUSTLINE_LIMIT_EXCEEDED',
  INSUFFICIENT_ASSET_BALANCE = 'INSUFFICIENT_ASSET_BALANCE',
  // unknown
  UPSTREAM_UNAVAILABLE = 'UPSTREAM_UNAVAILABLE',
  UPSTREAM_ERROR = 'UPSTREAM_ERROR',
  AUTHORIZATION_STATE_UNKNOWN = 'AUTHORIZATION_STATE_UNKNOWN',
  BALANCE_STATE_UNKNOWN = 'BALANCE_STATE_UNKNOWN',
}

const OUTCOME_BY_REASON: Record<TrustlineEligibilityReason, TrustlineEligibilityStatus> = {
  [TrustlineEligibilityReason.NATIVE_ASSET]: 'eligible',
  [TrustlineEligibilityReason.ISSUER_ACCOUNT]: 'eligible',
  [TrustlineEligibilityReason.TRUSTLINE_AUTHORIZED]: 'eligible',
  [TrustlineEligibilityReason.ACCOUNT_NOT_FOUND]: 'ineligible',
  [TrustlineEligibilityReason.TRUSTLINE_MISSING]: 'ineligible',
  [TrustlineEligibilityReason.TRUSTLINE_NOT_AUTHORIZED]: 'ineligible',
  [TrustlineEligibilityReason.TRUSTLINE_MAINTAIN_LIABILITIES_ONLY]: 'ineligible',
  [TrustlineEligibilityReason.TRUSTLINE_LIMIT_EXCEEDED]: 'ineligible',
  [TrustlineEligibilityReason.INSUFFICIENT_ASSET_BALANCE]: 'ineligible',
  [TrustlineEligibilityReason.UPSTREAM_UNAVAILABLE]: 'unknown',
  [TrustlineEligibilityReason.UPSTREAM_ERROR]: 'unknown',
  [TrustlineEligibilityReason.AUTHORIZATION_STATE_UNKNOWN]: 'unknown',
  [TrustlineEligibilityReason.BALANCE_STATE_UNKNOWN]: 'unknown',
};

const REASON_MESSAGES: Record<TrustlineEligibilityReason, string> = {
  [TrustlineEligibilityReason.NATIVE_ASSET]: 'XLM does not require a trustline.',
  [TrustlineEligibilityReason.ISSUER_ACCOUNT]: 'The account is the asset issuer and needs no trustline.',
  [TrustlineEligibilityReason.TRUSTLINE_AUTHORIZED]: 'The account holds an authorized trustline for the asset.',
  [TrustlineEligibilityReason.ACCOUNT_NOT_FOUND]: 'The account does not exist on the network.',
  [TrustlineEligibilityReason.TRUSTLINE_MISSING]: 'The account has no trustline for the asset.',
  [TrustlineEligibilityReason.TRUSTLINE_NOT_AUTHORIZED]: 'The issuer has not authorized this trustline.',
  [TrustlineEligibilityReason.TRUSTLINE_MAINTAIN_LIABILITIES_ONLY]:
    'The trustline is only authorized to maintain existing offers, not to trade.',
  [TrustlineEligibilityReason.TRUSTLINE_LIMIT_EXCEEDED]:
    'Receiving this amount would exceed the trustline limit.',
  [TrustlineEligibilityReason.INSUFFICIENT_ASSET_BALANCE]:
    'The trustline balance available to send is below the requested amount.',
  [TrustlineEligibilityReason.UPSTREAM_UNAVAILABLE]:
    'Account state could not be loaded because the Stellar network is unavailable.',
  [TrustlineEligibilityReason.UPSTREAM_ERROR]: 'Account state could not be loaded.',
  [TrustlineEligibilityReason.AUTHORIZATION_STATE_UNKNOWN]:
    'The trustline authorization state was not reported.',
  [TrustlineEligibilityReason.BALANCE_STATE_UNKNOWN]:
    'The trustline balance or limit could not be read.',
};

export interface TrustlineEligibilityReasonEntry {
  code: TrustlineEligibilityReason;
  message: string;
}

export function reasonEntry(code: TrustlineEligibilityReason): TrustlineEligibilityReasonEntry {
  return { code, message: REASON_MESSAGES[code] };
}

export interface ProposedAsset {
  /** Asset code; `XLM` with no issuer means the native asset. */
  code: string;
  issuer?: string | null;
}

export interface TrustlineEligibilityInput {
  accountId: string;
  asset: ProposedAsset;
  side?: TradeSide;
  /** Decimal string with at most 7 fractional digits. */
  amount?: string;
}

/** Horizon balance line, narrowed to the fields used here. */
export interface HorizonBalanceLine {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance?: string;
  limit?: string;
  buying_liabilities?: string;
  selling_liabilities?: string;
  is_authorized?: boolean;
  is_authorized_to_maintain_liabilities?: boolean;
  is_clawback_enabled?: boolean;
}

export interface AccountTrustlineState {
  balances: HorizonBalanceLine[];
}

export interface TrustlineContext {
  trustlinePresent: boolean;
  authorized: boolean | null;
  authorizedToMaintainLiabilities: boolean | null;
  clawbackEnabled: boolean | null;
  balance: string | null;
  limit: string | null;
  buyingLiabilities: string | null;
  sellingLiabilities: string | null;
  /** limit − balance − buying liabilities (what the account can still receive). */
  availableToReceive: string | null;
  /** balance − selling liabilities (what the account can still send). */
  availableToSend: string | null;
}

export interface TrustlineEligibilityEvaluation {
  status: TrustlineEligibilityStatus;
  reasons: TrustlineEligibilityReasonEntry[];
  context: TrustlineContext | null;
}

const STROOPS_PER_UNIT = 10_000_000n;
const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

export function isValidStellarAmount(value: string): boolean {
  return AMOUNT_PATTERN.test(value);
}

/** Parses a non-negative decimal amount into stroops; undefined if malformed. */
export function toStroops(value: string | undefined | null): bigint | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  if (!AMOUNT_PATTERN.test(trimmed)) return undefined;
  const [whole, fraction = ''] = trimmed.split('.');
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, '0'));
}

export function fromStroops(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_UNIT;
  const fraction = (abs % STROOPS_PER_UNIT).toString().padStart(7, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

export function isNativeAsset(asset: ProposedAsset): boolean {
  return asset.code.toUpperCase() === 'XLM' && !asset.issuer;
}

/** Combines reasons into one status: any ineligible wins, then any unknown. */
export function statusFromReasons(reasons: TrustlineEligibilityReasonEntry[]): TrustlineEligibilityStatus {
  const outcomes = reasons.map((r) => OUTCOME_BY_REASON[r.code]);
  if (outcomes.includes('ineligible')) return 'ineligible';
  if (outcomes.includes('unknown') || outcomes.length === 0) return 'unknown';
  return 'eligible';
}

export function evaluationFor(
  codes: TrustlineEligibilityReason[],
  context: TrustlineContext | null = null,
): TrustlineEligibilityEvaluation {
  const reasons = codes.map(reasonEntry);
  return { status: statusFromReasons(reasons), reasons, context };
}

function findTrustline(state: AccountTrustlineState, asset: ProposedAsset): HorizonBalanceLine | undefined {
  return (state.balances ?? []).find(
    (line) =>
      (line.asset_type === 'credit_alphanum4' || line.asset_type === 'credit_alphanum12') &&
      line.asset_code === asset.code &&
      line.asset_issuer === asset.issuer,
  );
}

const boolOrNull = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

function buildContext(line: HorizonBalanceLine): {
  context: TrustlineContext;
  receivable?: bigint;
  sendable?: bigint;
} {
  const balance = toStroops(line.balance);
  const limit = toStroops(line.limit);
  const buying = toStroops(line.buying_liabilities ?? '0');
  const selling = toStroops(line.selling_liabilities ?? '0');

  const receivable =
    limit !== undefined && balance !== undefined && buying !== undefined ? limit - balance - buying : undefined;
  const sendable = balance !== undefined && selling !== undefined ? balance - selling : undefined;
  const clamp = (v: bigint | undefined) => (v === undefined ? null : fromStroops(v < 0n ? 0n : v));

  return {
    receivable,
    sendable,
    context: {
      trustlinePresent: true,
      authorized: boolOrNull(line.is_authorized),
      authorizedToMaintainLiabilities: boolOrNull(line.is_authorized_to_maintain_liabilities),
      clawbackEnabled: boolOrNull(line.is_clawback_enabled),
      balance: balance === undefined ? null : fromStroops(balance),
      limit: limit === undefined ? null : fromStroops(limit),
      buyingLiabilities: buying === undefined ? null : fromStroops(buying),
      sellingLiabilities: selling === undefined ? null : fromStroops(selling),
      availableToReceive: clamp(receivable),
      availableToSend: clamp(sendable),
    },
  };
}

const MISSING_CONTEXT: TrustlineContext = {
  trustlinePresent: false,
  authorized: null,
  authorizedToMaintainLiabilities: null,
  clawbackEnabled: null,
  balance: null,
  limit: null,
  buyingLiabilities: null,
  sellingLiabilities: null,
  availableToReceive: null,
  availableToSend: null,
};

/** Evaluates eligibility from a successfully loaded account. */
export function evaluateTrustlineEligibility(
  input: TrustlineEligibilityInput,
  state: AccountTrustlineState,
): TrustlineEligibilityEvaluation {
  if (isNativeAsset(input.asset)) {
    return evaluationFor([TrustlineEligibilityReason.NATIVE_ASSET]);
  }
  if (input.asset.issuer && input.asset.issuer === input.accountId) {
    return evaluationFor([TrustlineEligibilityReason.ISSUER_ACCOUNT]);
  }

  const line = findTrustline(state, input.asset);
  if (!line) {
    return evaluationFor([TrustlineEligibilityReason.TRUSTLINE_MISSING], { ...MISSING_CONTEXT });
  }

  const { context, receivable, sendable } = buildContext(line);
  const codes: TrustlineEligibilityReason[] = [];

  if (context.authorized === null) {
    codes.push(TrustlineEligibilityReason.AUTHORIZATION_STATE_UNKNOWN);
  } else if (!context.authorized) {
    codes.push(
      context.authorizedToMaintainLiabilities
        ? TrustlineEligibilityReason.TRUSTLINE_MAINTAIN_LIABILITIES_ONLY
        : TrustlineEligibilityReason.TRUSTLINE_NOT_AUTHORIZED,
    );
  }

  const amount = toStroops(input.amount);
  if (input.side === 'buy') {
    if (receivable === undefined) {
      codes.push(TrustlineEligibilityReason.BALANCE_STATE_UNKNOWN);
    } else if (amount !== undefined ? amount > receivable : receivable <= 0n) {
      codes.push(TrustlineEligibilityReason.TRUSTLINE_LIMIT_EXCEEDED);
    }
  } else if (input.side === 'sell') {
    if (sendable === undefined) {
      codes.push(TrustlineEligibilityReason.BALANCE_STATE_UNKNOWN);
    } else if (amount !== undefined ? amount > sendable : sendable <= 0n) {
      codes.push(TrustlineEligibilityReason.INSUFFICIENT_ASSET_BALANCE);
    }
  }

  if (codes.length === 0) codes.push(TrustlineEligibilityReason.TRUSTLINE_AUTHORIZED);
  return evaluationFor(codes, context);
}
