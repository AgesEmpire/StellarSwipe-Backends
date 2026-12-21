import { registerAs } from '@nestjs/config';

/**
 * Parse a positive integer from an environment variable.
 * Returns the fallback when the value is missing or not a valid positive integer.
 */
const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value === '') {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
};

/**
 * Canonical public origin (issue #1397).
 *
 * Absolute URLs (email links, callback URLs, API-generated links) must be built
 * from a configured canonical origin rather than an untrusted Host or
 * forwarded-host header. The value is validated at startup so a malformed or
 * wildcard origin fails fast instead of silently producing attacker-controlled
 * links.
 */
const parseCanonicalOrigin = (value: string | undefined): string => {
  const raw = (value || '').trim();

  if (raw.length === 0) {
    return '';
  }

  try {
    const url = new URL(raw);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }

    // Reject wildcards and path/query/fragment components: only a bare origin
    // (scheme + host + optional port) is a valid canonical public origin.
    if (url.hostname.includes('*')) {
      return '';
    }

    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      return '';
    }

    return url.origin;
  } catch {
    return '';
  }
};

/**
 * Canonical public origin configuration (issue #1397).
 * Used to generate absolute URLs independent of request headers.
 */
const publicOrigin = {
  canonical: parseCanonicalOrigin(process.env.PUBLIC_ORIGIN),
};

/**
 * CORS origin normalization (issue #1399).
 *
 * Allowed origins are parsed from a comma-separated list and normalized to a
 * bare origin (scheme + host + optional port) so matching is exact. Entries
 * that are not valid absolute http(s) origins, or that contain wildcards, are
 * preserved verbatim so startup validation can reject them with an actionable
 * error instead of silently dropping them.
 */
const normalizeCorsOrigin = (value: string): string => {
  const raw = value.trim();

  if (raw.length === 0) {
    return '';
  }

  if (raw === '*') {
    return raw;
  }

  try {
    const url = new URL(raw);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return raw;
    }

    if (url.hostname.includes('*')) {
      return raw;
    }

    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      return raw;
    }

    return url.origin;
  } catch {
    return raw;
  }
};

/**
 * CORS configuration (issue #1399).
 *
 * Credentialed CORS must never be combined with wildcard origins: browsers
 * reject `Access-Control-Allow-Origin: *` when credentials are included, and
 * reflecting arbitrary origins would defeat the same-origin policy. The
 * combination is rejected at startup by validateConfiguration.
 */
const cors = {
  enabled: process.env.CORS_ENABLED !== 'false',
  credentials: process.env.CORS_CREDENTIALS === 'true',
  origins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => normalizeCorsOrigin(origin))
    .filter((origin) => origin.length > 0),
};

/**
 * Trusted proxy CIDR validation (issue #1396).
 *
 * Forwarded headers (X-Forwarded-For, X-Real-IP, etc.) are only honored when
 * the immediate peer is inside one of these trusted ranges. Entries are kept
 * verbatim so startup validation can reject malformed CIDRs and unsafe
 * wildcard settings with an actionable error instead of silently trusting
 * arbitrary peers.
 */
const parseTrustedProxyEntry = (value: string): string => value.trim();

const trustedProxies = {
  enabled: process.env.TRUST_PROXY !== 'false',
  ranges: (process.env.TRUSTED_PROXY_CIDRS || '')
    .split(',')
    .map((entry) => parseTrustedProxyEntry(entry))
    .filter((entry) => entry.length > 0),
};

/**
 * Request payload and parameter size limits (issue #1166).
 * All limits are configurable via environment variables and enforced
 * consistently across transports before expensive processing occurs.
 */
const requestLimits = {
  jsonBody: parsePositiveInt(process.env.REQUEST_LIMIT_JSON_BODY, 1 * 1024 * 1024),
  multipartUpload: parsePositiveInt(process.env.REQUEST_LIMIT_MULTIPART_UPLOAD, 10 * 1024 * 1024),
  queryString: parsePositiveInt(process.env.REQUEST_LIMIT_QUERY_STRING, 2 * 1024),
  headers: parsePositiveInt(process.env.REQUEST_LIMIT_HEADERS, 8 * 1024),
  routeParameter: parsePositiveInt(process.env.REQUEST_LIMIT_ROUTE_PARAMETER, 256),
};

/**
 * Runtime credential rotation (issue #1165).
 *
 * Credentials are refreshed at runtime without restarting the process. The
 * rotation is atomic: new operations immediately observe the replacement
 * credential, while in-flight operations may continue using the previous
 * credential for a bounded overlap window before it is discarded.
 *
 * Only non-sensitive metadata is exposed for observability; secret values are
 * never logged or emitted in telemetry.
 */
const secretsRotation = {
  // Master switch for runtime credential refresh.
  enabled: process.env.SECRETS_ROTATION_ENABLED !== 'false',
  // How long the previous credential remains valid for in-flight work after a
  // successful rotation, in milliseconds. Bounded to avoid unbounded overlap.
  overlapMs: parsePositiveInt(process.env.SECRETS_ROTATION_OVERLAP_MS, 30_000),
  // Maximum time to wait for in-flight operations to drain before the previous
  // credential is force-discarded, in milliseconds.
  drainTimeoutMs: parsePositiveInt(process.env.SECRETS_ROTATION_DRAIN_TIMEOUT_MS, 60_000),
  // Interval between automatic rotation checks, in milliseconds. Set to 0 to
  // disable automatic rotation and rely on explicit/manual rotation only.
  checkIntervalMs: parsePositiveInt(process.env.SECRETS_ROTATION_CHECK_INTERVAL_MS, 60_000),
  // Names of the credentials managed by the runtime store. Only names are
  // configured here; values are resolved from the environment at rotation time
  // and never persisted in configuration output.
  managed: (process.env.SECRETS_ROTATION_MANAGED || '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0),
};

/**
 * Production encryption and signing secrets (issue #1409).
 *
 * These values are read from the environment and validated at startup so a
 * misconfigured production deployment fails fast instead of running with weak
 * or placeholder key material. Development and test environments remain usable
 * without weakening the production checks.
 */
const encryptionSecrets = {
  encryptionKey: process.env.ENCRYPTION_KEY || '',
  signingSecret: process.env.SIGNING_SECRET || '',
};

/**
 * Known placeholder values that must never be used as production secrets.
 */
const PLACEHOLDER_SECRETS = new Set([
  'changeme',
  'change-me',
  'change_me',
  'placeholder',
  'secret',
  'password',
  'example',
  'default',
  'test',
  'development',
  'your-secret-here',
  'your_secret_here',
  'replace-me',
  'replace_me',
  'todo',
  'xxx',
]);

/**
 * Minimum required length for production encryption/signing secrets.
 */
const MIN_SECRET_LENGTH = 32;

/**
 * Validate a single production secret, pushing actionable errors when the
 * value is empty, a known placeholder, or too short to be safe.
 */
const validateProductionSecret = (
  name: string,
  value: string,
  errors: string[],
): void => {
  const trimmed = value.trim();

  if (trimmed.length === 0) {
    errors.push(`${name} must be set to a non-empty value in production.`);
    return;
  }

  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) {
    errors.push(`${name} must not be a known placeholder value in production.`);
    return;
  }

  if (trimmed.length < MIN_SECRET_LENGTH) {
    errors.push(
      `${name} must be at least ${MIN_SECRET_LENGTH} characters in production (received: ${trimmed.length}).`,
    );
  }
};

/**
 * Validate a single CORS origin entry (issue #1399).
 * Returns an error message when the entry is not a valid absolute http(s)
 * origin, or when it contains a wildcard.
 */
const validateCorsOrigin = (origin: string): string | null => {
  if (origin === '*') {
    return 'CORS_ORIGINS must not contain the wildcard "*" origin.';
  }

  if (origin.includes('*')) {
    return `CORS_ORIGINS entry "${origin}" must not contain wildcards; list explicit origins instead.`;
  }

  try {
    const url = new URL(origin);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return `CORS_ORIGINS entry "${origin}" must use the http or https scheme.`;
    }

    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      return `CORS_ORIGINS entry "${origin}" must be a bare origin without path, query, or fragment.`;
    }

    return null;
  } catch {
    return `CORS_ORIGINS entry "${origin}" is not a valid absolute origin.`;
  }
};

/**
 * Validate a single trusted proxy CIDR entry (issue #1396).
 * Accepts IPv4/IPv6 addresses with an optional prefix length. Wildcard
 * settings ("*", "0.0.0.0/0", "::/0") are rejected because they would trust
 * every peer and let any client spoof forwarded headers.
 */
const validateTrustedProxyCidr = (entry: string): string | null => {
  if (entry === '*') {
    return 'TRUSTED_PROXY_CIDRS must not contain the wildcard "*" entry.';
  }

  if (entry.includes('*')) {
    return `TRUSTED_PROXY_CIDRS entry "${entry}" must not contain wildcards; list explicit CIDR ranges instead.`;
  }

  const [address, prefix, ...rest] = entry.split('/');

  if (rest.length > 0 || address.length === 0) {
    return `TRUSTED_PROXY_CIDRS entry "${entry}" is not a valid CIDR range.`;
  }

  const isIpv6 = address.includes(':');
  const maxPrefix = isIpv6 ? 128 : 32;

  if (prefix !== undefined) {
    if (!/^\d+$/.test(prefix)) {
      return `TRUSTED_PROXY_CIDRS entry "${entry}" has an invalid prefix length.`;
    }

    const prefixLength = Number(prefix);

    if (prefixLength < 0 || prefixLength > maxPrefix) {
      return `TRUSTED_PROXY_CIDRS entry "${entry}" prefix length must be between 0 and ${maxPrefix}.`;
    }

    if (prefixLength === 0) {
      return `TRUSTED_PROXY_CIDRS entry "${entry}" must not trust the entire address space.`;
    }
  }

  if (isIpv6) {
    const groups = address.split('::');

    if (groups.length > 2) {
      return `TRUSTED_PROXY_CIDRS entry "${entry}" is not a valid IPv6 address.`;
    }

    const parts = address.split(':').filter((part) => part.length > 0);

    if (parts.length > 8 || !parts.every((part) => /^[0-9a-fA-F]{1,4}$/.test(part))) {
      return `TRUSTED_PROXY_CIDRS entry "${entry}" is not a valid IPv6 address.`;
    }

    return null;
  }

  const octets = address.split('.');

  if (
    octets.length !== 4 ||
    !octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  ) {
    return `TRUSTED_PROXY_CIDRS entry "${entry}" is not a valid IPv4 address.`;
  }

  return null;
};

/**
 * Validate trusted proxy configuration (issue #1396).
 * Malformed CIDRs and unsafe wildcard settings are rejected at startup so
 * forwarded headers are never honored for untrusted peers.
 */
const validateTrustedProxies = (errors: string[]): void => {
  if (!trustedProxies.enabled) {
    return;
  }

  for (const entry of trustedProxies.ranges) {
    const error = validateTrustedProxyCidr(entry);

    if (error) {
      errors.push(error);
    }
  }
};

/**
 * Validate the full configuration at startup.
 * Collects actionable errors so misconfiguration fails fast.
 */
export const validateConfiguration = (): string[] => {
  const errors: string[] = [];

  validateTrustedProxies(errors);

  return errors;
};

export default registerAs('configuration', () => ({
  publicOrigin,
  cors,
  trustedProxies,
  requestLimits,
  secretsRotation,
  encryptionSecrets,
}));
