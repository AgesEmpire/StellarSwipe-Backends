import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class AppleSignInDto {
  @ApiProperty({ description: 'Identity token (JWT) returned by Sign in with Apple' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  identityToken!: string;
}
