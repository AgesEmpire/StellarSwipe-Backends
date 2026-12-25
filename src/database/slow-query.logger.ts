import { Logger as TypeOrmLogger, QueryRunner } from 'typeorm';
import { Logger } from '@nestjs/common';

export const SLOW_QUERY_THRESHOLD_ENV = 'SLOW_QUERY_THRESHOLD_MS';
export const DEFAULT_SLOW_QUERY_THRESHOLD_MS = 500;

export class SlowQueryLogger implements TypeOrmLogger {
  private readonly logger = new Logger('SlowQueryLogger');
  private readonly thresholdMs: number;

  constructor(thresholdMs?: number) {
    this.thresholdMs =
      thresholdMs ??
      parseInt(process.env[SLOW_QUERY_THRESHOLD_ENV] ?? String(DEFAULT_SLOW_QUERY_THRESHOLD_MS), 10);
  }

  logQuery(query: string, parameters?: unknown[], _queryRunner?: QueryRunner): void {
    // No-op for every query — only slow queries are interesting
  }

  logQueryError(error: string | Error, query: string, parameters?: unknown[], _queryRunner?: QueryRunner): void {
    this.logger.error({
      event: 'db.query.error',
      query: this.truncate(query, 300),
      paramCount: Array.isArray(parameters) ? parameters.length : 0,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  logQuerySlow(time: number, query: string, parameters?: unknown[], _queryRunner?: QueryRunner): void {
    if (time <= this.thresholdMs) return;
    this.logger.warn({
      event: 'db.query.slow',
      durationMs: time,
      thresholdMs: this.thresholdMs,
      query: this.truncate(query, 300),
      paramCount: Array.isArray(parameters) ? parameters.length : 0,
    });
  }

  logSchemaBuild(message: string, _queryRunner?: QueryRunner): void {}
  logMigration(message: string, _queryRunner?: QueryRunner): void {}
  log(level: 'log' | 'info' | 'warn', message: unknown, _queryRunner?: QueryRunner): void {
    if (level === 'warn') {
      this.logger.warn(message);
    }
  }

  private truncate(str: string, maxLen: number): string {
    return str.length > maxLen ? str.slice(0, maxLen) + '…' : str;
  }
}
