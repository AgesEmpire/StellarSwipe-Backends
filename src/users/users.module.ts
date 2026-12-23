import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { UserPreference } from './entities/user-preference.entity';
import { Session } from './entities/session.entity';
import { UserRole } from '../authorization/entities/user-role.entity';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { AvatarService } from './avatar/avatar.service';
import { StorageModule } from '../storage/storage.module';
import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import { RetentionPurgeService } from '../privacy/retention-purge.service';
import { AccountDeletionService } from './account-deletion.service';

@Module({
  imports: [TypeOrmModule.forFeature([User, UserPreference, Session, UserRole]), StorageModule],
  controllers: [UsersController],
  providers: [UsersService, AvatarService, CacheInvalidationService, RetentionPurgeService, AccountDeletionService],
  exports: [UsersService, TypeOrmModule],
})
export class UsersModule { }
