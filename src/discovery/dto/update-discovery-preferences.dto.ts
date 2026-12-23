import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  DISCOVERY_GENDERS,
  DiscoveryGender,
  MAX_AGE,
  MIN_AGE,
} from '../entities/discovery-profile.entity';

const MAX_DISTANCE_KM = 20000;

/**
 * PATCH body. Omitted fields keep their stored value. `null` clears a nullable
 * filter (ageMax, maxDistance, gender); ageMin cannot be cleared.
 */
export class UpdateDiscoveryPreferencesDto {
  @ApiPropertyOptional({ minimum: MIN_AGE, maximum: MAX_AGE })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(MIN_AGE)
  @Max(MAX_AGE)
  ageMin?: number;

  @ApiPropertyOptional({ minimum: MIN_AGE, maximum: MAX_AGE, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(MIN_AGE)
  @Max(MAX_AGE)
  ageMax?: number | null;

  @ApiPropertyOptional({ description: 'Kilometres', maximum: MAX_DISTANCE_KM, nullable: true })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(MAX_DISTANCE_KM)
  maxDistance?: number | null;

  @ApiPropertyOptional({ enum: DISCOVERY_GENDERS, nullable: true })
  @IsOptional()
  @IsIn(DISCOVERY_GENDERS)
  gender?: DiscoveryGender | null;
}
