import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { FeePriority, MAX_OPERATIONS_PER_TRANSACTION } from './fee-estimate';

export class FeeEstimateQueryDto {
  @ApiPropertyOptional({
    description: 'Number of operations the transaction will contain',
    minimum: 1,
    maximum: MAX_OPERATIONS_PER_TRANSACTION,
    default: 1,
    example: 3,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_OPERATIONS_PER_TRANSACTION)
  operations?: number;

  @ApiPropertyOptional({
    description: 'Inclusion priority: low = p10, medium = p50, high = p90 of recent fees charged',
    enum: ['low', 'medium', 'high'],
    default: 'medium',
  })
  @IsOptional()
  @IsIn(['low', 'medium', 'high'])
  priority?: FeePriority;
}
