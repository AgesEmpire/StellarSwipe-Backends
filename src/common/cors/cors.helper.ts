import { CorsOptions } from 'cors';

export const ALLOWED_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
];
/** Request headers the API reads that browsers only send when explicitly allowed. */
export const ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Request-ID',
  'X-Correlation-ID',
  'Idempotency-Key',
  'If-None-Match',
  'X-API-Key',
  'X-Tenant-ID',
  'X-Trace-ID',
  'X-Withdrawal-OTP',
  'X-Client-SDK-Version',
  'X-SDK-Version',
  'X-Platform',
  'X-Timezone',
  'X-Currency',
  'X-User-Locale',
  'X-Custom-Lang',
];
/** Response headers readable by frontend code. */
export const EXPOSED_HEADERS = ['X-Request-ID', 'X-Correlation-ID'];

export function createCorsOptions(allowlist: string[] | string | undefined, credentials = true, env = 'development'): CorsOptions {
  const list = Array.isArray(allowlist) ? allowlist : typeof allowlist === 'string' ? allowlist.split(',') : [];

  const isProd = env === 'mainnet' || env === 'production';
  if (isProd && (!list || list.length === 0)) {
    throw new Error('CORS allowlist must be explicitly configured in production');
  }

  if (list.includes('*')) {
    if (isProd) {
      throw new Error('CORS wildcard origin is not allowed in production');
    }
    return { origin: true, credentials, methods: ALLOWED_METHODS, allowedHeaders: ALLOWED_HEADERS };
  }

  const originChecker = (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) return callback(null, true);
    if (list.includes(origin)) return callback(null, true);
    return callback(new Error(`Origin ${origin} not allowed by CORS`));
  };

  return { origin: originChecker, credentials, methods: ALLOWED_METHODS, allowedHeaders: ALLOWED_HEADERS };
}
