import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { User } from '../../users/entities/user.entity';
import { SocialConnection, SocialProvider } from './entities/social-connection.entity';
import { GoogleProfile } from '../strategies/google.strategy';

@Injectable()
export class GoogleOauthService {
  constructor(
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(SocialConnection)
    private readonly socialRepo: Repository<SocialConnection>,
  ) {}

  /**
   * Resolve the user for a Google identity:
   * 1. existing Google connection → its user
   * 2. existing account with same email → link Google identity to it
   * 3. otherwise → create a new user and link
   */
  async findOrCreateUser(profile: GoogleProfile): Promise<{ user: User; isNew: boolean }> {
    const connection = await this.socialRepo.findOne({
      where: { provider: SocialProvider.GOOGLE, providerId: profile.providerId },
      relations: ['user'],
    });
    if (connection?.user) return { user: connection.user, isNew: false };

    let isNew = false;
    let user = profile.email
      ? await this.userRepo.findOne({ where: { email: profile.email } })
      : null;

    if (!user) {
      const base = (profile.email?.split('@')[0] || 'google').replace(/[^a-zA-Z0-9_]/g, '');
      user = await this.userRepo.save(
        this.userRepo.create({
          username: `${base}_${crypto.randomBytes(3).toString('hex')}`,
          email: profile.email,
          displayName: profile.displayName?.slice(0, 100),
        }),
      );
      isNew = true;
    }

    await this.socialRepo.save(
      this.socialRepo.create({
        userId: user.id,
        provider: SocialProvider.GOOGLE,
        providerId: profile.providerId,
        displayName: profile.displayName,
        profileImageUrl: profile.avatarUrl,
        profileData: profile.raw,
      }),
    );

    return { user, isNew };
  }
}
