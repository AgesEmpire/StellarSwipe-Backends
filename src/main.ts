import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import helmet from 'helmet';
import { AppModule } from './app.module';
import {
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  EXPOSED_HEADERS,
} from './common/cors/cors.helper';
import { HttpExceptionFilter } from './common/filters';
import {
  exitOnFatalError,
  installFatalErrorHandlers,
  LoggerService,
  setFatalErrorLogger,
} from './common/logger';
import { requestIdMiddleware } from './common/middleware/request-id.middleware';
import { LOCAL_UPLOADS_DIR } from './storage/local-storage.provider';
import { AVATAR_KEY_PREFIX } from './users/avatar/avatar.service';
import { setupSwagger } from './config/swagger.config';

const PROTECTED_HEADERS = ['authorization', 'host', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'];

const DEFAULT_MAX_JSON_DEPTH = 32;

const PRODUCTION_ENVIRONMENTS = ['production', 'mainnet'];

const STELLAR_NETWORKS: Record<string, { passphrase: string; horizonSuffix: string; sorobanSuffix: string }> = {
  testnet: {
    passphrase: 'Test SDF Network ; September 2015',
    horizonSuffix: 'horizon-testnet.stellar.org',
    sorobanSuffix: 'soroban-testnet.stellar.org',
  },
  mainnet: {
    passphrase: 'Public Global Stellar Network ; September 2015',
    horizonSuffix: 'horizon.stellar.org',
    sorobanSuffix: 'soroban.stellar.org',
  },
  futurenet: {
    passphrase: 'Test SDF Future Network ; October 2022',
    horizonSuffix: 'horizon-futurenet.stellar.org',
    sorobanSuffix: 'soroban-futurenet.stellar.org',
  },
};

function rejectAmbiguousHeaders(req: any, res: any, next: () => void): void {
  for (const name of PROTECTED_HEADERS) {
    const raw = req.headers[name];
    if (raw === undefined) {
      continue;
    }
    const values = Array.isArray(raw) ? raw : [raw];
    const normalized = values.map((v: string) => String(v).trim().toLowerCase());
    const hasConflict = normalized.some((v: string) => v !== normalized[0]);
    if (values.length > 1 || hasConflict) {
      res.status(400).json({
        statusCode: 400,
        error: 'Bad Request',
        message: `Duplicate or conflicting ${name} header is not allowed`,
      });
      return;
    }
  }
  next();
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

function isValidOriginPattern(origin: string): boolean {
  if (origin === '*') {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === origin;
  } catch {
    return false;
  }
}

function resolveCorsOptions(configService: ConfigService): CorsOptions {
  const credentials =
    String(configService.get<string | boolean>('CORS_CREDENTIALS') ?? '').toLowerCase() === 'true';
  const origins = parseAllowedOrigins(configService.get<string>('CORS_ORIGINS'));

  for (const origin of origins) {
    if (!isValidOriginPattern(origin)) {
      throw new Error(`Invalid CORS origin pattern: ${origin}`);
    }
  }

  const allowsAnyOrigin = origins.includes('*');
  if (
    allowsAnyOrigin &&
    PRODUCTION_ENVIRONMENTS.includes(
      configService.get<string>('NODE_ENV') ?? '',
    )
  ) {
    throw new Error('CORS wildcard origin is not allowed in production');
  }
  if (allowsAnyOrigin && credentials) {
    throw new Error('CORS wildcard origin cannot be combined with credentials');
  }

  if (origins.length === 0) {
    return { origin: false, credentials };
  }

  return {
    origin: allowsAnyOrigin ? '*' : origins,
    credentials,
    methods: ALLOWED_METHODS,
    allowedHeaders: ALLOWED_HEADERS,
    exposedHeaders: EXPOSED_HEADERS,
  };
}

function resolveMaxJsonDepth(configService: ConfigService): number {
  const configured = configService.get<string | number>('MAX_JSON_DEPTH');
  const raw = configured === undefined || configured === null ? undefined : String(configured);
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_MAX_JSON_DEPTH;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid MAX_JSON_DEPTH: ${raw} (expected a positive integer)`);
  }
  return parsed;
}

function exceedsMaxDepth(value: unknown, maxDepth: number, depth = 0): boolean {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (depth >= maxDepth) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => exceedsMaxDepth(item, maxDepth, depth + 1));
  }
  return Object.values(value as Record<string, unknown>).some((item) =>
    exceedsMaxDepth(item, maxDepth, depth + 1),
  );
}

function createJsonDepthGuard(maxDepth: number) {
  return function rejectDeepJson(req: any, res: any, next: () => void): void {
    const body = req.body;
    if (body === undefined || body === null) {
      next();
      return;
    }
    if (exceedsMaxDepth(body, maxDepth)) {
      res.status(400).json({
        statusCode: 400,
        error: 'Bad Request',
        message: `JSON body exceeds maximum nesting depth of ${maxDepth}`,
      });
      return;
    }
    next();
  };
}

/**
 * Resolve whether API documentation (OpenAPI JSON + interactive Swagger UI)
 * should be exposed for this deployment (#1406).
 *
 * Docs are served by default outside production and disabled by default in
 * production (mainnet), so production never exposes interactive documentation
 * unless DOCS_ENABLED says so explicitly. Invalid values fail fast at bootstrap.
 */
function resolveDocsEnabled(configService: ConfigService): boolean {
  const raw = configService.get<string | boolean>('app.docsEnabled');
  if (raw === undefined || raw === null || raw === '') {
    return !PRODUCTION_ENVIRONMENTS.includes(configService.get<string>('NODE_ENV') ?? '');
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }
  throw new Error(
    `Invalid configuration for app.docsEnabled: "${raw}". ` +
      'Expected one of: true, false, 1, 0, yes, no, on, off.',
  );
}

/**
 * Validate Stellar network configuration consistency at startup (#1635).
 *
 * Horizon, Soroban, the network passphrase, and the configured network name
 * must all agree. Mismatched or invalid combinations fail fast during
 * bootstrap so the service never talks to the wrong Stellar network.
 */
function validateStellarNetworkConfig(configService: ConfigService): void {
  const network = String(configService.get<string>('stellar.network') ?? '').trim().toLowerCase();
  const horizonUrl = String(configService.get<string>('stellar.horizonUrl') ?? '').trim();
  const sorobanUrl = String(configService.get<string>('stellar.sorobanUrl') ?? '').trim();
  const passphrase = String(configService.get<string>('stellar.networkPassphrase') ?? '').trim();

  const errors: string[] = [];

  if (!network) {
    errors.push('stellar.network is required (expected one of: testnet, mainnet, futurenet).');
  } else if (!STELLAR_NETWORKS[network]) {
    errors.push(
      `Invalid stellar.network: "${network}". Expected one of: ${Object.keys(STELLAR_NETWORKS).join(', ')}.`,
    );
  }

  const expected = STELLAR_NETWORKS[network];

  if (!horizonUrl) {
    errors.push('stellar.horizonUrl is required.');
  } else if (!isValidHttpUrl(horizonUrl)) {
    errors.push(`Invalid stellar.horizonUrl: "${horizonUrl}". Expected an http(s) URL.`);
  } else if (expected && !hostMatchesNetwork(horizonUrl, expected.horizonSuffix)) {
    errors.push(
      `stellar.horizonUrl host does not match configured network "${network}". ` +
        `Expected a host ending in "${expected.horizonSuffix}".`,
    );
  }

  if (!sorobanUrl) {
    errors.push('stellar.sorobanUrl is required.');
  } else if (!isValidHttpUrl(sorobanUrl)) {
    errors.push(`Invalid stellar.sorobanUrl: "${sorobanUrl}". Expected an http(s) URL.`);
  } else if (expected && !hostMatchesNetwork(sorobanUrl, expected.sorobanSuffix)) {
    errors.push(
      `stellar.sorobanUrl host does not match configured network "${network}". ` +
        `Expected a host ending in "${expected.sorobanSuffix}".`,
    );
  }

  if (!passphrase) {
    errors.push('stellar.networkPassphrase is required.');
  } else if (expected && passphrase !== expected.passphrase) {
    errors.push(
      `stellar.networkPassphrase does not match configured network "${network}". ` +
        'Check that the passphrase corresponds to the selected Stellar network.',
    );
  }

  if (errors.length > 0) {
    throw new Error(`Invalid Stellar network configuration:\n- ${errors.join('\n- ')}`);
  }
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function hostMatchesNetwork(url: string, expectedSuffix: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === expectedSuffix || host.endsWith(`.${expectedSuffix}`);
  } catch {
    return false;
  }
}

/**
 * Parse and validate the trusted-proxy CIDR list (#1396).
 *
 * Forwarded headers (X-Forwarded-For, X-Real-IP, Forwarded) are only honored
 * when the immediate peer address matches one of these ranges. Malformed
 * entries and unsafe wildcard settings fail fast at startup so a
 * misconfiguration can never silently trust arbitrary peers.
 */
function resolveTrustedProxyRanges(configService: ConfigService): string[] {
  const raw = configService.get<string | string[]>('app.trustedProxies');
  if (raw === undefined || raw === null || raw === '') {
    return [];
  }
  const entries = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((entry) => String(entry).trim())
    .filter((entry) => entry.length > 0);

  for (const entry of entries) {
    if (entry === '*' || entry === '0.0.0.0/0' || entry === '::/0') {
      throw new Error(
        `Unsafe trusted proxy setting: "${entry}". Wildcard trust is not allowed; specify explicit CIDR ranges.`,
      );
    }
    if (!isValidCidr(entry)) {
      throw new Error(`Invalid trusted proxy CIDR: "${entry}"`);
    }
  }
  return entries;
}

function isValidCidr(entry: string): boolean {
  const [address, prefix, ...rest] = entry.split('/');
  if (rest.length > 0 || prefix === undefined || prefix === '') {
    return false;
  }
  if (!/^\d+$/.test(prefix)) {
    return false;
  }
  const prefixLength = Number(prefix);
  if (address.includes(':')) {
    return isValidIpv6(address) && prefixLength >= 0 && prefixLength <= 128;
  }
  return isValidIpv4(address) && prefixLength >= 0 && prefixLength <= 32;
}

function isValidIpv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4) {
    return false;
  }
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const value = Number(part);
    return value >= 0 && value <= 255 && String(value) === part;
  });
}

function isValidIpv6(address: string): boolean {
  if (address.length === 0 || address.length > 45) {
    return false;
  }
  const doubleColonCount = (address.match(/::/g) ?? []).length;
  if (doubleColonCount > 1) {
    return false;
  }
  const groups = address.split(':');
  let groupCount = 0;
  for (const group of groups) {
    if (group === '') {
      continue;
    }
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) {
      return false;
    }
    groupCount += 1;
  }
  return doubleColonCount === 1 ? groupCount <= 7 : groupCount === 8;
}

function normalizePeerAddress(address: string | undefined): string {
  if (!address) {
    return '';
  }
  const trimmed = address.trim();
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:127.0.0.1) so it matches IPv4 ranges.
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

function ipv4ToInt(address: string): number {
  return address.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function isAddressInCidr(address: string, cidr: string): boolean {
  const [network, prefix] = cidr.split('/');
  const prefixLength = Number(prefix);
  if (network.includes(':')) {
    if (!address.includes(':')) {
      return false;
    }
    // Compare the leading groups covered by the prefix length.
    const addrGroups = expandIpv6(address);
    const netGroups = expandIpv6(network);
    if (!addrGroups || !netGroups) {
      return false;
    }
    let remaining = prefixLength;
    for (let i = 0; i < 8 && remaining > 0; i += 1) {
      const bits = Math.min(16, remaining);
      const mask = bits === 16 ? 0xffff : (0xffff << (16 - bits)) & 0xffff;
      if ((addrGroups[i] & mask) !== (netGroups[i] & mask)) {
        return false;
      }
      remaining -= bits;
    }
    return true;
  }
  if (!isValidIpv4(address)) {
    return false;
  }
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return (ipv4ToInt(address) & mask) === (ipv4ToInt(network) & mask);
}

function expandIpv6(address: string): number[] | null {
  const doubleColonCount = (address.match(/::/g) ?? []).length;
  if (doubleColonCount > 1) {
    return null;
  }
  const [head, tail] = address.split('::');
  const headGroups = head ? head.split(':').filter((g) => g !== '') : [];
  const tailGroups = tail ? tail.split(':').filter((g) => g !== '') : [];
  const missing = 8 - (headGroups.length + tailGroups.length);
  if (doubleColonCount === 0 && missing !== 0) {
    return null;
  }
  if (doubleColonCount === 1 && missing < 0) {
    return null;
  }
  const groups = [
    ...headGroups,
    ...Array(Math.max(0, missing)).fill('0'),
    ...tailGroups,
  ];
  if (groups.length !== 8) {
    return null;
  }
  return groups.map((g) => parseInt(g, 16));
}

async function bootstrap() {
  installFatalErrorHandlers();

  // Startup logs are held back until the Winston logger can write them.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const logger = app.get(LoggerService);
  app.useLogger(logger);
  setFatalErrorLogger(logger);

  const configService = app.get(ConfigService);

  validateStellarNetworkConfig(configService);

  const docsEnabled = resolveDocsEnabled(configService);
  const trustedProxies = resolveTrustedProxyRanges(configService);
  const maxJsonDepth = resolveMaxJsonDepth(configService);
  const corsOptions = resolveCorsOptions(configService);

  app.use(requestIdMiddleware);
  // Serve every route under /v1. To introduce v2, annotate the new handlers with
  // @Version('2') (see docs/API_VERSIONING.md); everything else stays on v1.
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  app.use(rejectAmbiguousHeaders);
  app.use(createJsonDepthGuard(maxJsonDepth));
  // Security headers (CSP, HSTS, etc.) on all responses
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // Swagger UI needs inline styles/scripts
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.enableCors(corsOptions);

  if (trustedProxies.length > 0) {
    const expressInstance = app.getHttpAdapter().getInstance();
    expressInstance.set('trust proxy', trustedProxies);
  }

  if (!configService.get<string>('S3_BUCKET')) {
    // Local storage only: expose avatars, never the rest of the uploads directory.
    app.useStaticAssets(join(LOCAL_UPLOADS_DIR, AVATAR_KEY_PREFIX), {
      prefix: `/uploads/${AVATAR_KEY_PREFIX}/`,
    });
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Registered here rather than as an APP_FILTER so it takes precedence over
  // filters provided by individual modules.
  app.useGlobalFilters(new HttpExceptionFilter());

  if (docsEnabled) {
    setupSwagger(app);
  }

  await app.listen(Number(configService.get<number>('PORT') ?? 3000));
}

bootstrap().catch((error) =>
  exitOnFatalError('Application failed to start', error),
);
