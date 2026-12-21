import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { setRateLimitHeaders } from '../../common/rate-limit/rate-limit-headers.util';
import {
  IngestionQuotaDecision,
  ProviderIngestionQuotaService,
} from './provider-ingestion-quota.service';

/**
 * The provider a request ingests for: the authenticated principal when there
 * is one, otherwise the `providerId` in the body.
 */
export function resolveIngestingProvider(request: any): string | undefined {
  const candidate = request?.user?.id ?? request?.userId ?? request?.body?.providerId;
  return typeof candidate === 'string' && candidate.trim() ? candidate : undefined;
}

/** 429 body: only the caller's own limit and timing, nothing internal. */
export function quotaExceededBody(decision: IngestionQuotaDecision) {
  return {
    statusCode: HttpStatus.TOO_MANY_REQUESTS,
    error: 'Too Many Requests',
    message: 'Signal ingestion quota exceeded for this provider',
    limit: decision.limit,
    remaining: 0,
    windowSeconds: decision.windowSeconds,
    resetAt: decision.resetAt.toISOString(),
    retryAfter: decision.retryAfterSeconds,
  };
}

/**
 * Enforces per-provider signal ingestion quotas (#1622) and reports them with
 * the standard X-RateLimit-Limit / -Remaining / -Reset headers, plus
 * Retry-After and a structured 429 body once the quota is used up.
 *
 * Apply it at method level, inside the controller's IdempotencyInterceptor,
 * so replayed idempotent requests (served from cache) do not consume quota.
 *
 * If the quota store is unavailable, the request is let through and the
 * failure logged: a cache outage should not take signal ingestion down.
 */
@Injectable()
export class ProviderIngestionQuotaInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ProviderIngestionQuotaInterceptor.name);

  constructor(private readonly quota: ProviderIngestionQuotaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const http = context.switchToHttp();
    const request = http.getRequest();
    const response = http.getResponse();
    const providerId = resolveIngestingProvider(request);
    if (!providerId) {
      // Nothing to attribute the request to; validation rejects it later.
      return next.handle();
    }

    return from(this.check(providerId)).pipe(
      switchMap((decision) => {
        if (decision) {
          setRateLimitHeaders(response, {
            limit: decision.limit,
            remaining: decision.remaining,
            reset: decision.resetAt.getTime(),
            retryAfter: decision.retryAfterSeconds,
          });
          if (!decision.allowed) {
            throw new HttpException(quotaExceededBody(decision), HttpStatus.TOO_MANY_REQUESTS);
          }
        }
        return next.handle();
      }),
    );
  }

  private async check(providerId: string): Promise<IngestionQuotaDecision | null> {
    try {
      return await this.quota.consume(providerId);
    } catch (error) {
      this.logger.error(
        `Ingestion quota check failed for provider ${providerId}; allowing request: ${(error as Error).message}`,
      );
      return null;
    }
  }
}
