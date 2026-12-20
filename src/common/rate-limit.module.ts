import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { RateLimitGuard } from './guards/rate-limit.guard';
import { CacheModule } from '../cache/cache.module';

/** Global throttler defaults: 100 requests per 60 seconds, per client IP and route. */
const DEFAULT_THROTTLE_TTL_SECONDS = 60;
const DEFAULT_THROTTLE_LIMIT = 100;

/**
 * #942 — Registers the app-wide throttling/rate-limit guards.
 *
 * Not @Global(): APP_GUARD providers apply application-wide via Nest's
 * special DI token regardless of module scope, so global visibility here
 * was redundant. Imported once by AppModule, which is all local scope needs.
 *
 * This is the only place the throttler and its guards are registered: a second
 * registration would count every request twice. The single unnamed throttler is
 * the `default` one that `@Throttle({ default: ... })` overrides, and it is
 * what makes ThrottlerGuard emit plain `X-RateLimit-*` headers.
 */
@Module({
  imports: [
    CacheModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        throttlers: [
          {
            ttl:
              Number(configService.get('RATE_LIMIT_TTL') ?? DEFAULT_THROTTLE_TTL_SECONDS) *
              1000,
            limit: Number(configService.get('RATE_LIMIT_MAX') ?? DEFAULT_THROTTLE_LIMIT),
          },
        ],
      }),
    }),
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
  ],
  exports: [RateLimitGuard],
})
export class RateLimitModule {}