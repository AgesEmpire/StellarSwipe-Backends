/**
 * Explicit, timezone-independent windows for provider performance snapshots
 * (#1620).
 *
 * Every boundary is computed with UTC accessors only, so the result does not
 * depend on the host's TZ setting. Windows are half-open: [start, end).
 *
 * - day:   00:00:00.000Z → next day 00:00:00.000Z
 * - week:  ISO week, Monday 00:00:00.000Z → next Monday 00:00:00.000Z
 * - month: 1st 00:00:00.000Z → 1st of next month 00:00:00.000Z
 */

export enum SnapshotWindowType {
  DAY = 'day',
  WEEK = 'week',
  MONTH = 'month',
}

export interface SnapshotWindow {
  type: SnapshotWindowType;
  start: Date;
  end: Date;
}

export class SnapshotWindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotWindowError';
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ISO-8601 date-time with an explicit `Z` or `±hh:mm` offset, or a bare
 * `YYYY-MM-DD` date (which ECMAScript parses as UTC midnight). A date-time
 * without an offset is rejected: JavaScript would read it in the host's
 * local time zone, making the boundary depend on where the server runs.
 */
const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;

export function isSnapshotWindowType(value: unknown): value is SnapshotWindowType {
  return Object.values(SnapshotWindowType).includes(value as SnapshotWindowType);
}

export function parseInstant(value: Date | string, field: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new SnapshotWindowError(`${field} is not a valid date`);
    }
    return new Date(value.getTime());
  }
  if (typeof value !== 'string') {
    throw new SnapshotWindowError(`${field} must be an ISO-8601 string or Date`);
  }
  const trimmed = value.trim();
  if (!ISO_DATE_ONLY.test(trimmed) && !ISO_DATE_TIME_WITH_OFFSET.test(trimmed)) {
    throw new SnapshotWindowError(
      `${field} must be ISO-8601 with an explicit UTC offset (e.g. 2026-01-01T00:00:00Z); got "${value}"`,
    );
  }
  const [year, month, day] = trimmed.slice(0, 10).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth) {
    throw new SnapshotWindowError(`${field} is not a valid calendar date: "${value}"`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new SnapshotWindowError(`${field} is not a valid date: "${value}"`);
  }
  return parsed;
}

/** The window of `type` that contains `instant`. */
export function windowContaining(type: SnapshotWindowType, instant: Date): SnapshotWindow {
  const t = instant.getTime();
  if (Number.isNaN(t)) {
    throw new SnapshotWindowError('instant is not a valid date');
  }
  const y = instant.getUTCFullYear();
  const m = instant.getUTCMonth();
  const d = instant.getUTCDate();

  switch (type) {
    case SnapshotWindowType.DAY: {
      const start = Date.UTC(y, m, d);
      return { type, start: new Date(start), end: new Date(start + DAY_MS) };
    }
    case SnapshotWindowType.WEEK: {
      // getUTCDay: Sunday=0 … Saturday=6; ISO weeks start on Monday.
      const daysSinceMonday = (instant.getUTCDay() + 6) % 7;
      const start = Date.UTC(y, m, d - daysSinceMonday);
      return { type, start: new Date(start), end: new Date(start + 7 * DAY_MS) };
    }
    case SnapshotWindowType.MONTH:
      return { type, start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m + 1, 1)) };
    default:
      throw new SnapshotWindowError(`Unsupported window type "${type as string}"`);
  }
}

/** The most recent window of `type` that has fully ended at `instant`. */
export function lastCompletedWindow(type: SnapshotWindowType, instant: Date): SnapshotWindow {
  const current = windowContaining(type, instant);
  return windowContaining(type, new Date(current.start.getTime() - 1));
}

/**
 * Validates that `start` is exactly a boundary of a `type` window and returns
 * that window. Rejects starts that fall inside a window (e.g. a local-midnight
 * timestamp that is not UTC midnight).
 */
export function resolveWindowFromStart(type: SnapshotWindowType, start: Date): SnapshotWindow {
  if (!isSnapshotWindowType(type)) {
    throw new SnapshotWindowError(`Unsupported window type "${type as string}"`);
  }
  const window = windowContaining(type, start);
  if (window.start.getTime() !== start.getTime()) {
    throw new SnapshotWindowError(
      `windowStart ${start.toISOString()} is not a ${type} boundary; ` +
        `the enclosing ${type} window starts at ${window.start.toISOString()}`,
    );
  }
  return window;
}
