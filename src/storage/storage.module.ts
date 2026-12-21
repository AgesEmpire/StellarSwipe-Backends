import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { STORAGE_PROVIDER, StorageProvider } from './storage-provider.interface';
import { LOCAL_UPLOADS_DIR, LocalStorageProvider } from './local-storage.provider';
import { S3StorageProvider } from './s3-storage.provider';

/**
 * Exposes StorageProvider via DI token: S3 when S3_BUCKET is set, otherwise
 * the local ./uploads directory for development.
 */
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: STORAGE_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): StorageProvider => {
        const publicBaseUrl = config.get<string>('STORAGE_PUBLIC_BASE_URL')?.replace(/\/+$/, '');
        const bucket = config.get<string>('S3_BUCKET');

        if (bucket) {
          return new S3StorageProvider({
            bucket,
            region: config.get<string>('S3_REGION') || 'us-east-1',
            accessKeyId: config.get<string>('AWS_ACCESS_KEY_ID'),
            secretAccessKey: config.get<string>('AWS_SECRET_ACCESS_KEY'),
            sessionToken: config.get<string>('AWS_SESSION_TOKEN'),
            publicBaseUrl,
          });
        }

        if (!['development', 'test'].includes(process.env.NODE_ENV || 'development')) {
          new Logger('StorageModule').warn(
            'S3_BUCKET is not set: uploaded files are stored on the local disk',
          );
        }
        return new LocalStorageProvider(
          LOCAL_UPLOADS_DIR,
          publicBaseUrl || `http://localhost:${process.env.PORT || 3000}/uploads`,
        );
      },
    },
  ],
  exports: [STORAGE_PROVIDER],
})
export class StorageModule {}
