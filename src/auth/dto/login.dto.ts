import { IsEmail, IsNotEmpty, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SanitizeEmail } from '../../common/sanitizers/input.sanitizer';

export class LoginDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail({}, { message: 'email must be a valid email address' })
  @SanitizeEmail()
  email!: string;

  @ApiProperty({ example: 'Password123!' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128, { message: 'password must not exceed 128 characters' })
  password!: string;

  /** Required when 2FA is enabled on the account (or provide backupCode). */
  @IsOptional()
  @IsString()
  @Length(6, 6)
  totpCode?: string;

  @IsOptional()
  @IsString()
  @Length(10, 10)
  backupCode?: string;
}
