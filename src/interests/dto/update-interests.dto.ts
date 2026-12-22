import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

export const MAX_USER_INTERESTS = 10;

export class UpdateInterestsDto {
  @ApiProperty({
    type: [String],
    maxItems: MAX_USER_INTERESTS,
    description:
      'IDs of the selected interests; replaces the current selection',
  })
  @IsArray()
  @ArrayMaxSize(MAX_USER_INTERESTS)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  interestIds!: string[];
}
