/**
 * #1606 — Circuit policy for Stellar RPC dependencies (Horizon reads,
 * Horizon submissions, Soroban RPC).
 *
 * Thresholds are configurable per dependency, with a shared fallback:
 *
 *   STELLAR_RPC_CIRCUIT_<DEP>_<SETTING>   e.g. STELLAR_RPC_CIRCUIT_HORIZON_WRITE_FAILURE_THRESHOLD
 *   STELLAR_RPC_CIRCUIT_<SETTING>         e.g. STELLAR_RPC_CIRCUIT_RECOVERY_MS
 *
 * where <DEP> is HORIZON_READ, HORIZON_WRITE or SOROBAN_RPC and <SETTING> is
 * FAILURE_THRESHOLD, RECOVERY_MS, SUCCESS_THRESHOLD or HALF_OPEN_MAX_PROBES.
 * Missing or invalid values fall back to the defaults below, which match the
 * thresholds these circuits used before they became configurable.
 */

export type StellarRpcDependency = 'horizon-read' | 'horizon-write' | 'soroban-rpc';

export const STELLAR_RPC_DEPENDENCIES: readonly StellarRpcDependency[] = [
  'horizon-read',
  'horizon-write',
  'soroban-rpc',
];

/** Circuit names, kept identical to the names already used in metrics and admin endpoints. */
export const STELLAR_RPC_CIRCUIT_NAMES: Record<StellarRpcDependency, string> = {
  'horizon-read': 'stellar-horizon-read',
  'horizon-write': 'stellar-horizon-write',
  'soroban-rpc': 'soroban-rpc',
};

/** Upstream service reported in dependency-unavailable errors. */
export const STELLAR_RPC_UPSTREAM: Record<StellarRpcDependency, 'horizon' | 'soroban-rpc'> = {
  'horizon-read': 'horizon',
  'horizon-write': 'horizon',
  'soroban-rpc': 'soroban-rpc',
};

export interface StellarRpcCircuitPolicy {
  /** Consecutive outage-class failures before the circuit opens. */
  failureThreshold: number;
  /** How long the circuit stays open before a probe is allowed. */
  recoveryTimeMs: number;
  /** Successful probes needed to close a half-open circuit. */
  successThreshold: number;
  /** Concurrent probes allowed while half-open. */
  halfOpenMaxProbes: number;
}

export const DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES: Record<StellarRpcDependency, StellarRpcCircuitPolicy> = {
  'horizon-read': { failureThreshold: 5, recoveryTimeMs: 30_000, successThreshold: 2, halfOpenMaxProbes: 1 },
  // Submissions tolerate more blips before blocking writes.
  'horizon-write': { failureThreshold: 8, recoveryTimeMs: 60_000, successThreshold: 2, halfOpenMaxProbes: 1 },
  'soroban-rpc': { failureThreshold: 5, recoveryTimeMs: 30_000, successThreshold: 2, halfOpenMaxProbes: 1 },
};

const SETTING_KEYS: Record<keyof StellarRpcCircuitPolicy, { suffix: string; min: number; max: number }> = {
  failureThreshold: { suffix: 'FAILURE_THRESHOLD', min: 1, max: 1_000 },
  recoveryTimeMs: { suffix: 'RECOVERY_MS', min: 100, max: 3_600_000 },
  successThreshold: { suffix: 'SUCCESS_THRESHOLD', min: 1, max: 100 },
  halfOpenMaxProbes: { suffix: 'HALF_OPEN_MAX_PROBES', min: 1, max: 100 },
};

export type ConfigReader = (key: string) => unknown;

export interface ResolvedStellarRpcCircuitPolicy {
  policy: StellarRpcCircuitPolicy;
  /** Config keys that were set but rejected (the default was used instead). */
  invalidKeys: string[];
}

function dependencyKeyPart(dependency: StellarRpcDependency): string {
  return dependency.replace(/-/g, '_').toUpperCase();
}

function parseBoundedInt(raw: unknown, min: number, max: number): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(value) || value < min || value > max) return undefined;
  return value;
}

/**
 * Resolves the policy for one dependency. A dependency-specific key wins over
 * the shared key; an invalid value is reported and ignored rather than thrown,
 * so a typo in config degrades to the safe default instead of crashing boot.
 */
export function resolveStellarRpcCircuitPolicy(
  dependency: StellarRpcDependency,
  read: ConfigReader = () => undefined,
): ResolvedStellarRpcCircuitPolicy {
  const policy = { ...DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES[dependency] };
  const invalidKeys: string[] = [];
  const depPart = dependencyKeyPart(dependency);

  for (const [field, spec] of Object.entries(SETTING_KEYS) as [keyof StellarRpcCircuitPolicy, (typeof SETTING_KEYS)[keyof StellarRpcCircuitPolicy]][]) {
    const keys = [`STELLAR_RPC_CIRCUIT_${depPart}_${spec.suffix}`, `STELLAR_RPC_CIRCUIT_${spec.suffix}`];
    for (const key of keys) {
      const raw = read(key);
      if (raw === undefined || raw === null || raw === '') continue;
      const parsed = parseBoundedInt(raw, spec.min, spec.max);
      if (parsed === undefined) {
        invalidKeys.push(key);
        continue;
      }
      policy[field] = parsed;
      break;
    }
  }

  return { policy, invalidKeys };
}

/** HTTP statuses that indicate an upstream outage rather than a bad request. */
const OUTAGE_STATUSES = new Set([408, 425, 429]);

function statusOf(error: unknown): number | undefined {
  const err = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } } | null;
  const candidate = err?.response?.status ?? err?.status ?? err?.statusCode;
  return typeof candidate === 'number' ? candidate : undefined;
}

/**
 * Whether an error from a Stellar RPC call should count against the circuit.
 * Network errors, timeouts, 5xx and throttling count; other 4xx responses
 * (unknown account, malformed or failed transaction) prove the dependency is
 * up and must not open the circuit.
 */
export function isStellarRpcOutage(error: unknown): boolean {
  const status = statusOf(error);
  if (status === undefined) return true;
  if (status >= 500) return true;
  if (OUTAGE_STATUSES.has(status)) return true;
  return status < 400;
}
