import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { SocialConnection, SocialProvider } from './entities/social-connection.entity';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
/** Apple rotates signing keys rarely; re-fetch the JWKS set at most hourly. */
const JWKS_MAX_AGE_MS = 60 * 60 * 1000;
/** Unknown `kid`s may trigger a re-fetch only this often, so forged tokens cannot hammer Apple. */
const JWKS_MIN_REFETCH_MS = 5 * 60 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 5000;

type AppleJwk = crypto.JsonWebKey & { kid?: string; alg?: string; use?: string };

export interface AppleIdentity {
  providerId: string;
  email?: string;
}

const invalidToken = () => new UnauthorizedException('Invalid Apple identity token');

@Injectable()
export class AppleOauthService {
  private jwks?: { fetchedAt: number; keys: AppleJwk[] };

  constructor(
    private readonly config: ConfigService,
    private readonly usersService: UsersService,
    @InjectRepository(SocialConnection)
    private readonly socialRepo: Repository<SocialConnection>,
  ) {}

  /**
   * Verifies an Apple identity token (RS256 JWT issued by Sign in with Apple):
   * signature against Apple's published JWKS, issuer, audience (this app's
   * Services ID / bundle ID), expiry and presence of the subject claim.
   */
  async verifyIdentityToken(identityToken: string): Promise<AppleIdentity> {
    const audience = this.config.get<string>('APPLE_CLIENT_ID');
    if (!audience) {
      throw new InternalServerErrorException('Apple Sign-In is not configured');
    }

    const parts = identityToken.split('.');
    if (parts.length !== 3) throw invalidToken();
    const [headerB64, payloadB64, signatureB64] = parts;

    let header: { alg?: unknown; kid?: unknown };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw invalidToken();
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw invalidToken();

    const jwk = await this.getSigningKey(header.kid);
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signatureOk = crypto.verify(
      'sha256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      Buffer.from(signatureB64, 'base64url'),
    );
    if (!signatureOk) throw invalidToken();

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (
      payload.iss !== APPLE_ISSUER ||
      payload.aud !== audience ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSeconds ||
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0
    ) {
      throw invalidToken();
    }

    return {
      providerId: payload.sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
    };
  }

  /**
   * Resolve the user for an Apple identity:
   * 1. existing Apple connection → its user
   * 2. existing account with the same email → link, but only if that email was verified
   *    (an unverified account could have been pre-registered by someone else)
   * 3. otherwise → create a new user and link
   */
  async findOrCreateUser(identity: AppleIdentity): Promise<{ user: User; isNew: boolean }> {
    const connection = await this.socialRepo.findOne({
      where: { provider: SocialProvider.APPLE, providerId: identity.providerId },
      relations: ['user'],
    });
    if (connection?.user) return { user: connection.user, isNew: false };

    let isNew = false;
    let user = identity.email ? await this.findUserByEmail(identity.email) : null;

    if (user) {
      if (!user.emailVerified) {
        throw new ConflictException(
          'An account with this email already exists. Sign in with your password to link Apple.',
        );
      }
    } else {
      const base = (identity.email?.split('@')[0] || 'apple').replace(/[^a-zA-Z0-9_]/g, '');
      user = await this.usersService.createUser({
        username: `${base}_${crypto.randomBytes(3).toString('hex')}`,
        email: identity.email,
      });
      isNew = true;
    }

    await this.socialRepo.save(
      this.socialRepo.create({
        userId: user.id,
        provider: SocialProvider.APPLE,
        providerId: identity.providerId,
      }),
    );

    return { user, isNew };
  }

  private async findUserByEmail(email: string): Promise<User | null> {
    try {
      return await this.usersService.findByEmail(email);
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  private async getSigningKey(kid: string): Promise<AppleJwk> {
    const now = Date.now();
    const cached = this.jwks;
    const age = cached ? now - cached.fetchedAt : Infinity;
    const hit = cached?.keys.find((key) => key.kid === kid);

    if (hit && age < JWKS_MAX_AGE_MS) return hit;
    if (!hit && age < JWKS_MIN_REFETCH_MS) throw invalidToken();

    const keys = await this.fetchJwks();
    this.jwks = { fetchedAt: now, keys };

    const key = keys.find((candidate) => candidate.kid === kid);
    if (!key) throw invalidToken();
    return key;
  }

  private async fetchJwks(): Promise<AppleJwk[]> {
    try {
      const response = await fetch(APPLE_KEYS_URL, {
        signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { keys?: AppleJwk[] };
      if (!Array.isArray(body.keys)) throw new Error('Malformed JWKS response');
      return body.keys;
    } catch (error) {
      throw new ServiceUnavailableException(
        `Apple Sign-In is temporarily unavailable: ${(error as Error).message}`,
      );
    }
  }
}
