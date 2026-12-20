import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class MatchProfileDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  username!: string;

  @ApiPropertyOptional({ nullable: true })
  displayName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  avatarUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  bio?: string | null;
}

export class MatchResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  matchedAt!: Date;

  @ApiProperty({ type: MatchProfileDto, description: 'Profile of the current user' })
  user!: MatchProfileDto;

  @ApiProperty({ type: MatchProfileDto, description: 'Profile of the user they matched with' })
  matchedUser!: MatchProfileDto;
}
