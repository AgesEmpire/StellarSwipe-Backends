import { Body, Controller, Post } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AUTH_THROTTLE } from '../../common/decorators/rate-limit.decorator';
import { RefreshTokenService } from './refresh-token.service';
import { RejectDuplicateJsonKeys } from '../../common/decorators/reject-duplicate-json-keys.decorator';

class IssueTokenDto {
  @ApiProperty()
  userId: string;
}

class RefreshTokenDto {
  @ApiProperty()
  refreshToken: string;
}

class RevokeTokenDto {
  @ApiProperty()
  refreshToken: string;
}

@ApiTags('auth')
@Controller('auth/refresh-token')
@Throttle(AUTH_THROTTLE)
@RejectDuplicateJsonKeys()
export class RefreshTokenController {
  constructor(private readonly refreshTokenService: RefreshTokenService) {}

  @Post('issue')
  issue(@Body() dto: IssueTokenDto) {
    return this.refreshTokenService.issue(dto.userId);
  }

  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto) {
    return this.refreshTokenService.refresh(dto.refreshToken);
  }

  @Post('revoke')
  revoke(@Body() dto: RevokeTokenDto) {
    this.refreshTokenService.revoke(dto.refreshToken);
    return { revoked: true };
  }
}
