import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryCardsService } from './discovery-cards.service';
import { DiscoveryService } from './discovery.service';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { Swipe } from './entities/swipe.entity';
import { CacheModule } from '../cache/cache.module';

@Module({
  imports: [
    CacheModule,
    ConfigModule,
    TypeOrmModule.forFeature([DiscoveryProfile, Swipe]),
  ],
  controllers: [DiscoveryController],
  providers: [DiscoveryService, DiscoveryCardsService],
  exports: [DiscoveryService, DiscoveryCardsService, TypeOrmModule],
})
export class DiscoveryModule {}
