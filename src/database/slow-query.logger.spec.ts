import { SlowQueryLogger, DEFAULT_SLOW_QUERY_THRESHOLD_MS } from './slow-query.logger';

describe('SlowQueryLogger', () => {
  let logger: SlowQueryLogger;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logger = new SlowQueryLogger(500);
    warnSpy = jest.spyOn((logger as any).logger, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn((logger as any).logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  describe('logQuerySlow', () => {
    it('logs at warn level when query exceeds threshold', () => {
      logger.logQuerySlow(600, 'SELECT * FROM users', ['param1']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'db.query.slow',
          durationMs: 600,
          thresholdMs: 500,
        }),
      );
    });

    it('does not log when query is below threshold', () => {
      logger.logQuerySlow(300, 'SELECT 1', []);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('does not log when duration equals threshold (strictly greater required)', () => {
      logger.logQuerySlow(500, 'SELECT 1', []);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('truncates long query strings to 300 chars', () => {
      const longQuery = 'SELECT ' + 'x'.repeat(400);
      logger.logQuerySlow(600, longQuery, []);
      const payload = warnSpy.mock.calls[0][0];
      expect(payload.query.length).toBeLessThanOrEqual(301);
    });

    it('records paramCount without exposing raw parameter values', () => {
      logger.logQuerySlow(600, 'SELECT $1', ['secret']);
      const payload = warnSpy.mock.calls[0][0];
      expect(payload.paramCount).toBe(1);
      expect(JSON.stringify(payload)).not.toContain('secret');
    });

    it('includes enough context to identify the query origin', () => {
      logger.logQuerySlow(800, 'SELECT id FROM trades WHERE userId = $1', ['user-1']);
      const payload = warnSpy.mock.calls[0][0];
      expect(payload).toHaveProperty('event', 'db.query.slow');
      expect(payload).toHaveProperty('durationMs');
      expect(payload).toHaveProperty('thresholdMs');
      expect(payload).toHaveProperty('query');
    });
  });

  describe('logQueryError', () => {
    it('logs query errors at error level', () => {
      logger.logQueryError(new Error('syntax error'), 'SELECT bad', []);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'db.query.error', error: 'syntax error' }),
      );
    });
  });

  describe('threshold configuration', () => {
    it('uses DEFAULT_SLOW_QUERY_THRESHOLD_MS (500) when no env var is set', () => {
      delete process.env.SLOW_QUERY_THRESHOLD_MS;
      const l = new SlowQueryLogger();
      expect((l as any).thresholdMs).toBe(DEFAULT_SLOW_QUERY_THRESHOLD_MS);
    });

    it('reads threshold from SLOW_QUERY_THRESHOLD_MS env var', () => {
      process.env.SLOW_QUERY_THRESHOLD_MS = '1000';
      const l = new SlowQueryLogger();
      expect((l as any).thresholdMs).toBe(1000);
      delete process.env.SLOW_QUERY_THRESHOLD_MS;
    });

    it('constructor argument overrides env var', () => {
      process.env.SLOW_QUERY_THRESHOLD_MS = '1000';
      const l = new SlowQueryLogger(250);
      expect((l as any).thresholdMs).toBe(250);
      delete process.env.SLOW_QUERY_THRESHOLD_MS;
    });
  });
});
