import {
  TradeExecutionFailedException,
  TradeFailureCode,
} from '../errors/trade-failure-codes';
import { parseUtcInstant } from '../../signals/expiration-window';

/**
 * Typed rejection for attempts to execute or place an order against a signal
 * whose validity window has ended (#1598).
 */
export class SignalExpiredException extends TradeExecutionFailedException {
  readonly signalId: string;
  readonly expiresAt: string | null;
  readonly checkedAt: string;

  constructor(
    signalId: string,
    expiresAt: Date | string | number | null | undefined,
    checkedAt: Date = new Date(),
  ) {
    const parsedExpiry = parseUtcInstant(expiresAt);
    const parsedCheckedAt = parseUtcInstant(checkedAt) ?? new Date();
    const expiryIso = parsedExpiry ? parsedExpiry.toISOString() : null;
    super(TradeFailureCode.SIGNAL_EXPIRED, undefined, {
      signalId,
      expiresAt: expiryIso,
      checkedAt: parsedCheckedAt.toISOString(),
    });
    this.signalId = signalId;
    this.expiresAt = expiryIso;
    this.checkedAt = parsedCheckedAt.toISOString();
  }
}
