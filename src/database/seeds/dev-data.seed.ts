import { createHash } from 'crypto';
import { Faker, base, en } from '@faker-js/faker';
import { DataSource, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { PasswordHasherService } from '../../auth/password/password-hasher.service';
import { Message } from '../../chat/entities/message.entity';
import { DiscoveryProfile } from '../../discovery/entities/discovery-profile.entity';
import { Match } from '../../matches/entities/match.entity';
import { EncryptedColumnTransformer } from '../../security/encrypted-column.transformer';
import { Swipe, SwipeDirection } from '../../swipes/entities/swipe.entity';
import {
  RiskLevel,
  UserPreference,
} from '../../users/entities/user-preference.entity';
import { User } from '../../users/entities/user.entity';
import { normalizeEmailForLookup } from '../../users/normalize-email';
import { Seeder } from './seed.runner';

/** Entities written by DevDataSeed. */
export const DEV_DATA_ENTITIES = [
  User,
  UserPreference,
  DiscoveryProfile,
  Swipe,
  Match,
  Message,
];

export const DEV_USER_PASSWORD = 'Password123!';
export const DEV_USER_COUNT = 60;

/** Each user swipes on this many of the users that follow them. */
const SWIPES_PER_USER = 6;
const FAKER_SEED = 1743;
const REFERENCE_DATE = new Date('2026-01-01T00:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;

const INTERESTS = [
  'crypto',
  'defi',
  'nfts',
  'trading',
  'music',
  'travel',
  'hiking',
  'cooking',
  'gaming',
  'photography',
  'fitness',
  'reading',
  'art',
  'movies',
];

export function devUserEmail(index: number): string {
  return `seed.user${index + 1}@example.com`;
}

/** Stable UUID for a seeded row, so that re-running hits the same primary key. */
export function seedId(key: string): string {
  const hex = createHash('sha256')
    .update(`stellarswipe-seed:${key}`)
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Fake users with preferences, interests, swipes, matches and messages.
 * Idempotent: IDs and values are deterministic, and existing rows are kept.
 * Requires EncryptedColumnTransformer to be initialised.
 */
export class DevDataSeed implements Seeder {
  constructor(private readonly userCount = DEV_USER_COUNT) {
    if (userCount <= SWIPES_PER_USER * 2) {
      throw new Error(
        `DevDataSeed needs more than ${SWIPES_PER_USER * 2} users`,
      );
    }
  }

  async run(dataSource: DataSource): Promise<void> {
    const faker = new Faker({ locale: [en, base], seed: FAKER_SEED });
    const password = await new PasswordHasherService().hash(DEV_USER_PASSWORD);

    const users = this.buildUsers(faker, password);
    const swipes = this.buildSwipes(faker, users);
    const matches = this.buildMatches(swipes);

    await dataSource.transaction(async (manager) => {
      const insert = async <T extends ObjectLiteral>(
        target: EntityTarget<T>,
        rows: any[],
      ) => {
        if (rows.length === 0) return;
        await manager
          .createQueryBuilder()
          .insert()
          .into(target)
          .values(rows)
          .orIgnore()
          .execute();
      };

      await insert(User, users);
      await insert(
        UserPreference,
        await this.missingPreferences(
          manager.getRepository(UserPreference),
          users,
          faker,
        ),
      );
      await insert(DiscoveryProfile, this.buildProfiles(faker, users));
      await insert(Swipe, swipes);
      await insert(Match, matches);
      await insert(Message, this.buildMessages(faker, matches));
    });
  }

  private buildUsers(faker: Faker, password: string) {
    return Array.from({ length: this.userCount }, (_, index) => {
      const email = devUserEmail(index);
      return {
        id: seedId(`user:${index}`),
        username: `seed_user_${index + 1}`,
        email,
        emailHash: EncryptedColumnTransformer.blindIndexes(
          normalizeEmailForLookup(email),
        )[0],
        password,
        displayName: faker.person.fullName(),
        bio: faker.person.bio(),
        avatarUrl: `https://i.pravatar.cc/300?u=${seedId(`user:${index}`)}`,
        emailVerified: true,
        reputationScore: faker.number.int({ min: 0, max: 100 }),
      };
    });
  }

  /** `userId` has no unique constraint in migrated schemas, so rows are filtered here. */
  private async missingPreferences(
    repository: Repository<UserPreference>,
    users: Array<{ id: string }>,
    faker: Faker,
  ) {
    const rows = users.map((user) => ({
      id: seedId(`preference:${user.id}`),
      userId: user.id,
      riskLevel: faker.helpers.enumValue(RiskLevel),
      language: faker.helpers.arrayElement(['en', 'es', 'fr', 'de']),
      preferredCurrency: faker.helpers.arrayElement(['USD', 'EUR', 'GBP']),
    }));
    const existing = await repository.find({
      select: { id: true, userId: true },
      where: rows.map(({ userId }) => ({ userId })),
    });
    const taken = new Set(existing.map(({ userId }) => userId));
    return rows.filter(({ userId }) => !taken.has(userId));
  }

  private buildProfiles(faker: Faker, users: Array<{ id: string }>) {
    return users.map((user) => ({
      id: seedId(`profile:${user.id}`),
      userId: user.id,
      birthDate: faker.date
        .birthdate({ mode: 'year', min: 1970, max: 2004 })
        .toISOString()
        .slice(0, 10),
      latitude: faker.location.latitude(),
      longitude: faker.location.longitude(),
      interests: faker.helpers.arrayElements(INTERESTS, { min: 2, max: 6 }),
    }));
  }

  /** Direct neighbours always like each other, so every user has a match. */
  private buildSwipes(faker: Faker, users: Array<{ id: string }>) {
    const swipe = (
      swiperId: string,
      targetId: string,
      direction: SwipeDirection,
    ) => ({
      id: seedId(`swipe:${swiperId}:${targetId}`),
      swiperId,
      targetId,
      direction,
      createdAt: new Date(
        REFERENCE_DATE.getTime() +
          faker.number.int({ min: 1, max: 24 }) * HOUR_MS,
      ),
    });
    const random = () =>
      faker.datatype.boolean(0.6)
        ? SwipeDirection.LIKE
        : SwipeDirection.DISLIKE;

    return users.flatMap((user, index) =>
      Array.from({ length: SWIPES_PER_USER }, (_, offset) => {
        const other = users[(index + offset + 1) % users.length];
        const forward = swipe(
          user.id,
          other.id,
          offset === 0 ? SwipeDirection.LIKE : random(),
        );
        if (offset > 2) return [forward];
        return [
          forward,
          swipe(
            other.id,
            user.id,
            offset === 0 ? SwipeDirection.LIKE : random(),
          ),
        ];
      }).flat(),
    );
  }

  private buildMatches(
    swipes: Array<{
      swiperId: string;
      targetId: string;
      direction: SwipeDirection;
      createdAt: Date;
    }>,
  ) {
    const likes = new Map(
      swipes
        .filter(({ direction }) => direction === SwipeDirection.LIKE)
        .map((like) => [`${like.swiperId}:${like.targetId}`, like]),
    );

    return [...likes.values()].flatMap((like) => {
      const reverse = likes.get(`${like.targetId}:${like.swiperId}`);
      // Visit each pair once, in the sorted order the matches table requires.
      if (!reverse || like.swiperId > like.targetId) return [];
      return [
        {
          id: seedId(`match:${like.swiperId}:${like.targetId}`),
          userAId: like.swiperId,
          userBId: like.targetId,
          matchedAt: new Date(
            Math.max(like.createdAt.getTime(), reverse.createdAt.getTime()),
          ),
        },
      ];
    });
  }

  private buildMessages(
    faker: Faker,
    matches: Array<{
      id: string;
      userAId: string;
      userBId: string;
      matchedAt: Date;
    }>,
  ) {
    return matches.flatMap((match) =>
      Array.from(
        { length: faker.number.int({ min: 1, max: 5 }) },
        (_, index) => ({
          id: seedId(`message:${match.id}:${index}`),
          matchId: match.id,
          senderId: index % 2 === 0 ? match.userAId : match.userBId,
          content: faker.lorem.sentence(),
          createdAt: new Date(
            match.matchedAt.getTime() + (index + 1) * HOUR_MS,
          ),
        }),
      ),
    );
  }
}
