/**
 * UTC-safe helpers for signal validity windows (#1598).
 *
 * Instants are always evaluated as absolute UTC timestamps so a server
 * timezone or a naive database string cannot shift the expiry boundary.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const NAIVE_DATETIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/;

export type InstantInput = Date | string | number | null | undefined;

/**
 * Parse an expiry timestamp as a UTC instant. Date-only strings and naive
 * ISO datetimes are interpreted as UTC, matching PostgreSQL `timestamptz`
 * values serialized without an offset. Returns null for invalid input.
 */
export function parseUtcInstant(value: InstantInput): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? new Date(value.getTime()) : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Date(value) : null;
  }
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (DATE_ONLY.test(trimmed)) {
    normalized = `${trimmed}T00:00:00.000Z`;
  } else if (NAIVE_DATETIME.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}Z`;
  }

  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/**
 * True when `now` is at or after `expiresAt`. Invalid timestamps fail
 * closed (treated as expired) so a corrupt row cannot stay actionable.
 */
export function isSignalExpired(
  expiresAt: InstantInput,
  now: InstantInput = new Date(),
): boolean {
  const expiry = parseUtcInstant(expiresAt);
  const reference = parseUtcInstant(now);
  if (!expiry || !reference) return true;
  return reference.getTime() >= expiry.getTime();
}

/**
 * Grace periods keep an already-expired signal open until (but not
 * including) `gracePeriodEndsAt`.
 */
export function isWithinGracePeriod(
  gracePeriodEndsAt: InstantInput,
  now: InstantInput = new Date(),
): boolean {
  const grace = parseUtcInstant(gracePeriodEndsAt);
  const reference = parseUtcInstant(now);
  if (!grace || !reference) return false;
  return reference.getTime() < grace.getTime();
}

export function isSignalActionable(
  signal: { status?: string | null; expiresAt: InstantInput },
  now: InstantInput = new Date(),
): boolean {
  if ((signal.status ?? '').trim().toLowerCase() !== 'active') return false;
  return !isSignalExpired(signal.expiresAt, now);
}
