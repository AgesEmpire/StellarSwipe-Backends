import { Logger } from '@nestjs/common';
import { createHash, createHmac } from 'crypto';
import {
  SignedUrlOptions,
  StorageProvider,
  UploadResult,
} from './storage-provider.interface';

export interface S3StorageOptions {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Base URL objects are publicly served from (e.g. a CDN). Defaults to the bucket URL. */
  publicBaseUrl?: string;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';
const REQUEST_TIMEOUT_MS = 30_000;

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer =>
  createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding, as required by Signature Version 4. */
const encode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * S3-backed StorageProvider. Talks to the S3 REST API directly and signs
 * requests with AWS Signature Version 4, so no AWS SDK dependency is needed.
 */
export class S3StorageProvider implements StorageProvider {
  private readonly logger = new Logger(S3StorageProvider.name);
  private readonly host: string;

  constructor(private readonly options: S3StorageOptions) {
    if (!options.accessKeyId || !options.secretAccessKey) {
      throw new Error('S3 storage requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY');
    }
    this.host = `${options.bucket}.s3.${options.region}.amazonaws.com`;
  }

  async upload(
    key: string,
    data: Buffer | NodeJS.ReadableStream,
    contentType = 'application/octet-stream',
  ): Promise<UploadResult> {
    const body = Buffer.isBuffer(data) ? data : await this.streamToBuffer(data);
    const response = await this.request('PUT', key, body, contentType);
    await this.assertOk(response, 'upload', key);
    this.logger.log(`Uploaded ${key} (${body.length} bytes, type=${contentType})`);

    return { key, url: await this.getSignedUrl(key), size: body.length };
  }

  async getSignedUrl(key: string, options?: SignedUrlOptions): Promise<string> {
    const { amzDate, scope } = this.signingContext();
    const params: Record<string, string> = {
      'X-Amz-Algorithm': ALGORITHM,
      'X-Amz-Credential': `${this.options.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(options?.expiresInSeconds ?? 900),
      'X-Amz-SignedHeaders': 'host',
    };
    if (this.options.sessionToken) {
      params['X-Amz-Security-Token'] = this.options.sessionToken;
    }
    if (options?.contentType) {
      params['response-content-type'] = options.contentType;
    }

    const query = Object.keys(params)
      .sort()
      .map((name) => `${encode(name)}=${encode(params[name])}`)
      .join('&');
    const path = this.objectPath(key);
    const canonicalRequest = [
      'GET',
      path,
      query,
      `host:${this.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const signature = this.sign(canonicalRequest, amzDate, scope);
    return `https://${this.host}${path}?${query}&X-Amz-Signature=${signature}`;
  }

  getPublicUrl(key: string): string {
    return `${this.options.publicBaseUrl || `https://${this.host}`}${this.objectPath(key)}`;
  }

  async delete(key: string): Promise<void> {
    const response = await this.request('DELETE', key);
    if (response.status !== 404) {
      await this.assertOk(response, 'delete', key);
    }
  }

  async exists(key: string): Promise<boolean> {
    const response = await this.request('HEAD', key);
    if (response.status === 404) {
      return false;
    }
    await this.assertOk(response, 'head', key);
    return true;
  }

  private request(
    method: 'PUT' | 'DELETE' | 'HEAD',
    key: string,
    body?: Buffer,
    contentType?: string,
  ): Promise<Response> {
    const { amzDate, scope } = this.signingContext();
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = {
      host: this.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      headers['content-type'] = contentType;
    }
    if (this.options.sessionToken) {
      headers['x-amz-security-token'] = this.options.sessionToken;
    }

    const path = this.objectPath(key);
    const names = Object.keys(headers).sort();
    const signedHeaders = names.join(';');
    const canonicalRequest = [
      method,
      path,
      '',
      names.map((name) => `${name}:${headers[name]}\n`).join(''),
      signedHeaders,
      payloadHash,
    ].join('\n');
    const signature = this.sign(canonicalRequest, amzDate, scope);

    // fetch derives the Host header from the URL and does not allow setting it.
    const { host: _host, ...requestHeaders } = headers;
    return fetch(`https://${this.host}${path}`, {
      method,
      headers: {
        ...requestHeaders,
        authorization:
          `${ALGORITHM} Credential=${this.options.accessKeyId}/${scope}, ` +
          `SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  private signingContext(): { amzDate: string; scope: string } {
    const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    return { amzDate, scope: `${amzDate.slice(0, 8)}/${this.options.region}/s3/aws4_request` };
  }

  private sign(canonicalRequest: string, amzDate: string, scope: string): string {
    const stringToSign = [ALGORITHM, amzDate, scope, sha256(canonicalRequest)].join('\n');
    const signingKey = scope
      .split('/')
      .reduce<string | Buffer>((key, part) => hmac(key, part), `AWS4${this.options.secretAccessKey}`);
    return hmac(signingKey, stringToSign).toString('hex');
  }

  private objectPath(key: string): string {
    return `/${key.split('/').map(encode).join('/')}`;
  }

  private async assertOk(response: Response, operation: string, key: string): Promise<void> {
    if (!response.ok) {
      this.logger.error(
        `S3 ${operation} failed for ${key}: ${response.status} ${await response.text()}`,
      );
      throw new Error(`S3 ${operation} failed with status ${response.status}`);
    }
  }

  private async streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
}
