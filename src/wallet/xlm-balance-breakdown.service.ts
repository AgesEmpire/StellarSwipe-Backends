import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Horizon, NotFoundError } from '@stellar/stellar-sdk';
import { XlmBalanceBreakdownDto } from './dto/xlm-balance-breakdown.dto';

/** Injection token for the Horizon client the breakdown reads from. */
export const WALLET_HORIZON_SERVER = Symbol('WALLET_HORIZON_SERVER');

/** The slice of the Horizon client this service needs (keeps tests honest). */
export type HorizonBalanceSource = Pick<Horizon.Server, 'loadAccount' | 'ledgers'>;

const STROOPS_PER_XLM = 10_000_000n;
/** The account entry itself always counts as two base reserves. */
const ACCOUNT_BASE_ENTRIES = 2;

/**
 * #1601 — Splits an account's native balance into current, reserved and
 * spendable XLM.
 *
 * Reserves come from the network, not a hard-coded constant: the base reserve
 * is read from the latest closed ledger and multiplied by the account's
 * reserve entries (2 + subentries + sponsoring - sponsored). XLM locked by
 * open sell offers (selling liabilities) is also unspendable.
 *
 * All arithmetic is done in integer stroops so amounts are exact to the
 * 7-decimal precision Stellar uses.
 *
 * If Horizon cannot be reached, the call fails with 503 rather than returning
 * partial or guessed numbers. A wrong "spendable" figure can lead to failed
 * or under-reserved transactions.
 */
@Injectable()
export class XlmBalanceBreakdownService {
  private readonly logger = new Logger(XlmBalanceBreakdownService.name);

  constructor(
    @Inject(WALLET_HORIZON_SERVER) private readonly horizon: HorizonBalanceSource,
  ) {}

  async getBreakdown(accountId: string): Promise<XlmBalanceBreakdownDto> {
    const [account, ledger] = await Promise.all([
      this.loadAccount(accountId),
      this.loadLatestLedger(),
    ]);

    const native = account.balances.find((b) => b.asset_type === 'native') as
      | Horizon.HorizonApi.BalanceLineNative
      | undefined;

    const subentryCount = toCount(account.subentry_count);
    const numSponsoring = toCount(account.num_sponsoring);
    const numSponsored = toCount(account.num_sponsored);
    const reserveEntries = Math.max(
      0,
      ACCOUNT_BASE_ENTRIES + subentryCount + numSponsoring - numSponsored,
    );

    const baseReserve = BigInt(ledger.base_reserve_in_stroops);
    const current = toStroops(native?.balance ?? '0');
    const sellingLiabilities = toStroops(native?.selling_liabilities ?? '0');
    const minimumBalance = BigInt(reserveEntries) * baseReserve;
    const required = minimumBalance + sellingLiabilities;

    const reserved = required < current ? required : current;
    const spendable = current - reserved;
    const shortfall = required > current ? required - current : 0n;
    const asOf = new Date().toISOString();
    const settledAmount = fromStroops(current);
    const reservedAmount = fromStroops(reserved);
    const availableAmount = fromStroops(spendable);

    return {
      accountId,
      asset: 'XLM',
      currentBalance: settledAmount,
      reservedBalance: reservedAmount,
      spendableBalance: availableAmount,
      settled: { amount: settledAmount, asset: 'XLM', assetIssuer: null, asOf },
      reserved: { amount: reservedAmount, asset: 'XLM', assetIssuer: null, asOf },
      available: { amount: availableAmount, asset: 'XLM', assetIssuer: null, asOf },
      reserveShortfall: fromStroops(shortfall),
      reserve: {
        baseReserve: fromStroops(baseReserve),
        subentryCount,
        numSponsoring,
        numSponsored,
        reserveEntries,
        minimumBalance: fromStroops(minimumBalance),
        sellingLiabilities: fromStroops(sellingLiabilities),
      },
      ledgerSequence: ledger.sequence,
      ledgerClosedAt: ledger.closed_at,
      calculatedAt: new Date().toISOString(),
    };
  }

  private async loadAccount(accountId: string): Promise<Horizon.AccountResponse> {
    try {
      return await this.horizon.loadAccount(accountId);
    } catch (error) {
      if (isNotFound(error)) {
        throw new NotFoundException(
          'Account does not exist on the Stellar network. It must be funded before it has a balance.',
        );
      }
      this.logger.warn(`Horizon account lookup failed for ${accountId}: ${describe(error)}`);
      throw new ServiceUnavailableException(
        'Unable to load the account from Horizon. Balance breakdown is temporarily unavailable.',
      );
    }
  }

  private async loadLatestLedger(): Promise<Horizon.ServerApi.LedgerRecord> {
    let ledger: Horizon.ServerApi.LedgerRecord | undefined;
    try {
      const page = await this.horizon.ledgers().order('desc').limit(1).call();
      ledger = page.records[0];
    } catch (error) {
      this.logger.warn(`Horizon latest-ledger lookup failed: ${describe(error)}`);
      throw new ServiceUnavailableException(
        'Unable to read the network base reserve from Horizon. Balance breakdown is temporarily unavailable.',
      );
    }

    if (!ledger || !Number.isSafeInteger(Number(ledger.base_reserve_in_stroops))) {
      throw new ServiceUnavailableException(
        'Horizon returned no usable base reserve. Balance breakdown is temporarily unavailable.',
      );
    }
    return ledger;
  }
}

function isNotFound(error: unknown): boolean {
  if (error instanceof NotFoundError) return true;
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toCount(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** Parses a Horizon amount ("12.3456789") into integer stroops. */
export function toStroops(amount: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!match) {
    throw new ServiceUnavailableException(`Horizon returned a malformed amount: "${amount}"`);
  }
  const [, sign, whole, fraction = ''] = match;
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0'));
  return sign === '-' ? -stroops : stroops;
}

/** Formats integer stroops as a 7-decimal XLM amount, the format Horizon uses. */
export function fromStroops(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const fraction = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}
