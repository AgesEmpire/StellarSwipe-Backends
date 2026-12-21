import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { CursorPaginationDto } from '../../common/pagination/cursor-pagination.dto';
import { normalizeInterest } from '../entities/discovery-profile.entity';

const MIN_AGE = 18;
const MAX_AGE = 120;

/** Accepts `interests=a,b` as well as `interests=a&interests=b`. */
function parseInterests({ value }: { value: unknown }): unknown {
  const values = Array.isArray(value) ? value : [value];
  if (!values.every((item) => typeof item === 'string')) return value;

  const interests = values
    .flatMap((item: string) => item.split(','))
    .map(normalizeInterest)
    .filter(Boolean);
  return interests.length > 0 ? interests : undefined;
}

export class DiscoveryCardsQueryDto extends CursorPaginationDto {
  @ApiPropertyOptional({ description: 'Minimum age, inclusive', minimum: MIN_AGE, default: MIN_AGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_AGE)
  @Max(MAX_AGE)
  ageMin?: number = MIN_AGE;

  @ApiPropertyOptional({ description: 'Maximum age, inclusive', maximum: MAX_AGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_AGE)
  @Max(MAX_AGE)
  ageMax?: number;

  @ApiPropertyOptional({ description: 'Maximum distance from the current user, in kilometres' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  maxDistance?: number;

  @ApiPropertyOptional({
    description: 'Comma-separated interests; profiles sharing at least one are returned',
    type: String,
    example: 'hiking,music',
  })
  @IsOptional()
  @Transform(parseInterests)
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  interests?: string[];
}
