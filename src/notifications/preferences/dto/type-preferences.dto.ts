import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, ValidateIf } from 'class-validator';

export class TypePreferencesDto {
  @ApiProperty({ description: 'Receive new match notifications', example: true })
  matches: boolean;

  @ApiProperty({ description: 'Receive new message notifications', example: true })
  messages: boolean;

  @ApiProperty({ description: 'Receive promotional notifications', example: true })
  promotions: boolean;
}

// ValidateIf (not IsOptional) so an explicit null is rejected rather than
// passed through to a NOT NULL column.
const isProvided = (_object: unknown, value: unknown): boolean => value !== undefined;

export class UpdateTypePreferencesDto {
  @ApiPropertyOptional({ description: 'Receive new match notifications' })
  @ValidateIf(isProvided)
  @IsBoolean()
  matches?: boolean;

  @ApiPropertyOptional({ description: 'Receive new message notifications' })
  @ValidateIf(isProvided)
  @IsBoolean()
  messages?: boolean;

  @ApiPropertyOptional({ description: 'Receive promotional notifications' })
  @ValidateIf(isProvided)
  @IsBoolean()
  promotions?: boolean;
}
