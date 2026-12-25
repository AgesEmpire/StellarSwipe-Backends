/**
 * Issue #1765 — Liveness and readiness probe endpoints
 *
 * Tests for GET /health/live and GET /health/ready:
 *
 *  GET /health/live
 *    - Always returns 200 as long as the process is up
 *    - Never calls external dependency checks
 *
 *  GET /health/ready
 *    - Returns 503 when PostgreSQL is unreachable
 *    - Returns 503 when Redis is unreachable
 *    - Returns 200 when all dependencies are healthy
 *    - Calls health.check with 4 dependency indicators
 *
 * Both endpoints are excluded from auth, rate limiting, and request logging
 * (verified via decorator metadata).
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HealthController } from './health.controller';
import {
  HealthCheckService,
  HealthCheckResult,
} from '@nestjs/terminus';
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
import { HealthSummaryService } from './health-summary.service';
import { ReadinessService } from './readiness.service';
import { HealthMetricsAuthGuard } from '../common/guards/health-metrics-auth.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiKeyAuthGuard } from '../api-keys/guards/api-key-auth.guard';
import { PUBLIC_ROUTE } from '../common/decorators/public.decorator';
import { RATE_LIMIT_KEY } from '../common/decorators/rate-limit.decorator';

const makeHealthResult = (
  overrides: Partial<HealthCheckResult> = {},
): HealthCheckResult => ({
  status: 'ok',
  details: {},
  ...overrides,
});

describe('HealthController — liveness and readiness probes (Issue #1765)', () => {
  let controller: HealthController;
  let healthCheckService: jest.Mocked<HealthCheckService>;
  let readinessService: jest.Mocked<ReadinessService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: HealthCheckService,
          useValue: { check: jest.fn() },
        },
        {
          provide: StellarHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: SorobanHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: DatabaseHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: RedisHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: QueueHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: KafkaHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: DatabasePoolHealthIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: TransactionReadinessIndicator,
          useValue: { isHealthy: jest.fn() },
        },
        {
          provide: HealthSummaryService,
          useValue: { getHealthSummary: jest.fn() },
        },
        {
          provide: ReadinessService,
          useValue: {
            isReady: jest.fn().mockReturnValue(true),
            getNotReadyReason: jest.fn().mockReturnValue(null),
            markReady: jest.fn(),
            markNotReady: jest.fn(),
            onApplicationBootstrap: jest.fn(),
            onApplicationShutdown: jest.fn(),
          },
        },
        HealthMetricsAuthGuard,
        {
          provide: JwtAuthGuard,
          useValue: { canActivate: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: ApiKeyAuthGuard,
          useValue: { canActivate: jest.fn().mockResolvedValue(false) },
        },
        Reflector,
      ],
    }).compile();

    controller = module.get(HealthController);
    healthCheckService = module.get(
      HealthCheckService,
    ) as jest.Mocked<HealthCheckService>;
    readinessService = module.get(
      ReadinessService,
    ) as jest.Mocked<ReadinessService>;
  });

  // ── GET /health/live ───────────────────────────────────────────────────────

  describe('GET /health/live', () => {
    it('returns status: ok as long as the Node.js process is running', () => {
      const result = controller.live();
      expect(result.status).toBe('ok');
    });

    it('never calls external dependency checks', () => {
      controller.live();
      expect(healthCheckService.check).not.toHaveBeenCalled();
    });

    it('returns 200 even when database is unavailable (liveness is process-only)', () => {
      // live() is synchronous and checks no deps — always returns ok
      const result = controller.live();
      expect(result.status).toBe('ok');
    });

    it('includes process uptime in the response details', () => {
      const result = controller.live();
      expect(result.details).toHaveProperty('process');
      expect((result.details as any).process.status).toBe('up');
    });
  });

  // ── GET /health/ready ──────────────────────────────────────────────────────

  describe('GET /health/ready', () => {
    it('returns 200 when all critical dependencies are healthy', async () => {
      healthCheckService.check.mockResolvedValue(
        makeHealthResult({
          status: 'ok',
          details: {
            database: { status: 'up', latency: '3ms' },
            cache: { status: 'up', latency: '1ms' },
          },
        }),
      );
      const result = await controller.ready();
      expect(result.status).toBe('ok');
    });

    it('returns 503 (status: error) when PostgreSQL is unreachable', async () => {
      healthCheckService.check.mockResolvedValue(
        makeHealthResult({
          status: 'error',
          details: {
            database: {
              status: 'down',
              error: 'Connection refused',
              latency: '5002ms',
            },
          },
        }),
      );
      const result = await controller.ready();
      expect(result.status).toBe('error');
      expect(result.details.database.status).toBe('down');
    });

    it('returns 503 (status: error) when Redis is unreachable', async () => {
      healthCheckService.check.mockResolvedValue(
        makeHealthResult({
          status: 'error',
          details: {
            cache: { status: 'down', error: 'ECONNREFUSED', latency: '3001ms' },
          },
        }),
      );
      const result = await controller.ready();
      expect(result.status).toBe('error');
      expect(result.details.cache.status).toBe('down');
    });

    it('calls health.check with 4 dependency indicators', async () => {
      healthCheckService.check.mockResolvedValue(makeHealthResult());
      await controller.ready();
      const [indicators] = healthCheckService.check.mock.calls[0];
      expect(indicators).toHaveLength(4);
    });

    it('each dependency result includes a latency field', async () => {
      healthCheckService.check.mockResolvedValue(
        makeHealthResult({
          status: 'ok',
          details: {
            database: { status: 'up', latency: '3ms' },
            cache: { status: 'up', latency: '1ms' },
          },
        }),
      );
      const result = await controller.ready();
      for (const detail of Object.values(result.details)) {
        expect(detail).toHaveProperty('latency');
      }
    });

    it('returns 503 when the app is shutting down', async () => {
      (controller as any).shuttingDown = true;
      await expect(controller.ready()).rejects.toThrow(
        ServiceUnavailableException,
      );
      (controller as any).shuttingDown = false;
    });
  });

  // ── GET /health/liveness (alias) ───────────────────────────────────────────

  describe('GET /health/liveness', () => {
    it('returns status: ok and never calls dependency checks', () => {
      const result = controller.liveness();
      expect(result.status).toBe('ok');
      expect(healthCheckService.check).not.toHaveBeenCalled();
    });
  });

  // ── Kubernetes probe path coverage ─────────────────────────────────────────

  describe('Kubernetes probe path coverage', () => {
    it('GET /health/healthz returns 200 without calling dependencies', () => {
      const result = controller.healthz();
      expect(result.status).toBe('ok');
      expect(healthCheckService.check).not.toHaveBeenCalled();
    });

    it('GET /health/ready checks all critical dependencies', async () => {
      healthCheckService.check.mockResolvedValue(makeHealthResult());
      await controller.ready();
      const [indicators] = healthCheckService.check.mock.calls[0];
      expect(indicators.length).toBeGreaterThanOrEqual(4);
    });
  });

  // ── Decorator metadata: excluded from auth, rate limiting, logging ─────────

  describe('decorator metadata', () => {
    const reflector = new Reflector();

    it('GET /health/live is marked @IsPublic()', () => {
      const isPublic = reflector.get<boolean>(PUBLIC_ROUTE, controller.live);
      expect(isPublic).toBe(true);
    });

    it('GET /health/live has rate-limit bypass', () => {
      const rl = reflector.get<{ bypass?: boolean }>(
        RATE_LIMIT_KEY,
        controller.live,
      );
      expect(rl?.bypass).toBe(true);
    });

    it('GET /health/ready is marked @IsPublic()', () => {
      const isPublic = reflector.get<boolean>(PUBLIC_ROUTE, controller.ready);
      expect(isPublic).toBe(true);
    });

    it('GET /health/ready has rate-limit bypass', () => {
      const rl = reflector.get<{ bypass?: boolean }>(
        RATE_LIMIT_KEY,
        controller.ready,
      );
      expect(rl?.bypass).toBe(true);
    });
  });
});
