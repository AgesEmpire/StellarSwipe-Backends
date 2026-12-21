import { ApiProperty } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class ReorderPhotosDto {
  @ApiProperty({
    type: [String],
    description: 'Every photo ID of the user, in the desired order',
  })
  @IsArray()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  photoIds!: string[];
}
