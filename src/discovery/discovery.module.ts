import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryCardsService } from './discovery-cards.service';
import { DiscoveryService } from './discovery.service';
import { DiscoveryPreferencesController } from './discovery-preferences.controller';
import { DiscoveryPreferencesService } from './discovery-preferences.service';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { DiscoveryPreference } from './entities/discovery-preference.entity';
import { Swipe } from './entities/swipe.entity';
import { CacheModule } from '../cache/cache.module';

@Module({
  imports: [
    CacheModule,
    ConfigModule,
    TypeOrmModule.forFeature([DiscoveryProfile, DiscoveryPreference, Swipe]),
  ],
  controllers: [DiscoveryController, DiscoveryPreferencesController],
  providers: [DiscoveryService, DiscoveryCardsService, DiscoveryPreferencesService],
  exports: [DiscoveryService, DiscoveryCardsService, TypeOrmModule],
})
export class DiscoveryModule {}
