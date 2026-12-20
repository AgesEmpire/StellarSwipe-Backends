import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import { SwipeDirection } from '../entities/swipe.entity';

export class CreateSwipeDto {
  @ApiProperty({ description: 'UUID of the user being swiped on' })
  @IsUUID()
  targetId!: string;

  @ApiProperty({ enum: SwipeDirection })
  @IsEnum(SwipeDirection)
  direction!: SwipeDirection;
}
