import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Signal } from './entities/signal.entity';
import { CopiedPosition } from './entities/copied-position.entity';
import { PremiumSubscription } from './entities/premium-subscription.entity';
import { SignalsService } from './signals.service';
import { PremiumSignalService } from './premium-signal.service';
import { SignalsController } from './signals.controller';
import {
  SignalVersion,
  SignalVersionApproval,
} from './versions/entities/signal-version.entity';
import { SignalVersionService } from './versions/signal-version.service';
import { SignalVersionController } from './versions/signal-version.controller';
import { SignalDecay } from './decay-analysis/entities/signal-decay.entity';
import { DecayAnalyzerService } from './decay-analysis/decay-analyzer.service';
import { SignalPerformanceService } from './services/signal-performance.service';
import { SdexPriceService } from './services/sdex-price.service';
import { SignalPerformance } from './entities/signal-performance.entity';
import { AnalyzeSignalDecayJob } from './decay-analysis/jobs/analyze-signal-decay.job';
import { CacheModule } from '../cache/cache.module';
import { SignalQuotaService } from './quota/signal-quota.service';
import { ProviderIngestionQuotaService } from './quota/provider-ingestion-quota.service';
import { ProviderIngestionQuotaInterceptor } from './quota/provider-ingestion-quota.interceptor';
import { SignalStatusSubscriber } from '../common/subscribers/signal-status.subscriber';
import { SignalSourceAttribution } from './attribution/signal-source-attribution.entity';
import { SignalSourceAttributionService } from './attribution/signal-source-attribution.service';
import { SignalSourceAttributionController } from './attribution/signal-source-attribution.controller';
import { SignalCorrectionEvent } from './corrections/signal-correction-event.entity';
import { SignalCorrectionService } from './corrections/signal-correction.service';
import { SignalCorrectionController } from './corrections/signal-correction.controller';
import { ProviderPerformanceWindowSnapshot } from './performance-snapshots/provider-performance-window-snapshot.entity';
import { ProviderPerformanceSnapshotService } from './performance-snapshots/provider-performance-snapshot.service';
import { GenerateProviderPerformanceSnapshotsJob } from './performance-snapshots/generate-provider-performance-snapshots.job';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Signal,
      CopiedPosition,
      PremiumSubscription,
      SignalVersion,
      SignalVersionApproval,
      SignalDecay,
      SignalPerformance,
      SignalSourceAttribution,
      SignalCorrectionEvent,
      ProviderPerformanceWindowSnapshot,
    ]),
    CacheModule,
    BullModule.registerQueueAsync({
      name: 'signal-tracking',
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        redis: {
          host: configService.get<string>('redis.host') ?? 'localhost',
          port: configService.get<number>('redis.port') ?? 6379,
          password: configService.get<string>('redis.password'),
          db: configService.get<number>('redis.db') ?? 0,
        },
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
          removeOnComplete: 100,
          removeOnFail: 50,
        },
      }),
    }),
  ],
  providers: [
    SignalsService,
    PremiumSignalService,
    SignalVersionService,
    DecayAnalyzerService,
    SignalPerformanceService,
    SdexPriceService,
    AnalyzeSignalDecayJob,
    SignalQuotaService,
    ProviderIngestionQuotaService,
    ProviderIngestionQuotaInterceptor,
    SignalStatusSubscriber,
    SignalSourceAttributionService,
    SignalCorrectionService,
    ProviderPerformanceSnapshotService,
    GenerateProviderPerformanceSnapshotsJob,
  ],
  controllers: [
    SignalsController,
    SignalVersionController,
    SignalSourceAttributionController,
    SignalCorrectionController,
  ],
  exports: [
    SignalsService,
    PremiumSignalService,
    SignalVersionService,
    DecayAnalyzerService,
    SignalPerformanceService,
    SdexPriceService,
    SignalQuotaService,
    ProviderIngestionQuotaService,
    SignalSourceAttributionService,
    SignalCorrectionService,
    ProviderPerformanceSnapshotService,
    TypeOrmModule,
  ],
})
export class SignalsModule {}
