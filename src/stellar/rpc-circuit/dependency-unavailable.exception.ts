import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';

/** Stable machine-readable code returned whenever a Stellar RPC circuit is open. */
export const DEPENDENCY_UNAVAILABLE_CODE = 'DEPENDENCY_UNAVAILABLE';

export interface DependencyUnavailableBody {
  statusCode: HttpStatus.SERVICE_UNAVAILABLE;
  error: 'Service Unavailable';
  code: typeof DEPENDENCY_UNAVAILABLE_CODE;
  /** Upstream that is unavailable, e.g. `horizon` or `soroban-rpc`. */
  dependency: string;
  /** Circuit that rejected the call, e.g. `stellar-horizon-read`. */
  circuit: string;
  message: string;
  /** Seconds until the circuit next lets a probe through (always >= 1). */
  retryAfterSeconds: number;
}

/**
 * #1606 — Raised instead of calling a Stellar dependency whose circuit is
 * open. The response body is a fixed contract (see DependencyUnavailableBody)
 * so API clients and workers can branch on `code` instead of message text.
 * It never carries upstream error details.
 */
export class DependencyUnavailableException extends ServiceUnavailableException {
  readonly code = DEPENDENCY_UNAVAILABLE_CODE;

  constructor(
    readonly dependency: string,
    readonly circuit: string,
    readonly retryAfterSeconds: number,
  ) {
    const body: DependencyUnavailableBody = {
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      error: 'Service Unavailable',
      code: DEPENDENCY_UNAVAILABLE_CODE,
      dependency,
      circuit,
      message: `${dependency} is temporarily unavailable. Please retry later.`,
      retryAfterSeconds,
    };
    super(body);
    this.name = 'DependencyUnavailableException';
  }

  static retryAfterSecondsFromMs(ms: number): number {
    return Math.max(1, Math.ceil(ms / 1000));
  }
}

export function isDependencyUnavailable(error: unknown): error is DependencyUnavailableException {
  return error instanceof DependencyUnavailableException;
}
