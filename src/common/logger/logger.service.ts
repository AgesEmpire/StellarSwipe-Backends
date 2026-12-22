import { Injectable, LoggerService as NestLoggerService } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { getCorrelationId, getRequestId } from '../correlation';
import { CorrelationIdStore } from '../correlation/correlation-id.store';
import { redactSensitiveFields } from './log-redaction';

/** Structured metadata, or the context name Nest's `Logger` passes. */
type LogContext = Record<string, any> | string;

const FLUSH_TIMEOUT_MS = 2000;

/**
 * Winston-based logger service with structured logging
 * Handles PII sanitization and circular JSON references
 */
@Injectable()
export class LoggerService implements NestLoggerService {
  private logger!: winston.Logger;
  private context?: string;

  // Field-level redaction is now handled by the standalone redactSensitiveFields
  // utility (log-redaction.ts), which supports configurable field lists via env.

  constructor(
    private readonly configService: ConfigService,
    private readonly correlationIdStore: CorrelationIdStore,
  ) {
    this.initializeLogger();
  }

  private initializeLogger(): void {
    const nodeEnv = this.environment();
    const logLevel = this.configService.get('app.logLevel') || 'info';
    const logDirectory = this.configService.get('app.logDirectory') || './logs';
    const maxFiles = this.configService.get('app.logMaxFiles') || '14d';
    const maxSize = this.configService.get('app.logMaxSize') || '20m';

    const transports: winston.transport[] = [];

    // Console transport
    if (nodeEnv === 'development') {
      transports.push(
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.colorize(),
            winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
            winston.format.printf((info) => {
              const ctx = info.context ? `[${info.context}]` : '';
              /* eslint-disable @typescript-eslint/no-unused-vars */
              const {
                timestamp,
                level,
                message,
                context,
                requestId,
                service,
                environment,
                ...meta
              } = info;
              /* eslint-enable @typescript-eslint/no-unused-vars */
              const request = requestId ? ` [${requestId}]` : '';
              const metaStr = Object.keys(meta).length
                ? `\n${JSON.stringify(meta, null, 2)}`
                : '';
              return `${timestamp} ${level}${request} ${ctx} ${message}${metaStr}`;
            }),
          ),
        }),
      );
    } else {
      transports.push(
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json(),
          ),
        }),
      );
    }

    // File transports for production
    if (nodeEnv === 'production' || nodeEnv === 'mainnet') {
      // Error logs
      transports.push(
        new DailyRotateFile({
          filename: `${logDirectory}/error-%DATE%.log`,
          datePattern: 'YYYY-MM-DD',
          level: 'error',
          maxFiles,
          maxSize,
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json(),
          ),
        }),
      );

      // Combined logs
      transports.push(
        new DailyRotateFile({
          filename: `${logDirectory}/combined-%DATE%.log`,
          datePattern: 'YYYY-MM-DD',
          maxFiles,
          maxSize,
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json(),
          ),
        }),
      );
    }

    this.logger = winston.createLogger({
      level: logLevel,
      // Stamp every log line with the active request's IDs and
      // redact sensitive / PII fields at the transport boundary so that no
      // transport (console, error file, combined file) can leak protected
      // values, regardless of how the log call was made.
      format: winston.format((info) => {
        const correlationId = getCorrelationId();
        if (correlationId && !info.correlationId)
          info.correlationId = correlationId;
        const requestId = getRequestId();
        if (requestId) info.requestId = requestId;
        // Redact in place: winston needs the symbol keys that a copy would lose.
        return Object.assign(info, redactSensitiveFields(info));
      })(),
      transports,
      exitOnError: false,
    });
  }

  private environment(): string {
    return (
      this.configService.get('app.environment') ??
      process.env.NODE_ENV ??
      'development'
    );
  }

  /** Close the logger, resolving once pending entries are written (or on timeout). */
  flush(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
      this.logger.once('finish', () => {
        clearTimeout(timer);
        resolve();
      });
      this.logger.end();
    });
  }

  /**
   * Set context for subsequent log messages
   */
  setContext(context: string): void {
    this.context = context;
  }

  /**
   * Base fields attached to every log line: logger context plus the
   * request-scoped correlation ID, service, and environment.
   */
  private baseMeta(): Record<string, any> {
    const correlationId = this.correlationIdStore.getCorrelationId();
    const service =
      this.configService.get('app.name') ??
      process.env.SERVICE_NAME ??
      'stellarswipe-backend';
    const environment = this.environment();
    return {
      service,
      environment,
      context: this.context,
      ...(correlationId ? { correlationId } : {}),
    };
  }

  /**
   * Redact sensitive / PII fields from a log metadata object before writing.
   * Delegates to the configurable redactSensitiveFields utility so that field
   * lists can be extended without touching this file.
   */
  private sanitize(obj: any): any {
    if (typeof obj === 'string') return { context: obj };
    if (!obj || typeof obj !== 'object') return obj;
    return redactSensitiveFields(obj);
  }

  /**
   * Log info level message
   */
  log(message: string, context?: LogContext): void {
    this.info(message, context);
  }

  /**
   * Log info level message
   */
  info(message: string, context?: LogContext): void {
    const sanitizedContext = this.sanitize(context);
    this.logger.info(message, {
      ...this.baseMeta(),
      ...sanitizedContext,
    });
  }

  /**
   * Log warning level message
   */
  warn(message: string, context?: LogContext): void {
    const sanitizedContext = this.sanitize(context);
    this.logger.warn(message, {
      ...this.baseMeta(),
      ...sanitizedContext,
    });
  }

  /**
   * Log error level message
   */
  error(message: string, trace?: string, context?: LogContext): void;
  error(message: string, error?: Error, context?: LogContext): void;
  error(
    message: string,
    errorOrTrace?: string | Error,
    context?: LogContext,
  ): void {
    const sanitizedContext = this.sanitize(context);

    if (errorOrTrace instanceof Error) {
      const sanitizedError = this.sanitize({
        name: errorOrTrace.name,
        message: errorOrTrace.message,
        stack: errorOrTrace.stack,
      });
      this.logger.error(message, {
        ...this.baseMeta(),
        error: sanitizedError,
        ...sanitizedContext,
      });
    } else {
      this.logger.error(message, {
        ...this.baseMeta(),
        trace: errorOrTrace,
        ...sanitizedContext,
      });
    }
  }

  /**
   * Log debug level message
   */
  debug(message: string, context?: LogContext): void {
    const sanitizedContext = this.sanitize(context);
    this.logger.debug(message, {
      ...this.baseMeta(),
      ...sanitizedContext,
    });
  }

  /**
   * Log verbose level message
   */
  verbose(message: string, context?: LogContext): void {
    const sanitizedContext = this.sanitize(context);
    this.logger.verbose(message, {
      ...this.baseMeta(),
      ...sanitizedContext,
    });
  }
}
