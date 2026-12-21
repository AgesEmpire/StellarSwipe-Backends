import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { WsJwtAuthGuard } from './guards/ws-jwt-auth.guard';
import { CacheModule } from '@nestjs/cache-manager';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/entities/user.entity';
import { SocialConnection } from './social/entities/social-connection.entity';
import { TwitterOauthService } from './social/twitter-oauth.service';
import { SocialAuthController } from './social/social-auth.controller';
import { UsersModule } from '../users/users.module';
import { TwoFactor } from './two-factor/entities/two-factor.entity';
import { TwoFactorService } from './two-factor/two-factor.service';
import { GoogleStrategy } from './strategies/google.strategy';
import { GoogleOauthService } from './social/google-oauth.service';
import { GoogleAuthController } from './social/google-auth.controller';
import { TwoFactorController } from './two-factor/two-factor.controller';
import { RecoveryCodeService } from './two-factor/recovery-code.service';
import { AuthAuditService } from './auth-audit.service';
import { AuditModule } from '../audit-log/audit.module';
import { SessionManagerService } from './session/session-manager.service';
import { SessionCleanupService } from './session/session-cleanup.service';
import { SessionFingerprintService } from './session/session-fingerprint.service';
import { LoginFingerprint } from './session/entities/login-fingerprint.entity';
import { EmailModule } from '../email/email.module';
import { AnomalousLoginListener } from './session/anomalous-login.listener';
import { SecuritySessionInvalidationListener } from './session/security-session-invalidation.listener';
import { RefreshToken } from './entities/refresh-token.entity';
import { RefreshTokenCleanupService } from './refresh-token-cleanup.service';
import { DistributedLockService } from '../common/services/distributed-lock.service';
import { RefreshTokenModule } from './refresh-token/refresh-token.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { WebauthnController } from './webauthn/webauthn.controller';
import { WebauthnService } from './webauthn/webauthn.service';
import { WebauthnCredential } from './webauthn/entities/webauthn-credential.entity';
import { ChallengeStoreService } from './challenge/challenge-store.service';
import { PasswordHasherService } from './password/password-hasher.service';
import { StellarConfigService } from '../config/stellar.service';
import { WalletAuthChallenge } from './wallet-challenge/wallet-auth-challenge.entity';
import { WalletChallengeService } from './wallet-challenge/wallet-challenge.service';
import { WalletChallengeCleanupService } from './wallet-challenge/wallet-challenge-cleanup.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get<string>('jwt.secret'),
        signOptions: {
          expiresIn: configService.get('jwt.expiresIn'),
          issuer: configService.get<string>('jwt.issuer'),
          audience: configService.get<string>('jwt.audience'),
        },
      }),
    }),
    CacheModule,
    AuditModule,
    TypeOrmModule.forFeature([
      User,
      SocialConnection,
      TwoFactor,
      LoginFingerprint,
      RefreshToken,
      WebauthnCredential,
      WalletAuthChallenge,
    ]),
    UsersModule,
    EmailModule,
    AuthorizationModule,
    RefreshTokenModule,
  ],
  controllers: [
    AuthController,
    SocialAuthController,
    TwoFactorController,
    WebauthnController,
    GoogleAuthController,
  ],
  providers: [
    AuthService,
    JwtStrategy,
    GoogleStrategy,
    GoogleOauthService,
    JwtAuthGuard,
    WsJwtAuthGuard,
    TwitterOauthService,
    TwoFactorService,
    RecoveryCodeService,
    AuthAuditService,
    SessionManagerService,
    SessionCleanupService,
    SessionFingerprintService,
    AnomalousLoginListener,
    SecuritySessionInvalidationListener,
    RefreshTokenCleanupService,
    DistributedLockService,
    WebauthnService,
    ChallengeStoreService,
    PasswordHasherService,
    StellarConfigService,
    WalletChallengeService,
    WalletChallengeCleanupService,
  ],
  exports: [
    AuthService,
    JwtAuthGuard,
    WsJwtAuthGuard,
    TwitterOauthService,
    TwoFactorService,
    RecoveryCodeService,
    AuthAuditService,
    SessionManagerService,
    SessionFingerprintService,
    RefreshTokenCleanupService,
    ChallengeStoreService,
    PasswordHasherService,
    WalletChallengeService,
  ],
})
export class AuthModule {}
