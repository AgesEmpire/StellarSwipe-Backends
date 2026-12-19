import { IsEnum, IsNotEmpty, IsUUID } from 'class-validator';
import { SwipeDirection } from '../entities/swipe.entity';

export class CreateSwipeDto {
  @IsUUID()
  @IsNotEmpty()
  swiperId!: string;

  @IsUUID()
  @IsNotEmpty()
  targetId!: string;

  @IsEnum(SwipeDirection)
  @IsNotEmpty()
  direction!: SwipeDirection;
}
