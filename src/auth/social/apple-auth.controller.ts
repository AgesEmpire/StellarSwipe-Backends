import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { AuthService } from '../auth.service';
import { AppleSignInDto } from '../dto/apple-sign-in.dto';
import { AUTH_THROTTLE, RateLimit, RateLimitTier } from '../../common/decorators/rate-limit.decorator';
import { AppleOauthService } from './apple-oauth.service';

@ApiTags('Auth - Apple')
@Controller('auth/apple')
@Throttle(AUTH_THROTTLE)
export class AppleAuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly appleOauthService: AppleOauthService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with Apple identity token — returns JWT pair' })
  @ApiResponse({ status: 200, description: 'Token pair issued; isNewUser is true on first Apple login' })
  @ApiResponse({ status: 401, description: 'Invalid or expired Apple identity token' })
  @ApiResponse({ status: 409, description: 'Unverified account already uses this email' })
  @ApiResponse({ status: 429, description: 'Too many requests — see Retry-After header' })
  @RateLimit({ tier: RateLimitTier.AUTH, limit: 10, window: 60 })
  async signIn(@Body() dto: AppleSignInDto, @Req() req: Request) {
    const identity = await this.appleOauthService.verifyIdentityToken(dto.identityToken);
    const { user, isNew } = await this.appleOauthService.findOrCreateUser(identity);
    const tokens = await this.authService.loginWithOAuth(user, 'apple', req);
    return { ...tokens, isNewUser: isNew };
  }
}
