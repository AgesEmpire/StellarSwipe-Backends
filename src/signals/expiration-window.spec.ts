import {
  isSignalActionable,
  isSignalExpired,
  isWithinGracePeriod,
  parseUtcInstant,
} from './expiration-window';

describe('expiration-window UTC helpers (#1598)', () => {
  const expiry = '2026-01-01T00:00:00.000Z';

  it('parses Date objects, numbers, and UTC ISO strings', () => {
    expect(parseUtcInstant(new Date(expiry))?.toISOString()).toBe(expiry);
    expect(parseUtcInstant(Date.parse(expiry))?.toISOString()).toBe(expiry);
    expect(parseUtcInstant('2026-01-01T01:00:00+01:00')?.toISOString()).toBe(expiry);
    expect(parseUtcInstant('2026-01-01')?.toISOString()).toBe(expiry);
  });

  it('treats naive datetime strings as UTC rather than server local time', () => {
    expect(parseUtcInstant('2026-01-01T00:00:00')?.toISOString()).toBe(expiry);
    expect(parseUtcInstant('2026-01-01 00:00:00')?.toISOString()).toBe(expiry);
    expect(parseUtcInstant('2026-01-01T00:00')?.toISOString()).toBe(expiry);
  });

  it('returns null for empty or invalid timestamps', () => {
    expect(parseUtcInstant(undefined)).toBeNull();
    expect(parseUtcInstant(null)).toBeNull();
    expect(parseUtcInstant('')).toBeNull();
    expect(parseUtcInstant('not-a-date')).toBeNull();
    expect(parseUtcInstant(new Date('invalid'))).toBeNull();
    expect(parseUtcInstant(Number.NaN)).toBeNull();
  });

  it('is valid one millisecond before expiry and expired exactly at the boundary', () => {
    const justBefore = new Date('2025-12-31T23:59:59.999Z');
    expect(isSignalExpired(expiry, justBefore)).toBe(false);
    expect(isSignalExpired(expiry, new Date(expiry))).toBe(true);
    expect(isSignalExpired(expiry, new Date('2026-01-01T00:00:00.001Z'))).toBe(true);
  });

  it('compares naive expiry strings in UTC at the same boundary', () => {
    expect(isSignalExpired('2026-01-01T00:00:00', '2025-12-31T23:59:59.999Z')).toBe(false);
    expect(isSignalExpired('2026-01-01T00:00:00', '2026-01-01T00:00:00Z')).toBe(true);
  });

  it('fails closed for invalid expiry or clock values', () => {
    expect(isSignalExpired('bad-date', new Date(expiry))).toBe(true);
    expect(isSignalExpired(expiry, 'bad-clock')).toBe(true);
  });

  it('keeps grace periods active until, but not including, the grace end', () => {
    const graceEnd = '2026-01-01T00:30:00.000Z';
    expect(isWithinGracePeriod(graceEnd, new Date('2026-01-01T00:29:59.999Z'))).toBe(true);
    expect(isWithinGracePeriod(graceEnd, new Date(graceEnd))).toBe(false);
    expect(isWithinGracePeriod(null, new Date('2026-01-01T00:10:00.000Z'))).toBe(false);
    expect(isWithinGracePeriod('bad-date', new Date('2026-01-01T00:10:00.000Z'))).toBe(false);
  });

  it('marks signals actionable only when active and before expiry', () => {
    expect(isSignalActionable({ status: 'active', expiresAt: expiry }, '2025-12-31T23:59:59Z')).toBe(true);
    expect(isSignalActionable({ status: 'ACTIVE', expiresAt: expiry }, '2025-12-31T23:59:59Z')).toBe(true);
    expect(isSignalActionable({ status: 'active', expiresAt: expiry }, expiry)).toBe(false);
    expect(isSignalActionable({ status: 'closed', expiresAt: expiry }, '2025-12-31T23:59:59Z')).toBe(false);
    expect(isSignalActionable({ status: 'active', expiresAt: 'bad-date' }, '2025-12-31T23:59:59Z')).toBe(false);
  });
});
