import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Registry } from 'prom-client';
import {
  CircuitBreakerService,
  CircuitOpenException,
  CircuitState,
} from '../../http/circuit-breaker.service';
import {
  DEPENDENCY_UNAVAILABLE_CODE,
  DependencyUnavailableException,
} from './dependency-unavailable.exception';
import {
  DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES,
  isStellarRpcOutage,
  resolveStellarRpcCircuitPolicy,
} from './stellar-rpc-circuit.policy';
import { StellarRpcCircuitService } from './stellar-rpc-circuit.service';

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status } });

function configWith(values: Record<string, unknown>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

function quietBreaker(registry?: Registry): CircuitBreakerService {
  const breaker = new CircuitBreakerService(registry);
  jest.spyOn((breaker as any).logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn((breaker as any).logger, 'log').mockImplementation(() => undefined);
  return breaker;
}

function quietService(breaker: CircuitBreakerService, config?: ConfigService): StellarRpcCircuitService {
  const service = new StellarRpcCircuitService(breaker, config);
  jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);
  return service;
}

const failing = () => Promise.reject(new Error('ECONNRESET'));

describe('resolveStellarRpcCircuitPolicy', () => {
  it('uses the defaults when nothing is configured', () => {
    expect(resolveStellarRpcCircuitPolicy('horizon-read').policy).toEqual(
      DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES['horizon-read'],
    );
    expect(resolveStellarRpcCircuitPolicy('horizon-write').policy.failureThreshold).toBe(8);
  });

  it('prefers the dependency-specific key over the shared key', () => {
    const values: Record<string, string> = {
      STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD: '7',
      STELLAR_RPC_CIRCUIT_HORIZON_READ_FAILURE_THRESHOLD: '3',
      STELLAR_RPC_CIRCUIT_RECOVERY_MS: '5000',
    };
    const read = (key: string) => values[key];

    expect(resolveStellarRpcCircuitPolicy('horizon-read', read).policy).toMatchObject({
      failureThreshold: 3,
      recoveryTimeMs: 5000,
    });
    expect(resolveStellarRpcCircuitPolicy('soroban-rpc', read).policy).toMatchObject({
      failureThreshold: 7,
      recoveryTimeMs: 5000,
    });
  });

  it('ignores and reports invalid values instead of throwing', () => {
    const values: Record<string, string> = {
      STELLAR_RPC_CIRCUIT_HORIZON_READ_FAILURE_THRESHOLD: 'abc',
      STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD: '0',
      STELLAR_RPC_CIRCUIT_RECOVERY_MS: '1.5',
    };
    const { policy, invalidKeys } = resolveStellarRpcCircuitPolicy('horizon-read', (k) => values[k]);

    expect(policy).toEqual(DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES['horizon-read']);
    expect(invalidKeys).toEqual([
      'STELLAR_RPC_CIRCUIT_HORIZON_READ_FAILURE_THRESHOLD',
      'STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD',
      'STELLAR_RPC_CIRCUIT_RECOVERY_MS',
    ]);
  });
});

describe('isStellarRpcOutage', () => {
  it.each([
    ['network error without status', new Error('ECONNREFUSED'), true],
    ['500', httpError(500), true],
    ['503', httpError(503), true],
    ['429 throttling', httpError(429), true],
    ['408 timeout', httpError(408), true],
    ['400 bad request', httpError(400), false],
    ['404 unknown account', httpError(404), false],
  ])('%s → %s', (_label, error, expected) => {
    expect(isStellarRpcOutage(error)).toBe(expected);
  });
});

describe('StellarRpcCircuitService', () => {
  const config = configWith({
    STELLAR_RPC_CIRCUIT_FAILURE_THRESHOLD: 2,
    STELLAR_RPC_CIRCUIT_RECOVERY_MS: 10_000,
    STELLAR_RPC_CIRCUIT_SUCCESS_THRESHOLD: 1,
  });

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-19T12:00:00Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('opens after the configured number of consecutive outage failures', async () => {
    const service = quietService(quietBreaker(), config);

    await expect(service.execute('horizon-read', failing)).rejects.toThrow('ECONNRESET');
    expect(service.getState('horizon-read')).toBe(CircuitState.CLOSED);

    await expect(service.execute('horizon-read', failing)).rejects.toThrow('ECONNRESET');
    expect(service.getState('horizon-read')).toBe(CircuitState.OPEN);
  });

  it('returns a stable dependency-unavailable error while open, without calling upstream', async () => {
    const service = quietService(quietBreaker(), config);
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();

    jest.advanceTimersByTime(4_000);
    const upstream = jest.fn().mockResolvedValue('ok');
    const error = await service.execute('horizon-read', upstream).catch((e) => e);

    expect(upstream).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(DependencyUnavailableException);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      code: DEPENDENCY_UNAVAILABLE_CODE,
      dependency: 'horizon',
      circuit: 'stellar-horizon-read',
      message: 'horizon is temporarily unavailable. Please retry later.',
      retryAfterSeconds: 6,
    });
  });

  it('does not leak upstream error details into the open-circuit error', async () => {
    const service = quietService(quietBreaker(), config);
    const secretish = () => Promise.reject(new Error('connect to 10.0.0.12:8000 failed token=abc'));
    await expect(service.execute('soroban-rpc', secretish)).rejects.toThrow();
    await expect(service.execute('soroban-rpc', secretish)).rejects.toThrow();

    const error = await service.execute('soroban-rpc', secretish).catch((e) => e);
    expect(JSON.stringify(error.getResponse())).not.toMatch(/10\.0\.0\.12|token/);
    expect(error.getResponse()).toMatchObject({ dependency: 'soroban-rpc', circuit: 'soroban-rpc' });
  });

  it('recovers: OPEN → HALF_OPEN probe → CLOSED after the recovery time', async () => {
    const service = quietService(quietBreaker(), config);
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    expect(service.getState('horizon-read')).toBe(CircuitState.OPEN);

    jest.advanceTimersByTime(10_000);
    await expect(service.execute('horizon-read', async () => 'ledger')).resolves.toBe('ledger');

    expect(service.getState('horizon-read')).toBe(CircuitState.CLOSED);
    const [snapshot] = service.getSnapshot().filter((s) => s.dependency === 'horizon-read');
    expect(snapshot.counters).toEqual({ rejected: 0, opened: 1, recovered: 1 });
    expect(snapshot.lastTransition).toMatchObject({ from: CircuitState.OPEN, to: CircuitState.CLOSED });
  });

  it('re-opens when the half-open probe fails', async () => {
    const service = quietService(quietBreaker(), config);
    await expect(service.execute('horizon-write', failing)).rejects.toThrow();
    await expect(service.execute('horizon-write', failing)).rejects.toThrow();

    jest.advanceTimersByTime(10_000);
    await expect(service.execute('horizon-write', failing)).rejects.toThrow('ECONNRESET');

    expect(service.getState('horizon-write')).toBe(CircuitState.OPEN);
    const rejected = await service.execute('horizon-write', async () => 'ok').catch((e) => e);
    expect(rejected).toBeInstanceOf(DependencyUnavailableException);
    expect(rejected.retryAfterSeconds).toBe(10);
  });

  it('never opens on client-error answers, which prove the dependency is up', async () => {
    const service = quietService(quietBreaker(), config);

    for (let i = 0; i < 5; i++) {
      await expect(service.execute('horizon-read', () => Promise.reject(httpError(404)))).rejects.toThrow(
        'HTTP 404',
      );
    }

    expect(service.getState('horizon-read')).toBe(CircuitState.CLOSED);
  });

  it('a client error resets the consecutive outage count', async () => {
    const service = quietService(quietBreaker(), config);
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    await expect(service.execute('horizon-read', () => Promise.reject(httpError(404)))).rejects.toThrow();
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();

    expect(service.getState('horizon-read')).toBe(CircuitState.CLOSED);
  });

  it('keeps circuits independent per dependency', async () => {
    const service = quietService(quietBreaker(), config);
    await expect(service.execute('soroban-rpc', failing)).rejects.toThrow();
    await expect(service.execute('soroban-rpc', failing)).rejects.toThrow();

    expect(service.getState('soroban-rpc')).toBe(CircuitState.OPEN);
    await expect(service.execute('horizon-read', async () => 1)).resolves.toBe(1);
  });

  it('exposes Prometheus counters and a snapshot for rejections and transitions', async () => {
    const registry = new Registry();
    const breaker = quietBreaker(registry);
    const service = quietService(breaker, config);

    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    await expect(service.execute('horizon-read', failing)).rejects.toThrow();
    await expect(service.execute('horizon-read', failing)).rejects.toThrow(DependencyUnavailableException);

    const metrics = await registry.metrics();
    expect(metrics).toMatch(
      /stellar_rpc_circuit_rejections_total\{dependency="horizon-read",circuit="stellar-horizon-read"\} 1/,
    );
    expect(metrics).toMatch(
      /stellar_rpc_circuit_transitions_total\{dependency="horizon-read",from="CLOSED",to="OPEN"\} 1/,
    );
    expect(metrics).toMatch(/circuit_breaker_state\{circuit="stellar-horizon-read"\} 2/);

    const snapshot = service.getSnapshot().find((s) => s.dependency === 'horizon-read')!;
    expect(snapshot).toMatchObject({
      upstream: 'horizon',
      state: CircuitState.OPEN,
      consecutiveFailures: 2,
      retryAfterSeconds: 10,
      policy: { failureThreshold: 2, recoveryTimeMs: 10_000, successThreshold: 1 },
      counters: { rejected: 1, opened: 1, recovered: 0 },
    });
  });

  it('shares counters across instances on one breaker and never double-registers metrics', async () => {
    const registry = new Registry();
    const breaker = quietBreaker(registry);
    const first = quietService(breaker, config);
    const second = quietService(breaker, config);

    await expect(first.execute('horizon-read', failing)).rejects.toThrow();
    await expect(first.execute('horizon-read', failing)).rejects.toThrow();
    await expect(second.execute('horizon-read', failing)).rejects.toThrow(DependencyUnavailableException);

    expect(second.getSnapshot().find((s) => s.dependency === 'horizon-read')!.counters).toEqual({
      rejected: 1,
      opened: 1,
      recovered: 0,
    });
  });
});

describe('CircuitBreakerService open-circuit contract', () => {
  afterEach(() => jest.restoreAllMocks());

  it('throws CircuitOpenException (a ServiceUnavailableException) with retry-after while open', async () => {
    const breaker = quietBreaker();
    const opts = { failureThreshold: 1, recoveryTimeMs: 30_000 };
    await expect(breaker.execute('dep', failing, opts)).rejects.toThrow();

    const error = await breaker.execute('dep', async () => 1, opts).catch((e) => e);
    expect(error).toBeInstanceOf(CircuitOpenException);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.circuit).toBe('dep');
    expect(error.retryAfterMs).toBeGreaterThan(29_000);
  });

  it('treats a throwing isFailure classifier as a failure', async () => {
    const breaker = quietBreaker();
    const opts = {
      failureThreshold: 1,
      isFailure: () => {
        throw new Error('bad classifier');
      },
    };
    await expect(breaker.execute('dep2', failing, opts)).rejects.toThrow('ECONNRESET');
    expect(breaker.getState('dep2')).toBe(CircuitState.OPEN);
  });
});
