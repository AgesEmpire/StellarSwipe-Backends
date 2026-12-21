import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthService } from '../auth.service';
import { GoogleOauthService } from './google-oauth.service';
import { GoogleProfile } from '../strategies/google.strategy';

@ApiTags('Auth - Google')
@Controller('auth/google')
export class GoogleAuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly googleOauthService: GoogleOauthService,
  ) {}

  @Get()
  @UseGuards(AuthGuard('google'))
  @ApiOperation({ summary: 'Redirect to Google consent screen' })
  login(): void {
    // Handled by passport redirect
  }

  @Get('callback')
  @UseGuards(AuthGuard('google'))
  @ApiOperation({ summary: 'Google OAuth2 callback — returns JWT pair' })
  async callback(@Req() req: Request) {
    const { user, isNew } = await this.googleOauthService.findOrCreateUser(
      req.user as GoogleProfile,
    );
    const tokens = await this.authService.completeLogin(user.id, {
      method: 'google',
      ipAddress: req.ip,
    });
    return { ...tokens, isNewUser: isNew };
  }
}
