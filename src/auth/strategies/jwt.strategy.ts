import {
  Injectable,
  UnauthorizedException,
  InternalServerErrorException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { UsersService } from '../../users/users.service';
import { SessionManagerService } from '../session/session-manager.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly expectedIssuer: string;
  private readonly expectedAudience: string;

  constructor(
    configService: ConfigService,
    private usersService: UsersService,
    private sessionManager: SessionManagerService,
  ) {
    const issuer = configService.get<string>('jwt.issuer');
    const audience = configService.get<string>('jwt.audience');

    // Fail fast at startup: a JWT strategy without an expected issuer and
    // audience would accept otherwise valid tokens minted for another service.
    if (!issuer || !audience) {
      throw new InternalServerErrorException(
        'JWT issuer and audience must be configured',
      );
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        configService.get<string>('jwt.secret') ||
        'fallback_secret_do_not_use_in_prod',
      issuer,
      audience,
      passReqToCallback: true,
    });

    this.expectedIssuer = issuer;
    this.expectedAudience = audience;
  }

  async validate(req: { allowPendingDeletion?: boolean }, payload: JwtPayload) {
    if (!payload.sub) throw new UnauthorizedException();

    // Reject tokens with missing or mismatched issuer/audience claims so that
    // tokens minted for another service cannot be replayed here.
    if (payload.iss !== this.expectedIssuer) {
      throw new UnauthorizedException('Invalid token issuer');
    }
    if (payload.aud !== this.expectedAudience) {
      throw new UnauthorizedException('Invalid token audience');
    }

    // Reject if the session has been revoked (logout / logout-all)
    if (payload.sid) {
      const session = await this.sessionManager.getSession(payload.sid);
      if (!session) throw new UnauthorizedException('Session has been revoked');
    }

    // findById throws NotFound for deleted accounts; that must surface as 401.
    const user = await this.usersService
      .findById(payload.sub)
      .catch((error) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      });
    if (!user || !user.isActive || user.isBanned) {
      throw new UnauthorizedException('User is inactive or not found');
    }

    // Soft-deleted accounts are only usable inside the grace period, and only by
    // the restore endpoint (which sets allowPendingDeletion). Everything else is 401.
    if (user.deletedAt) {
      const restorable =
        req?.allowPendingDeletion === true &&
        !!user.scheduledDeletionAt &&
        user.scheduledDeletionAt > new Date();
      if (!restorable) {
        throw new UnauthorizedException('User is inactive or not found');
      }
    }

    return {
      id: user.id,
      userId: user.id,
      username: user.username,
      walletAddress: user.walletAddress,
      sessionId: payload.sid,
    };
  }
}
