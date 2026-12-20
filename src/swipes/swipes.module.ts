import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Match } from '../matches/entities/match.entity';
import { User } from '../users/entities/user.entity';
import { Swipe } from './entities/swipe.entity';
import { SwipesController } from './swipes.controller';
import { SwipesService } from './swipes.service';

@Module({
  imports: [TypeOrmModule.forFeature([Swipe, Match, User])],
  controllers: [SwipesController],
  providers: [SwipesService],
})
export class SwipesModule {}
