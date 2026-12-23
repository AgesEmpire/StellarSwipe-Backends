import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryCardsService } from './discovery-cards.service';
import { DiscoveryService } from './discovery.service';
import { DiscoveryPreferencesController } from './discovery-preferences.controller';
import { DiscoveryPreferencesService } from './discovery-preferences.service';
import { UserModerationController } from './user-moderation.controller';
import { UserModerationService } from './user-moderation.service';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { DiscoveryPreference } from './entities/discovery-preference.entity';
import { Swipe } from './entities/swipe.entity';
import { UserBlock } from './entities/user-block.entity';
import { UserReport } from './entities/user-report.entity';
import { User } from '../users/entities/user.entity';
import { CacheModule } from '../cache/cache.module';

@Module({
  imports: [
    CacheModule,
    ConfigModule,
    TypeOrmModule.forFeature([
      DiscoveryProfile,
      DiscoveryPreference,
      Swipe,
      UserBlock,
      UserReport,
      User,
    ]),
  ],
  controllers: [
    DiscoveryController,
    DiscoveryPreferencesController,
    UserModerationController,
  ],
  providers: [
    DiscoveryService,
    DiscoveryCardsService,
    DiscoveryPreferencesService,
    UserModerationService,
  ],
  exports: [DiscoveryService, DiscoveryCardsService, TypeOrmModule],
})
export class DiscoveryModule {}
