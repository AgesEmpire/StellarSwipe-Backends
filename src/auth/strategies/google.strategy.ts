import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { Profile, Strategy, VerifyCallback } from 'passport-google-oauth20';

export interface GoogleProfile {
  providerId: string;
  email?: string;
  displayName?: string;
  avatarUrl?: string;
  raw: Record<string, any>;
}

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(config: ConfigService) {
    super({
      clientID: config.get<string>('GOOGLE_CLIENT_ID') || 'not-configured',
      clientSecret: config.get<string>('GOOGLE_CLIENT_SECRET') || 'not-configured',
      callbackURL:
        config.get<string>('GOOGLE_CALLBACK_URL') ||
        'http://localhost:3000/api/v1/auth/google/callback',
      scope: ['email', 'profile'],
    });
  }

  validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): void {
    const google: GoogleProfile = {
      providerId: profile.id,
      email: profile.emails?.[0]?.value?.toLowerCase(),
      displayName: profile.displayName,
      avatarUrl: profile.photos?.[0]?.value,
      raw: profile._json as Record<string, any>,
    };
    done(null, google);
  }
}
