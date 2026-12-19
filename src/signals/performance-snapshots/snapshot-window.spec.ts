import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
import {
  lastCompletedWindow,
  parseInstant,
  resolveWindowFromStart,
  SnapshotWindowError,
  SnapshotWindowType,
  windowContaining,
} from './snapshot-window';

const ZONES = [
  'UTC',
  'America/New_York',
  'America/St_Johns', // UTC-03:30 / -02:30
  'Europe/London',
  'Asia/Kolkata', // UTC+05:30
  'Australia/Lord_Howe', // 30-minute DST shift
  'Pacific/Kiritimati', // UTC+14
  'Pacific/Pago_Pago', // UTC-11
];

/*
 * Jest sandboxes process.env, so assigning process.env.TZ inside a test never
 * reaches the V8 runtime. To prove boundaries do not depend on the host time
 * zone, the (dependency-free) window module is transpiled and evaluated in a
 * child Node process started with a real TZ environment variable.
 */
const MODULE_JS = ts.transpileModule(readFileSync(join(__dirname, 'snapshot-window.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function runInZone<T>(tz: string, body: string): T {
  const program = [
    'const m = { exports: {} };',
    `(function (module, exports) { ${MODULE_JS}\n })(m, m.exports);`,
    `const out = (function (w) { ${body} })(m.exports);`,
    'process.stdout.write(JSON.stringify(out));',
  ].join('\n');
  const output = execFileSync(process.execPath, ['-e', program], {
    env: { PATH: process.env.PATH ?? '', TZ: tz },
  });
  return JSON.parse(output.toString());
}

const iso = (w: { start: Date; end: Date }) => [w.start.toISOString(), w.end.toISOString()];

describe('snapshot windows (#1620)', () => {
  it('sanity: each child process really runs in its own time zone', () => {
    const offsets = ZONES.map((tz) =>
      runInZone<number>(tz, 'return new Date("2026-07-01T03:00:00Z").getTimezoneOffset();'),
    );
    expect(new Set(offsets).size).toBe(ZONES.length);
  });

  describe.each([
    // instant, day, week, month
    [
      '2026-03-08T07:30:00Z', // US DST starts this day
      ['2026-03-08T00:00:00.000Z', '2026-03-09T00:00:00.000Z'],
      ['2026-03-02T00:00:00.000Z', '2026-03-09T00:00:00.000Z'],
      ['2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'],
    ],
    [
      '2026-01-01T00:00:00Z', // a Thursday; ISO week began in December
      ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'],
      ['2025-12-29T00:00:00.000Z', '2026-01-05T00:00:00.000Z'],
      ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'],
    ],
    [
      '2026-12-31T23:59:59.999Z',
      ['2026-12-31T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
      ['2026-12-28T00:00:00.000Z', '2027-01-04T00:00:00.000Z'],
      ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
    ],
    [
      '2028-02-29T12:00:00Z', // leap day, a Tuesday
      ['2028-02-29T00:00:00.000Z', '2028-03-01T00:00:00.000Z'],
      ['2028-02-28T00:00:00.000Z', '2028-03-06T00:00:00.000Z'],
      ['2028-02-01T00:00:00.000Z', '2028-03-01T00:00:00.000Z'],
    ],
    [
      '2026-11-01T06:30:00Z', // a Sunday, US DST ends; still in the Monday-started week
      ['2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z'],
      ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'],
      ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ],
  ])('instant %s', (instant, day, week, month) => {
    it('computes the expected UTC boundaries in this process', () => {
      const at = new Date(instant);
      expect(iso(windowContaining(SnapshotWindowType.DAY, at))).toEqual(day);
      expect(iso(windowContaining(SnapshotWindowType.WEEK, at))).toEqual(week);
      expect(iso(windowContaining(SnapshotWindowType.MONTH, at))).toEqual(month);
    });

    it.each(ZONES)('has identical UTC boundaries when the host TZ is %s', (tz) => {
      const result = runInZone<string[][]>(
        tz,
        `const at = new Date(${JSON.stringify(instant)});
         return ['day', 'week', 'month'].map((t) => {
           const win = w.windowContaining(t, at);
           return [win.start.toISOString(), win.end.toISOString()];
         });`,
      );
      expect(result).toEqual([day, week, month]);
    });
  });

  it.each(ZONES)('day windows are exactly 24h across DST transitions (host TZ %s)', (tz) => {
    const lengths = runInZone<number[]>(
      tz,
      `return ['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01', '2026-04-05'].map((d) => {
         const win = w.windowContaining('day', new Date(d + 'T12:00:00Z'));
         return win.end.getTime() - win.start.getTime();
       });`,
    );
    expect(lengths).toEqual(Array(5).fill(86_400_000));
  });

  it.each(ZONES)('parses offsets and bare dates the same way (host TZ %s)', (tz) => {
    const result = runInZone<string[]>(
      tz,
      `const win = w.windowContaining('day', w.parseInstant('2026-03-08T23:30:00-04:00', 'asOf'));
       return [win.start.toISOString(), w.parseInstant('2026-03-08', 'windowStart').toISOString()];`,
    );
    // 23:30 in New York on 8 March is 03:30Z on 9 March.
    expect(result).toEqual(['2026-03-09T00:00:00.000Z', '2026-03-08T00:00:00.000Z']);
  });

  it.each(ZONES.filter((tz) => tz !== 'UTC' && tz !== 'Europe/London'))(
    'rejects a host-local midnight as a day start (host TZ %s)',
    (tz) => {
      const message = runInZone<string>(
        tz,
        `try { w.resolveWindowFromStart('day', new Date(2026, 2, 8)); return 'accepted'; }
         catch (e) { return e.name + ': ' + e.message; }`,
      );
      expect(message).toMatch(/^SnapshotWindowError: windowStart .* is not a day boundary/);
    },
  );

  describe('lastCompletedWindow', () => {
    it('returns the window before the one containing the instant', () => {
      const at = new Date('2026-03-01T00:00:00Z'); // exactly a boundary
      expect(iso(lastCompletedWindow(SnapshotWindowType.DAY, at))).toEqual([
        '2026-02-28T00:00:00.000Z',
        '2026-03-01T00:00:00.000Z',
      ]);
      expect(iso(lastCompletedWindow(SnapshotWindowType.MONTH, at))).toEqual([
        '2026-02-01T00:00:00.000Z',
        '2026-03-01T00:00:00.000Z',
      ]);
      expect(iso(lastCompletedWindow(SnapshotWindowType.WEEK, at))).toEqual([
        '2026-02-16T00:00:00.000Z',
        '2026-02-23T00:00:00.000Z',
      ]);
    });
  });

  describe('resolveWindowFromStart', () => {
    it('accepts exact UTC boundaries', () => {
      expect(
        iso(resolveWindowFromStart(SnapshotWindowType.WEEK, new Date('2026-03-02T00:00:00Z'))),
      ).toEqual(['2026-03-02T00:00:00.000Z', '2026-03-09T00:00:00.000Z']);
    });

    it.each([
      [SnapshotWindowType.DAY, '2026-03-08T05:00:00Z'], // New York local midnight
      [SnapshotWindowType.DAY, '2026-03-08T00:00:00.001Z'],
      [SnapshotWindowType.WEEK, '2026-03-03T00:00:00Z'], // a Tuesday
      [SnapshotWindowType.MONTH, '2026-03-02T00:00:00Z'],
    ])('rejects a %s start that is not a boundary: %s', (type, start) => {
      expect(() => resolveWindowFromStart(type, new Date(start))).toThrow(SnapshotWindowError);
    });

    it('names the enclosing boundary when rejecting an IST midnight', () => {
      const istMidnight = new Date('2026-03-08T00:00:00+05:30'); // 2026-03-07T18:30:00Z
      expect(() => resolveWindowFromStart(SnapshotWindowType.DAY, istMidnight)).toThrow(
        /not a day boundary.*2026-03-07T00:00:00.000Z/,
      );
    });

    it('rejects unknown window types', () => {
      expect(() => resolveWindowFromStart('year' as any, new Date())).toThrow('Unsupported');
    });
  });

  describe('parseInstant', () => {
    it('rejects date-times without an explicit offset', () => {
      expect(() => parseInstant('2026-03-08T00:00:00', 'windowStart')).toThrow(
        /explicit UTC offset/,
      );
    });

    it('parses bare dates as UTC midnight', () => {
      expect(parseInstant('2026-03-08', 'windowStart').toISOString()).toBe(
        '2026-03-08T00:00:00.000Z',
      );
    });

    it('rejects invalid values', () => {
      expect(() => parseInstant('2026-02-30T00:00:00Z', 'asOf')).toThrow('calendar date');
      expect(() => parseInstant('2026-13-01', 'asOf')).toThrow('calendar date');
      expect(parseInstant('2028-02-29', 'asOf').toISOString()).toBe('2028-02-29T00:00:00.000Z');
      expect(() => parseInstant('not a date', 'asOf')).toThrow(SnapshotWindowError);
      expect(() => parseInstant(new Date('nope'), 'asOf')).toThrow('not a valid date');
      expect(() => parseInstant(42 as any, 'asOf')).toThrow('ISO-8601');
    });
  });
});
