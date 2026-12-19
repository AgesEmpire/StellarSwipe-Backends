import * as crypto from 'crypto';

/**
 * #1615 — Timestamped signatures over the exact delivered body, using the
 * receiving endpoint's own secret.
 *
 * Every outbound delivery carries:
 *
 *   X-StellarSwipe-Timestamp:          1734606000
 *   X-StellarSwipe-Webhook-Signature:  t=1734606000,v1=<hex>[,v1=<hex>]
 *
 * where each `v1` is HMAC-SHA256(endpointSecret, `${t}.${rawBody}`) as
 * lowercase hex, and `rawBody` is the byte-for-byte request body.
 *
 * Receivers should:
 *  1. Read the raw request body before any JSON parsing.
 *  2. Reject timestamps outside their tolerance (default 300 s) — this stops
 *     a captured request from being replayed later.
 *  3. Recompute the HMAC with their secret and compare it in constant time
 *     against every `v1` value; any match is valid.
 *
 * During a secret rotation the header carries one `v1` per active secret
 * (new and current), so a receiver holding either secret keeps verifying
 * until the rotation is finalized.
 *
 * Secrets never leave this module except as HMAC keys: nothing here logs,
 * throws or returns a secret.
 */

export const WEBHOOK_TIMESTAMP_HEADER = 'X-StellarSwipe-Timestamp';
export const WEBHOOK_BODY_SIGNATURE_HEADER = 'X-StellarSwipe-Webhook-Signature';
export const WEBHOOK_BODY_SIGNATURE_SCHEME = 'v1';
export const DEFAULT_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;

const HEX_SHA256 = /^[a-f0-9]{64}$/;

/** Endpoint secret state as stored on a webhook registration. */
export interface EndpointSecretState {
  secret: string;
  nextSecret?: string | null;
  rotationStartedAt?: Date | null;
  rotationFinalizesAt?: Date | null;
}

export interface SignedWebhookHeaders {
  [WEBHOOK_TIMESTAMP_HEADER]: string;
  [WEBHOOK_BODY_SIGNATURE_HEADER]: string;
}

export type WebhookSignatureFailure =
  | 'NO_SECRETS'
  | 'MISSING_HEADER'
  | 'MALFORMED_HEADER'
  | 'STALE_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'SIGNATURE_MISMATCH';

export type WebhookSignatureVerification =
  | { valid: true; timestamp: number; matchedSecretIndex: number }
  | { valid: false; reason: WebhookSignatureFailure };

/** The exact string sent as the request body; sign and send this, never re-serialize. */
export function serializeWebhookBody(payload: unknown): string {
  return JSON.stringify(payload);
}

export function unixSeconds(date: Date = new Date()): number {
  return Math.floor(date.getTime() / 1000);
}

/**
 * Secrets that sign deliveries to this endpoint right now. Outside a
 * rotation it is the current secret. Once a rotation has started and until
 * it is finalized (nextSecret cleared), both the new and the current secret
 * sign, new first, so receivers can switch at any point in the overlap.
 */
export function endpointSigningSecrets(endpoint: EndpointSecretState, now: Date = new Date()): string[] {
  const secrets: string[] = [];
  const rotating =
    !!endpoint.nextSecret &&
    (!endpoint.rotationStartedAt || now.getTime() >= new Date(endpoint.rotationStartedAt).getTime());

  if (rotating) secrets.push(endpoint.nextSecret as string);
  if (endpoint.secret && !secrets.includes(endpoint.secret)) secrets.push(endpoint.secret);
  return secrets;
}

function hmacHex(secret: string, timestamp: number, rawBody: string | Buffer): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
}

/** Builds the `t=…,v1=…` header value for `rawBody`. */
export function signWebhookBody(rawBody: string | Buffer, secrets: string[], timestamp: number): string {
  const usable = secrets.filter((s) => typeof s === 'string' && s.length > 0);
  if (usable.length === 0) {
    throw new Error('Cannot sign webhook body: endpoint has no signing secret');
  }
  if (!Number.isInteger(timestamp) || timestamp < 0) {
    throw new Error('Cannot sign webhook body: timestamp must be a non-negative integer of seconds');
  }
  const signatures = usable.map((secret) => `${WEBHOOK_BODY_SIGNATURE_SCHEME}=${hmacHex(secret, timestamp, rawBody)}`);
  return [`t=${timestamp}`, ...signatures].join(',');
}

/** Headers for one delivery to one endpoint. */
export function buildSignedWebhookHeaders(
  rawBody: string,
  endpoint: EndpointSecretState,
  now: Date = new Date(),
): SignedWebhookHeaders {
  const timestamp = unixSeconds(now);
  return {
    [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
    [WEBHOOK_BODY_SIGNATURE_HEADER]: signWebhookBody(rawBody, endpointSigningSecrets(endpoint, now), timestamp),
  };
}

interface ParsedHeader {
  timestamp: number;
  signatures: string[];
}

function parseSignatureHeader(header: string): ParsedHeader | null {
  let timestamp: number | undefined;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const index = part.indexOf('=');
    if (index <= 0) return null;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    if (key === 't') {
      if (timestamp !== undefined || !/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === WEBHOOK_BODY_SIGNATURE_SCHEME) {
      if (!HEX_SHA256.test(value)) return null;
      signatures.push(value);
    }
    // Unknown schemes are ignored so new ones can be added without breaking receivers.
  }

  if (timestamp === undefined || signatures.length === 0) return null;
  return { timestamp, signatures };
}

export interface VerifyWebhookBodyOptions {
  rawBody: string | Buffer;
  signatureHeader: string | undefined | null;
  /** Every secret the receiver currently accepts (e.g. old and new during rotation). */
  secrets: string[];
  toleranceSeconds?: number;
  now?: Date;
}

/**
 * Receiver-side verification. Checks the timestamp window first, then the
 * HMAC over the exact raw body, comparing in constant time. Returns a reason
 * code instead of throwing.
 */
export function verifyWebhookBodySignature(options: VerifyWebhookBodyOptions): WebhookSignatureVerification {
  const secrets = (options.secrets ?? []).filter((s) => typeof s === 'string' && s.length > 0);
  if (secrets.length === 0) return { valid: false, reason: 'NO_SECRETS' };
  if (!options.signatureHeader) return { valid: false, reason: 'MISSING_HEADER' };

  const parsed = parseSignatureHeader(options.signatureHeader);
  if (!parsed) return { valid: false, reason: 'MALFORMED_HEADER' };

  const tolerance = options.toleranceSeconds ?? DEFAULT_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS;
  const nowSeconds = unixSeconds(options.now ?? new Date());
  if (parsed.timestamp < nowSeconds - tolerance) return { valid: false, reason: 'STALE_TIMESTAMP' };
  if (parsed.timestamp > nowSeconds + tolerance) return { valid: false, reason: 'FUTURE_TIMESTAMP' };

  for (let i = 0; i < secrets.length; i++) {
    const expected = Buffer.from(hmacHex(secrets[i], parsed.timestamp, options.rawBody), 'hex');
    for (const candidate of parsed.signatures) {
      const provided = Buffer.from(candidate, 'hex');
      if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) {
        return { valid: true, timestamp: parsed.timestamp, matchedSecretIndex: i };
      }
    }
  }
  return { valid: false, reason: 'SIGNATURE_MISMATCH' };
}
