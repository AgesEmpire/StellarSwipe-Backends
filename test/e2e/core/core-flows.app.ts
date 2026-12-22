import { INestApplication, ValidationPipe } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { getDataSourceToken, TypeOrmModule } from '@nestjs/typeorm';
import { AuthAuditService } from 'src/auth/auth-audit.service';
import { AuthController } from 'src/auth/auth.controller';
import { AuthService } from 'src/auth/auth.service';
import { PasswordHasherService } from 'src/auth/password/password-hasher.service';
import { LoginFingerprint } from 'src/auth/session/entities/login-fingerprint.entity';
import { SessionFingerprintService } from 'src/auth/session/session-fingerprint.service';
import { SessionManagerService } from 'src/auth/session/session-manager.service';
import { JwtStrategy } from 'src/auth/strategies/jwt.strategy';
import { WalletChallengeService } from 'src/auth/wallet-challenge/wallet-challenge.service';
import { UserRole } from 'src/authorization/entities/user-role.entity';
import { CacheInvalidationService } from 'src/cache/cache-invalidation.service';
import { ChatModule } from 'src/chat/chat.module';
import { jwtConfig } from 'src/config/jwt.config';
import { collectEntities } from 'src/database/seeds/collect-entities';
import {
  DEV_DATA_ENTITIES,
  DevDataSeed,
} from 'src/database/seeds/dev-data.seed';
import { EmailService } from 'src/email/email.service';
import { MatchesModule } from 'src/matches/matches.module';
import { EncryptedColumnTransformer } from 'src/security/encrypted-column.transformer';
import { EncryptionService } from 'src/security/encryption.service';
import { SwipesModule } from 'src/swipes/swipes.module';
import { AvatarService } from 'src/users/avatar/avatar.service';
import { Session } from 'src/users/entities/session.entity';
import { UserPreference } from 'src/users/entities/user-preference.entity';
import { User } from 'src/users/entities/user.entity';
import { UsersController } from 'src/users/users.controller';
import { UsersService } from 'src/users/users.service';

export const FIXTURE_USER_COUNT = 15;

/**
 * Boots the real auth, users, swipes, matches and chat code against a freshly
 * created schema seeded with fixture users. Only the services that would leave
 * the process (email, audit trail, Redis cache eviction, avatar storage, wallet sign-in) are stubbed.
 */
export async function createCoreFlowsApp(): Promise<INestApplication> {
  process.env.JWT_SECRET ??= 'e2e-only-jwt-secret-with-enough-characters';
  process.env.ENCRYPTION_KEY ??= 'e2e-only-encryption-key-with-enough-chars';

  const database = process.env.TEST_DATABASE_NAME ?? 'stellarswipe_test';
  if (!database.includes('test')) {
    throw new Error(
      `Refusing to drop the schema of "${database}": not a test database`,
    );
  }

  EncryptedColumnTransformer.init(new EncryptionService(new ConfigService()));

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [jwtConfig],
      }),
      EventEmitterModule.forRoot(),
      CacheModule.register({ isGlobal: true }),
      TypeOrmModule.forRoot({
        type: 'postgres',
        host: process.env.TEST_DATABASE_HOST ?? 'localhost',
        port: Number(process.env.TEST_DATABASE_PORT ?? 5432),
        username: process.env.TEST_DATABASE_USER ?? 'test',
        password: process.env.TEST_DATABASE_PASSWORD ?? 'test',
        database,
        entities: collectEntities([
          ...DEV_DATA_ENTITIES,
          LoginFingerprint,
          UserRole,
        ]),
        dropSchema: true,
        synchronize: true,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([
        User,
        UserPreference,
        Session,
        LoginFingerprint,
        UserRole,
      ]),
      PassportModule,
      JwtModule.registerAsync({
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          secret: config.get<string>('jwt.secret'),
          signOptions: {
            expiresIn: config.get('jwt.expiresIn'),
            issuer: config.get<string>('jwt.issuer'),
            audience: config.get<string>('jwt.audience'),
          },
        }),
      }),
      SwipesModule,
      MatchesModule,
      ChatModule,
    ],
    controllers: [AuthController, UsersController],
    providers: [
      AuthService,
      JwtStrategy,
      PasswordHasherService,
      SessionManagerService,
      SessionFingerprintService,
      UsersService,
      { provide: EmailService, useValue: { sendEmail: jest.fn() } },
      {
        provide: AuthAuditService,
        useValue: { logLogin: jest.fn(), logLoginFailed: jest.fn() },
      },
      {
        provide: CacheInvalidationService,
        useValue: { invalidateUserPreferences: jest.fn() },
      },
      { provide: AvatarService, useValue: {} },
      { provide: WalletChallengeService, useValue: {} },
    ],
  }).compile();

  // Same validation as src/main.ts.
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();

  await new DevDataSeed(FIXTURE_USER_COUNT).run(app.get(getDataSourceToken()));
  return app;
}
