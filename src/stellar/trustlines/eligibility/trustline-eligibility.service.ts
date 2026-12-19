import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { StellarProviderService } from '../../services/stellar-provider.service';
import { isDependencyUnavailable } from '../../rpc-circuit/dependency-unavailable.exception';
import {
  AccountTrustlineState,
  TradeSide,
  TrustlineContext,
  TrustlineEligibilityReason,
  TrustlineEligibilityReasonEntry,
  TrustlineEligibilityStatus,
  evaluateTrustlineEligibility,
  evaluationFor,
  isNativeAsset,
  isValidStellarAmount,
} from './trustline-eligibility';

export interface TrustlineEligibilityRequest {
  accountId: string;
  assetCode: string;
  assetIssuer?: string | null;
  side?: TradeSide;
  amount?: string;
}

export interface TrustlineEligibilityResult {
  status: TrustlineEligibilityStatus;
  reasons: TrustlineEligibilityReasonEntry[];
  accountId: string;
  asset: { code: string; issuer: string | null; native: boolean };
  side: TradeSide | null;
  amount: string | null;
  /** Authorization and balance-limit context; null when the trustline state is not known. */
  context: TrustlineContext | null;
  /** Seconds to wait before retrying, set only when the network is unavailable. */
  retryAfterSeconds: number | null;
  checkedAt: string;
}

function httpStatusOf(error: unknown): number | undefined {
  const err = error as { response?: { status?: unknown }; status?: unknown } | null;
  const status = err?.response?.status ?? err?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * #1603 — Answers "can this account transact in this issued asset?" from
 * live trustline state.
 *
 *  - eligible / ineligible come from the account's trustline (see
 *    evaluateTrustlineEligibility), with authorization and limit context.
 *  - A missing account is `ineligible` (ACCOUNT_NOT_FOUND).
 *  - Any other failure to read the account — an open circuit, a timeout,
 *    a 5xx — is `unknown`, never `ineligible`, so callers can retry instead
 *    of telling a user they lack a trustline they may well have.
 */
@Injectable()
export class TrustlineEligibilityService {
  private readonly logger = new Logger(TrustlineEligibilityService.name);

  constructor(private readonly accounts: StellarProviderService) {}

  async check(request: TrustlineEligibilityRequest, now = new Date()): Promise<TrustlineEligibilityResult> {
    const asset = { code: request.assetCode, issuer: request.assetIssuer ?? null };
    const native = isNativeAsset(asset);
    if (!native && !asset.issuer) {
      throw new BadRequestException('assetIssuer is required for issued assets');
    }
    if (request.amount !== undefined && !isValidStellarAmount(request.amount)) {
      throw new BadRequestException('amount must be a decimal with at most 7 fractional digits');
    }

    const base = {
      accountId: request.accountId,
      asset: { ...asset, native },
      side: request.side ?? null,
      amount: request.amount ?? null,
      checkedAt: now.toISOString(),
    };

    if (native) {
      return { ...base, ...evaluationFor([TrustlineEligibilityReason.NATIVE_ASSET]), retryAfterSeconds: null };
    }

    let state: AccountTrustlineState;
    try {
      const account = await this.accounts.loadAccount(request.accountId);
      state = account as unknown as AccountTrustlineState;
    } catch (error) {
      return { ...base, ...this.fromLoadFailure(error, request.accountId) };
    }

    const evaluation = evaluateTrustlineEligibility(
      { accountId: request.accountId, asset, side: request.side, amount: request.amount },
      state ?? { balances: [] },
    );
    return { ...base, ...evaluation, retryAfterSeconds: null };
  }

  private fromLoadFailure(
    error: unknown,
    accountId: string,
  ): Pick<TrustlineEligibilityResult, 'status' | 'reasons' | 'context' | 'retryAfterSeconds'> {
    if (isDependencyUnavailable(error)) {
      return {
        ...evaluationFor([TrustlineEligibilityReason.UPSTREAM_UNAVAILABLE]),
        retryAfterSeconds: error.retryAfterSeconds,
      };
    }

    const status = httpStatusOf(error);
    if (status === 404) {
      return { ...evaluationFor([TrustlineEligibilityReason.ACCOUNT_NOT_FOUND]), retryAfterSeconds: null };
    }

    // Log only the status: upstream messages can echo URLs or request data.
    this.logger.warn(
      `Trustline eligibility: account lookup failed for ${accountId} (status=${status ?? 'none'})`,
    );
    return { ...evaluationFor([TrustlineEligibilityReason.UPSTREAM_ERROR]), retryAfterSeconds: null };
  }
}
