import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import { join, dirname } from 'path';
import {
  SignedUrlOptions,
  StorageProvider,
  UploadResult,
} from './storage-provider.interface';

/** Root directory for locally stored files. */
export const LOCAL_UPLOADS_DIR = join(process.cwd(), 'uploads');

/**
 * Filesystem-backed StorageProvider for local dev and tests. Cloud
 * environments use S3StorageProvider instead (see StorageModule).
 */
@Injectable()
export class LocalStorageProvider implements StorageProvider {
  private readonly logger = new Logger(LocalStorageProvider.name);
  private readonly rootDir: string;

  constructor(
    rootDir = LOCAL_UPLOADS_DIR,
    private readonly publicBaseUrl = 'http://localhost:3000/uploads',
  ) {
    this.rootDir = rootDir;
  }

  async upload(
    key: string,
    data: Buffer | NodeJS.ReadableStream,
    contentType?: string,
  ): Promise<UploadResult> {
    const targetPath = this.resolvePath(key);
    await fs.mkdir(dirname(targetPath), { recursive: true });

    const buffer = Buffer.isBuffer(data) ? data : await this.streamToBuffer(data);
    await fs.writeFile(targetPath, buffer);

    this.logger.log(`Uploaded ${key} (${buffer.length} bytes, type=${contentType ?? 'unknown'})`);

    return { key, url: await this.getSignedUrl(key), size: buffer.length };
  }

  async getSignedUrl(key: string, options?: SignedUrlOptions): Promise<string> {
    const ttl = options?.expiresInSeconds ?? 900;
    const expiresAt = Date.now() + ttl * 1000;
    return `local://${this.resolvePath(key)}?expires=${expiresAt}`;
  }

  getPublicUrl(key: string): string {
    return `${this.publicBaseUrl}/${key}`;
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolvePath(key));
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolvePath(key));
      return true;
    } catch {
      return false;
    }
  }

  private resolvePath(key: string): string {
    return join(this.rootDir, key);
  }

  private async streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
}
