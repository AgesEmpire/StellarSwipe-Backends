import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { CORRELATION_ID_HEADER } from '../correlation/correlation-id.store';
import { ErrorCode } from '../error-classification/error-codes.enum';
import { ErrorResponseDto } from '../dto/error-response.dto';
import { TRACE_ID_HEADER } from '../../tracing/tracing.service';

/**
 * Standardised error payload returned by every API endpoint.
 * Registered globally in main.ts, the filter handles both HttpExceptions (with
 * field-specific validation details when available) and unexpected errors, which
 * are returned as a generic 500 and logged in full on the server only.
 */
export interface ErrorPayload extends ErrorResponseDto {
  requestId?: string;
  error: string;
  traceId?: string;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    const httpException = this.toHttpException(exception);
    const statusCode = httpException.getStatus();
    const isInternalError = statusCode === HttpStatus.INTERNAL_SERVER_ERROR;
    // A 500 is often built from a caught error's message, so its body is never
    // forwarded to the client.
    const body = isInternalError ? undefined : httpException.getResponse();
    const message = isInternalError
      ? 'Internal server error'
      : this.extractMessage(body, httpException.message);
    const errorCode = this.extractErrorCode(body, statusCode);
    const error = this.statusToErrorName(statusCode);
    const details = this.extractDetails(body);
    const requestId = (req.headers[CORRELATION_ID_HEADER] as string | undefined) ?? undefined;
    const traceId = (req.headers[TRACE_ID_HEADER] as string | undefined) ?? undefined;

    const payload: ErrorPayload = {
      statusCode,
      error,
      errorCode,
      message,
      path: req.url,
      timestamp: new Date().toISOString(),
      ...(requestId ? { requestId } : {}),
      ...(traceId ? { traceId } : {}),
      ...(details ? { details } : {}),
    };

    this.logException(exception, req, statusCode, requestId);

    // The response may already be streaming, in which case it can only be ended.
    if (res.headersSent) {
      res.end();
      return;
    }

    res.status(statusCode).json(payload);
  }

  private toHttpException(exception: unknown): HttpException {
    if (exception instanceof HttpException) return exception;

    // Express middleware (e.g. the body parser) throws `http-errors` objects.
    // `expose` marks the ones whose message is safe to send to the client.
    const { expose, statusCode, message } = (exception ?? {}) as {
      expose?: boolean;
      statusCode?: number;
      message?: string;
    };
    if (expose === true && statusCode >= 400 && statusCode < 500) {
      return new HttpException(message, statusCode);
    }

    return new InternalServerErrorException();
  }

  private logException(
    exception: unknown,
    req: Request,
    statusCode: number,
    requestId?: string,
  ): void {
    const user = (req as Request & { user?: { id?: string; userId?: string } }).user;
    const userId = user?.id ?? user?.userId;
    const summary =
      `${req.method} ${req.url} → ${statusCode}` +
      (requestId ? ` [${requestId}]` : '') +
      (userId ? ` userId=${userId}` : '');

    if (statusCode < HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.warn(summary);
      return;
    }

    if (exception instanceof Error) {
      this.logger.error(`${summary}: ${exception.message}`, exception.stack);
    } else {
      this.logger.error(`${summary}: ${String(exception)}`);
    }
  }

  private statusToErrorName(statusCode: number): string {
    const nameMap: Record<number, string> = {
      [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
      [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
      [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
      [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
      [HttpStatus.CONFLICT]: 'CONFLICT',
      [HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE_ENTITY',
      [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
      [HttpStatus.INTERNAL_SERVER_ERROR]: 'INTERNAL_SERVER_ERROR',
    };
    return nameMap[statusCode] ?? HttpStatus[statusCode] ?? 'UNKNOWN';
  }

  private extractMessage(body: unknown, fallback: string): string | string[] {
    if (typeof body === 'string') return body;

    if (typeof body === 'object' && body !== null) {
      const b = body as Record<string, unknown>;
      const msg = b['message'];
      if (typeof msg === 'string' || Array.isArray(msg)) return msg;
    }

    return fallback;
  }

  private extractDetails(body: unknown): Record<string, unknown> | undefined {
    if (typeof body === 'object' && body !== null) {
      const b = body as Record<string, unknown>;
      const details = b['details'];
      if (details && typeof details === 'object') {
        return details as Record<string, unknown>;
      }
    }

    return undefined;
  }

  private extractErrorCode(body: unknown, statusCode: number): string {
    if (typeof body === 'object' && body !== null) {
      const b = body as Record<string, unknown>;
      const code = b['code'];
      if (typeof code === 'string' && code.length > 0) return code;
    }

    const codeMap: Record<number, string> = {
      [HttpStatus.BAD_REQUEST]: ErrorCode.INVALID_INPUT,
      [HttpStatus.UNAUTHORIZED]: ErrorCode.AUTH_FAILED,
      [HttpStatus.FORBIDDEN]: ErrorCode.ACCESS_DENIED,
      [HttpStatus.NOT_FOUND]: ErrorCode.RESOURCE_NOT_FOUND,
      [HttpStatus.CONFLICT]: ErrorCode.DUPLICATE_ENTRY,
      [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMIT_EXCEEDED,
    };

    return codeMap[statusCode] ?? ErrorCode.UNKNOWN_ERROR;
  }
}
