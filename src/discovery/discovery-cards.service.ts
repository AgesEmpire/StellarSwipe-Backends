import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { differenceInYears, parseISO } from 'date-fns';
import { In, Repository } from 'typeorm';
import { cursorPaginate } from '../common/pagination/cursor-paginate';
import { CursorPage } from '../common/pagination/cursor-pagination.dto';
import { decodeCursor } from '../common/pagination/cursor.util';
import { DiscoveryCardsQueryDto } from './dto/discovery-cards-query.dto';
import { DiscoveryPreferencesService } from './discovery-preferences.service';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { Swipe, SwipeDirection } from './entities/swipe.entity';
import { UserBlock } from './entities/user-block.entity';

const EARTH_RADIUS_KM = 6371;

/** Boost rank: 0 while the candidate's boost is active (listed first), 1 otherwise. */
const BOOST_RANK_SQL = `(CASE WHEN "user"."boosted_until" > :now THEN 0 ELSE 1 END)`;

/** Haversine distance in km between `profile` and the (:latitude, :longitude) point. */
const DISTANCE_SQL = `(2 * ${EARTH_RADIUS_KM} * asin(sqrt(least(1,
  power(sin(radians(profile.latitude - :latitude) / 2), 2)
  + cos(radians(:latitude)) * cos(radians(profile.latitude))
  * power(sin(radians(profile.longitude - :longitude) / 2), 2)))))`;

export interface DiscoveryCard {
  userId: string;
  username: string;
  displayName: string | null;
  bio: string | null;
  age: number;
  interests: string[];
  /** True when this candidate has super liked the viewer. */
  superLikedYou: boolean;
}

@Injectable()
export class DiscoveryCardsService {
  constructor(
    @InjectRepository(DiscoveryProfile)
    private readonly profileRepository: Repository<DiscoveryProfile>,
    private readonly preferencesService: DiscoveryPreferencesService,
    @InjectRepository(Swipe)
    private readonly swipeRepository: Repository<Swipe>,
  ) {}

  /**
   * Active candidates the user has not swiped on yet, matching every supplied
   * filter. Query parameters override the user's saved discovery preferences;
   * the gender preference only exists as a saved preference. Candidates with
   * an active profile boost come first. Pages are keyed on (boost rank, profile
   * id), so swiping between requests neither skips nor repeats candidates.
   */
  async getCards(
    userId: string,
    query: DiscoveryCardsQueryDto,
  ): Promise<CursorPage<DiscoveryCard>> {
    const { interests, cursor } = query;
    const preferences = await this.preferencesService.getPreferences(userId);
    const ageMin = query.ageMin ?? preferences.ageMin;
    const ageMax = query.ageMax ?? preferences.ageMax ?? undefined;
    const maxDistance = query.maxDistance ?? preferences.maxDistance ?? undefined;

    if (ageMax !== undefined && ageMin > ageMax) {
      throw new BadRequestException('ageMin must not be greater than ageMax');
    }
    if (cursor) this.assertValidCursor(cursor);

    const now = new Date();
    const qb = this.profileRepository
      .createQueryBuilder('profile')
      .innerJoin('profile.user', 'user')
      .addSelect([
        'user.id',
        'user.username',
        'user.displayName',
        'user.bio',
        'user.boostedUntil',
      ])
      .where('profile.userId != :userId', { userId })
      .andWhere('user.isActive = true')
      .andWhere('user.deletedAt IS NULL')
      .setParameter('now', now);

    const swiped = qb
      .subQuery()
      .select('1')
      .from(Swipe, 'swipe')
      .where('swipe.swiperId = :userId')
      .andWhere('swipe.targetId = profile.userId')
      .getQuery();
    qb.andWhere(`NOT EXISTS ${swiped}`);

    // A block hides the pair in both directions.
    const blocked = qb
      .subQuery()
      .select('1')
      .from(UserBlock, 'block')
      .where(
        '(block.blockerId = :userId AND block.blockedId = profile.userId) ' +
          'OR (block.blockedId = :userId AND block.blockerId = profile.userId)',
      )
      .getQuery();
    qb.andWhere(`NOT EXISTS ${blocked}`);

    if (ageMin !== undefined) {
      qb.andWhere('profile.birthDate <= CURRENT_DATE - make_interval(years => :ageMin)', {
        ageMin,
      });
    }
    if (ageMax !== undefined) {
      // Still ageMax years old until the day they turn ageMax + 1.
      qb.andWhere('profile.birthDate > CURRENT_DATE - make_interval(years => :ageLimit)', {
        ageLimit: ageMax + 1,
      });
    }
    if (preferences.gender) {
      qb.andWhere('profile.gender = :gender', { gender: preferences.gender });
    }
    if (interests?.length) {
      qb.andWhere('profile.interests && CAST(:interests AS text[])', { interests });
    }
    if (maxDistance !== undefined) {
      const location = await this.getLocation(userId);
      if (location) {
        qb.andWhere(`${DISTANCE_SQL} <= :maxDistance`, { ...location, maxDistance });
      } else if (query.maxDistance !== undefined) {
        throw new BadRequestException(
          'maxDistance requires a location on your discovery profile',
        );
      }
      // A saved maxDistance without a location is skipped rather than failing the deck.
    }

    const page = await cursorPaginate(qb, query, {
      order: 'ASC',
      sortExpression: {
        sql: BOOST_RANK_SQL,
        value: (profile) => (this.isBoosted(profile, now) ? 0 : 1),
      },
    });
    const superLikers = await this.findSuperLikers(
      userId,
      page.data.map((profile) => profile.userId),
    );
    return {
      data: page.data.map((profile) => this.toCard(profile, superLikers.has(profile.userId))),
      meta: page.meta,
    };
  }

  /** Which of the candidates have super liked the viewer, in one query for the page. */
  private async findSuperLikers(userId: string, candidateIds: string[]): Promise<Set<string>> {
    if (candidateIds.length === 0) return new Set();
    const swipes = await this.swipeRepository.find({
      select: { swiperId: true },
      where: {
        swiperId: In(candidateIds),
        targetId: userId,
        direction: SwipeDirection.SUPER_LIKE,
      },
    });
    return new Set(swipes.map((swipe) => swipe.swiperId));
  }

  private async getLocation(
    userId: string,
  ): Promise<{ latitude: number; longitude: number } | null> {
    const profile = await this.profileRepository.findOne({ where: { userId } });
    if (profile?.latitude == null || profile?.longitude == null) {
      return null;
    }
    return { latitude: profile.latitude, longitude: profile.longitude };
  }

  /** Cursors are client-supplied; a rank or id the database cannot compare would fail. */
  private assertValidCursor(cursor: string): void {
    const { v, id } = decodeCursor(cursor);
    if ((v !== 0 && v !== 1) || !isUUID(id)) {
      throw new BadRequestException('Invalid pagination cursor');
    }
  }

  private isBoosted(profile: DiscoveryProfile, now: Date): boolean {
    const boostedUntil = profile.user.boostedUntil;
    return !!boostedUntil && boostedUntil > now;
  }

  private toCard(profile: DiscoveryProfile, superLikedYou: boolean): DiscoveryCard {
    return {
      userId: profile.userId,
      username: profile.user.username,
      displayName: profile.user.displayName ?? null,
      bio: profile.user.bio ?? null,
      age: differenceInYears(new Date(), parseISO(profile.birthDate)),
      interests: profile.interests,
      superLikedYou,
    };
  }
}
