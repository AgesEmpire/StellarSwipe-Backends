import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from 'prom-client';
import {
  normalizeLabel,
  normalizeStatusClass,
  OTHER_LABEL_VALUE,
} from './label-guard';

/** Approved HTTP methods for the `method` label. */
export const ALLOWED_HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;

/** Approved HTTP status codes; anything else collapses to a class bucket. */
export const ALLOWED_HTTP_STATUS_CODES = [200, 201, 202, 204, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504] as const;

/** Approved cache layers. */
export const ALLOWED_CACHE_LAYERS = ['l1', 'l2', 'redis'] as const;

/** Approved cache operations. */
export const ALLOWED_CACHE_OPERATIONS = ['get', 'set', 'del', 'single-flight'] as const;

/** Approved cache key families (derived from CachePrefix, never raw keys). */
export const ALLOWED_CACHE_KEY_TYPES = [
  'session',
  'signal',
  'portfolio',
  'sdex',
  'analytics',
  'user',
  'market',
] as const;

/** Approved webhook providers. */
export const ALLOWED_WEBHOOK_PROVIDERS = [
  'mpesa',
  'paystack',
  'automation-action',
  'automation-trigger',
  'persona',
  'onfido',
  'zapier',
  'make',
] as const;

/** Approved webhook verification outcomes. */
export const ALLOWED_WEBHOOK_RESULTS = [
  'accepted',
  'signature_valid',
  'missing_signature',
  'invalid_signature',
  'misconfigured',
  'malformed_payload',
  'stale_timestamp',
  'replayed',
  'replay_check_unavailable',
] as const;

/** Approved trade sides / statuses. */
export const ALLOWED_TRADE_SIDES = ['buy', 'sell'] as const;
export const ALLOWED_TRADE_STATUSES = ['completed', 'failed', 'pending'] as const;

/** Approved signal types. */
export const ALLOWED_SIGNAL_TYPES = ['buy', 'sell', 'hold', 'alert'] as const;

/** Approved DB operations and entities. */
export const ALLOWED_DB_OPERATIONS = ['select', 'insert', 'update', 'delete'] as const;
export const ALLOWED_DB_ENTITIES = [
  'user',
  'signal',
  'trade',
  'portfolio',
  'session',
  'competition',
  'audit',
] as const;

/** Approved health-check services. */
export const ALLOWED_HEALTH_SERVICES = ['database', 'cache', 'redis', 'queue', 'stellar'] as const;

/** Approved dependency names and types. */
export const ALLOWED_DEPENDENCIES = [
  'database',
  'cache',
  'redis',
  'stellar_horizon',
  'stellar_soroban',
  'external_http',
  'queue',
  'storage',
] as const;

/** Approved exception error types (JS built-ins + HTTP buckets). */
export const ALLOWED_ERROR_TYPES = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'HttpException',
  'BadRequestException',
  'UnauthorizedException',
  'ForbiddenException',
  'NotFoundException',
  'ConflictException',
  'TimeoutError',
] as const;

/** Approved notification channels. */
export const ALLOWED_NOTIFICATION_CHANNELS = ['slack', 'email', 'pagerduty', 'webhook', 'sentry'] as const;

@Injectable()
export class PrometheusService implements OnModuleInit {
  readonly registry: Registry;

  // HTTP metrics
  readonly httpRequestsTotal: Counter;
  readonly httpRequestDuration: Histogram;
  readonly httpRequestErrorsTotal: Counter;

  // Business metrics
  readonly tradesExecutedTotal: Counter;
  readonly signalsCreatedTotal: Counter;
  readonly activeUsersGauge: Gauge;
  readonly portfolioValueTotal: Gauge;

  // Cache metrics
  readonly cacheHitsTotal: Counter;
  readonly cacheMissesTotal: Counter;
  readonly cacheFallbacksTotal: Counter;
  readonly cacheOperationTimeoutsTotal: Counter;
  readonly cacheSingleFlightTotal: Counter;
  readonly cacheSingleFlightFailuresTotal: Counter;
  readonly bullShutdownForcedTotal: Counter;

  // Incoming webhook verification metrics
  readonly webhookVerificationTotal: Counter;
  readonly webhookSecretIndexUsed: Counter;

  // DB metrics
  readonly dbQueryDuration: Histogram;
  readonly dbConnectionsActive: Gauge;

  // DB connection pool metrics
  readonly dbPoolTotal: Gauge;
  readonly dbPoolActive: Gauge;
  readonly dbPoolIdle: Gauge;
  readonly dbPoolPending: Gauge;
  readonly dbPoolUtilizationRatio: Gauge;
  readonly dbPoolAcquireTimeoutsTotal: Counter;

  // Health check status gauges (1 = up, 0 = down)
  readonly serviceHealthStatus: Gauge;

  // Label cardinality guard (Issue #1430): counts label values that were
  // rejected/normalized onto an allowlist bucket, without recording the raw
  // value anywhere.
  readonly metricLabelNormalizationsTotal: Counter;

  // Node.js event-loop lag (#1432) — no labels to keep cardinality bounded
  readonly eventLoopLagSeconds: Histogram;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {
    this.registry = new Registry();
    this.registry.setDefaultLabels({ app: 'stellarswipe' });

    collectDefaultMetrics({ register: this.registry, prefix: 'nodejs_' });

    this.httpRequestsTotal = new Counter({
      name: 'http_requests_total',
      help: 'Total HTTP requests',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });

    this.httpRequestDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
      registers: [this.registry],
    });

    this.httpRequestErrorsTotal = new Counter({
      name: 'http_requests_errors_total',
      help: 'Total HTTP request errors',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });

    this.tradesExecutedTotal = new Counter({
      name: 'trades_executed_total',
      help: 'Total trades executed',
      labelNames: ['side', 'status'],
      registers: [this.registry],
    });

    this.signalsCreatedTotal = new Counter({
      name: 'signals_created_total',
      help: 'Total signals created',
      labelNames: ['type'],
      registers: [this.registry],
    });

    this.activeUsersGauge = new Gauge({
      name: 'active_users_gauge',
      help: 'Currently active users',
      registers: [this.registry],
    });

    this.portfolioValueTotal = new Gauge({
      name: 'portfolio_value_total',
      help: 'Total portfolio value across all users',
      registers: [this.registry],
    });

    this.cacheHitsTotal = new Counter({
      name: 'cache_hits_total',
      help: 'Total cache hits',
      labelNames: ['layer'],
      registers: [this.registry],
    });

    this.cacheMissesTotal = new Counter({
      name: 'cache_misses_total',
      help: 'Total cache misses',
      labelNames: ['layer'],
      registers: [this.registry],
    });

    this.cacheFallbacksTotal = new Counter({
      name: 'cache_fallbacks_total',
      help: 'Cache operations that used their documented degraded-mode fallback',
      labelNames: ['operation', 'policy'],
      registers: [this.registry],
    });

    this.cacheOperationTimeoutsTotal = new Counter({
      name: 'cache_operation_timeouts_total',
      help: 'Cache commands that exceeded their operation timeout',
      labelNames: ['operation'],
      registers: [this.registry],
    });

    this.cacheSingleFlightTotal = new Counter({
      name: 'cache_single_flight_waiters_total',
      help: 'Requests coalesced behind an in-flight cache fill',
      labelNames: ['key_type'],
      registers: [this.registry],
    });

    this.cacheSingleFlightFailuresTotal = new Counter({
      name: 'cache_single_flight_failures_total',
      help: 'Failed single-flight cache fills',
      labelNames: ['key_type'],
      registers: [this.registry],
    });

    this.bullShutdownForcedTotal = new Counter({
      name: 'bullmq_shutdown_forced_total',
      help: 'BullMQ workers forcibly interrupted during shutdown',
      registers: [this.registry],
    });

    this.webhookVerificationTotal = new Counter({
      name: 'webhook_verification_total',
      help: 'Incoming webhook verification attempts, by provider and outcome',
      labelNames: ['provider', 'result'],
      registers: [this.registry],
    });

    this.webhookSecretIndexUsed = new Counter({
      name: 'webhook_secret_index_used_total',
      help: 'Which configured secret (0=current, 1=previous, …) verified an incoming webhook — nonzero values signal a sender still on a rotated-out secret',
      labelNames: ['provider', 'secret_index'],
      registers: [this.registry],
    });

    this.dbQueryDuration = new Histogram({
      name: 'db_query_duration_seconds',
      help: 'Database query duration in seconds',
      labelNames: ['operation', 'entity'],
      buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
      registers: [this.registry],
    });

    this.dbConnectionsActive = new Gauge({
      name: 'postgresql_connections_active',
      help: 'Active PostgreSQL connections',
      registers: [this.registry],
    });

    this.dbPoolTotal = new Gauge({
      name: 'db_pool_connections_total',
      help: 'Total connections in the database pool (active + idle)',
      registers: [this.registry],
    });

    this.dbPoolActive = new Gauge({
      name: 'db_pool_connections_active',
      help: 'Connections currently executing a query',
      registers: [this.registry],
    });

    this.dbPoolIdle = new Gauge({
      name: 'db_pool_connections_idle',
      help: 'Connections open but not executing a query',
      registers: [this.registry],
    });

    this.dbPoolPending = new Gauge({
      name: 'db_pool_connections_pending',
      help: 'Requests waiting to acquire a database connection',
      registers: [this.registry],
    });

    this.dbPoolUtilizationRatio = new Gauge({
      name: 'db_pool_utilization_ratio',
      help: 'Ratio of total pool connections to configured maximum (0–1)',
      registers: [this.registry],
    });

    this.dbPoolAcquireTimeoutsTotal = new Counter({
      name: 'db_pool_acquisition_timeouts_total',
      help: 'Connection acquisition requests that timed out',
      registers: [this.registry],
    });

    this.serviceHealthStatus = new Gauge({
      name: 'service_health_status',
      help: 'Health status of a service dependency (1 = up, 0 = down)',
      labelNames: ['service'],
      registers: [this.registry],
    });

    this.eventLoopLagSeconds = new Histogram({
      name: 'nodejs_event_loop_lag_seconds',
      help: 'Node.js event-loop delay in seconds (sampled percentiles)',
      buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [this.registry],
    });

    this.metricLabelNormalizationsTotal = new Counter({
      name: 'metric_label_normalizations_total',
      help: 'Metric label values rejected or normalized onto an allowlist bucket',
      labelNames: ['metric', 'label'],
      registers: [this.registry],
    });
  }

  /**
   * Record that a label value was rejected/normalized. Only the metric name
   * and label name are recorded — never the raw value.
   */
  recordLabelNormalization(metric: string, label: string): void {
    this.metricLabelNormalizationsTotal.inc({ metric, label });
  }

  /**
   * Normalize a label value against an allowlist, recording a normalization
   * event when the raw value was not approved.
   */
  guardLabel(
    metric: string,
    label: string,
    raw: unknown,
    allowed: readonly string[],
  ): string {
    const { value, normalized } = normalizeLabel(raw, allowed);
    if (normalized) {
      this.recordLabelNormalization(metric, label);
    }
    return value;
  }

  onModuleInit(): void {
    // Poll DB connection count every 15s
    setInterval(async () => {
      try {
        const result = await this.dataSource.query(
          `SELECT count(*) FROM pg_stat_activity WHERE state = 'active'`,
        );
        this.dbConnectionsActive.set(parseInt(result[0].count, 10));
      } catch {
        // non-fatal
      }
    }, 15000);
  }

  async getMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  observeHttpRequest(method: string, route: string, statusCode: number, durationSeconds: number): void {
    const labels = { method, route, status_code: String(statusCode) };
    this.httpRequestsTotal.inc(labels);
    this.httpRequestDuration.observe(labels, durationSeconds);
    if (statusCode >= 400) {
      this.httpRequestErrorsTotal.inc(labels);
    }
  }
}
