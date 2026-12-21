import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeaderboardPeriod } from './leaderboard-query.dto';

export class AdjustScoreDto {
  @ApiProperty({ description: 'Provider whose leaderboard score is adjusted' })
  @IsUUID()
  providerId: string;

  @ApiProperty({ description: 'Leaderboard period the adjustment applies to' })
  @IsEnum(LeaderboardPeriod)
  period: LeaderboardPeriod;

  @ApiProperty({ description: 'Signed score delta to apply' })
  @Type(() => Number)
  @IsNumber()
  delta: number;

  @ApiProperty({ description: 'Mandatory justification for the adjustment' })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class ScoreAdjustmentQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  providerId?: string;

  @ApiPropertyOptional({ enum: LeaderboardPeriod })
  @IsOptional()
  @IsEnum(LeaderboardPeriod)
  period?: LeaderboardPeriod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  adminId?: string;
}
