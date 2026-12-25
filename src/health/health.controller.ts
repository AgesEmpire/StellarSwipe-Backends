import {
  Controller,
  Get,
  OnApplicationBootstrap,
  Logger,
  UseGuards,
  BeforeApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  HealthCheck,
  HealthCheckError,
  HealthCheckService,
  HealthCheckResult,
  HealthIndicatorResult,
} from '@nestjs/terminus';
import { ReadinessService } from './readiness.service';
import {
  StellarHealthIndicator,
  SorobanHealthIndicator,
  DatabaseHealthIndicator,
  RedisHealthIndicator,
  QueueHealthIndicator,
  KafkaHealthIndicator,
  DatabasePoolHealthIndicator,
  TransactionReadinessIndicator,
} from './indicators';
import {
  HealthSummaryService,
  ServiceHealthSummary,
} from './health-summary.service';
import { HealthMetricsAuthGuard } from '../common/guards/health-metrics-auth.guard';
import { IsPublic } from '../common/decorators/public.decorator';
import { RateLimit, RateLimitTier } from '../common/decorators/rate-limit.decorator';
import { AuditExempt } from '../audit-log/decorators/audit-exempt.decorator';

@ApiTags('health')
@Controller('health')
@ApiBearerAuth()
@ApiSecurity('apiKey')
@UseGuards(HealthMetricsAuthGuard)
@AuditExempt()
export class HealthController
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(HealthController.name);
  /** Set once shutdown begins so readiness fails and traffic drains first. */
  private shuttingDown = false;

  constructor(
    private health: HealthCheckService,
    private stellarHealth: StellarHealthIndicator,
    private sorobanHealth: SorobanHealthIndicator,
    private databaseHealth: DatabaseHealthIndicator,
    private redisHealth: RedisHealthIndicator,
    private queueHealth: QueueHealthIndicator,
    private kafkaHealth: KafkaHealthIndicator,
    private databasePoolHealth: DatabasePoolHealthIndicator,
    private transactionReadinessHealth: TransactionReadinessIndicator,
    private healthSummary: HealthSummaryService,
    private readinessService: ReadinessService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const maxRetries = 5;
    const retryDelayMs = 3000;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this.health.check([
          () => this.databaseHealth.isHealthy('database'),
          () => this.redisHealth.isHealthy('cache'),
        ]);
        this.logger.log(
          'Startup health check passed: database and cache are ready',
        );
        // Issue #1038: mark ready only after startup work completes
        this.readinessService.markReady();
        return;
      } catch (err) {
        this.readinessService.markNotReady(`startup_check_failed:attempt_${attempt}`);
        this.logger.warn(
          `Startup health check attempt ${attempt}/${maxRetries} failed: ${(err as Error).message}`,
        );
        if (attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        } else {
          this.logger.error(
            'Critical dependencies unavailable after max retries — aborting startup',
          );
          process.exit(1);
        }
      }
    }
  }

  beforeApplicationShutdown(): void {
    this.shuttingDown = true;
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** Required dependencies — readiness fails if any of these is unavailable. */
  private readinessChecks() {
    return [
      () => this.databaseHealth.isHealthy('database'),
      // Issue #1372: a reachable connection isn't enough for workflows that
      // depend on real transactions (trades, settlement, migrations) — this
      // verifies the database can actually BEGIN/write/ROLLBACK.
      () => this.transactionReadinessHealth.isHealthy('database_transaction'),
      () => this.redisHealth.isHealthy('cache'),
      () => this.queueHealth.isHealthy('queue'),
    ];
  }

  private async runReadiness(): Promise<HealthCheckResult> {
    if (this.shuttingDown) {
      throw new ServiceUnavailableException({
        status: 'error',
        error: { shutdown: { status: 'down', message: 'Instance is draining' } },
      });
    }
    return this.health.check(this.readinessChecks());
  }

  /** Liveness never touches dependencies — only reports that the process is responsive. */
  private liveResult(): HealthCheckResult {
    return {
      status: 'ok',
      info: { process: { status: 'up', uptimeSeconds: Math.round(process.uptime()) } },
      error: {},
      details: { process: { status: 'up', uptimeSeconds: Math.round(process.uptime()) } },
    };
  }

  /** Reports the application itself; down once shutdown starts so traffic drains. */
  private appHealth(): HealthIndicatorResult {
    if (this.shuttingDown) {
      throw new HealthCheckError('Application is shutting down', {
        app: { status: 'down', message: 'Instance is draining' },
      });
    }
    return {
      app: { status: 'up', uptimeSeconds: Math.round(process.uptime()) },
    };
  }

  /**
   * GET /health — application, database and Redis status for load balancers
   * and monitoring tools. Returns 200 when everything is healthy and 503 with
   * per-dependency details otherwise. Public and exempt from rate limiting.
   * Blockchain, queue and broker checks have their own routes and /summary.
   */
  @Get()
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @HealthCheck()
  @ApiOperation({ summary: 'Application, database and Redis health' })
  // An empty requirement marks the class-level authentication as optional here.
  @ApiSecurity({})
  async check(): Promise<HealthCheckResult> {
    return this.health.check([
      () => this.appHealth(),
      () => this.databaseHealth.isHealthy('database'),
      () => this.redisHealth.isHealthy('redis'),
    ]);
  }

  /**
   * Message broker (Kafka) health — kept out of readiness/ready since no
   * request path currently depends on it synchronously.
   */
  @Get('broker')
  @HealthCheck()
  async checkBroker(): Promise<HealthCheckResult> {
    return this.health.check([() => this.kafkaHealth.isHealthy('broker')]);
  }

  @Get('stellar')
  @HealthCheck()
  async checkStellar(): Promise<HealthCheckResult> {
    return this.health.check([() => this.stellarHealth.isHealthy('stellar')]);
  }

  @Get('soroban')
  @HealthCheck()
  async checkSoroban(): Promise<HealthCheckResult> {
    return this.health.check([() => this.sorobanHealth.isHealthy('soroban')]);
  }

  @Get('db')
  @HealthCheck()
  async checkDatabase(): Promise<HealthCheckResult> {
    return this.health.check([() => this.databaseHealth.isHealthy('database')]);
  }

  @Get('cache')
  @HealthCheck()
  async checkCache(): Promise<HealthCheckResult> {
    return this.health.check([() => this.redisHealth.isHealthy('cache')]);
  }

  @Get('queue')
  @HealthCheck()
  async checkQueue(): Promise<HealthCheckResult> {
    return this.health.check([() => this.queueHealth.isHealthy('queue')]);
  }

  /**
   * GET /health/liveness — liveness probe (Issue #1765).
   * Returns 200 as long as the Node.js process is running. Does NOT check any
   * external dependencies so a DB or Redis outage never triggers a pod restart.
   * Excluded from auth, rate limiting, and request logging.
   */
  @Get('liveness')
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @ApiOperation({ summary: 'Liveness probe — process is alive' })
  @ApiSecurity({})
  liveness(): HealthCheckResult {
    return this.liveResult();
  }

  /**
   * GET /health/live — liveness probe (Issue #1765).
   * Alias for /health/liveness. Returns 200 as long as the Node.js process is
   * running. Does NOT check any external dependencies so a DB or Redis outage
   * never triggers a pod restart.
   * Excluded from auth, rate limiting, and request logging.
   */
  @Get('live')
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @ApiOperation({ summary: 'Liveness probe — process is alive' })
  @ApiSecurity({})
  live(): HealthCheckResult {
    return this.liveResult();
  }

  /**
   * GET /health/readiness — readiness probe (Issue #1765).
   * Returns 200 only when the app has completed startup AND all critical
   * dependencies (DB and Redis) are reachable. Returns 503 during startup,
   * shutdown, or dependency failure. Excluded from auth, rate limiting, and
   * request logging.
   */
  @Get('readiness')
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe — DB and Redis reachable' })
  @ApiSecurity({})
  async readiness(): Promise<HealthCheckResult> {
    if (!this.readinessService.isReady()) {
      const reason = this.readinessService.getNotReadyReason() ?? 'not_ready';
      throw new ServiceUnavailableException({
        status: 'error',
        error: { readiness: { status: 'down', reason } },
      });
    }
    return this.runReadiness();
  }

  /**
   * GET /health/healthz — liveness alias (Kubernetes convention).
   * Excluded from auth, rate limiting, and request logging.
   */
  @Get('healthz')
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @ApiOperation({ summary: 'Liveness probe alias (healthz)' })
  @ApiSecurity({})
  healthz(): HealthCheckResult {
    return this.liveResult();
  }

  /**
   * GET /health/ready — readiness alias (Kubernetes convention, Issue #1765).
   * Returns 503 if DB or Redis is unreachable. Excluded from auth, rate
   * limiting, and request logging.
   */
  @Get('ready')
  @IsPublic()
  @SkipThrottle()
  @RateLimit({ tier: RateLimitTier.PUBLIC, bypass: true })
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe alias (ready)' })
  @ApiSecurity({})
  async ready(): Promise<HealthCheckResult> {
    return this.runReadiness();
  }

  @Get('summary')
  async getHealthSummary(): Promise<ServiceHealthSummary> {
    return this.healthSummary.getHealthSummary();
  }
}
