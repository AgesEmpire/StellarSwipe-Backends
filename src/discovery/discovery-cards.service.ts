import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { differenceInYears, parseISO } from 'date-fns';
import { Repository } from 'typeorm';
import { cursorPaginate } from '../common/pagination/cursor-paginate';
import { CursorPage } from '../common/pagination/cursor-pagination.dto';
import { decodeCursor } from '../common/pagination/cursor.util';
import { DiscoveryCardsQueryDto } from './dto/discovery-cards-query.dto';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { Swipe } from './entities/swipe.entity';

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
}

@Injectable()
export class DiscoveryCardsService {
  constructor(
    @InjectRepository(DiscoveryProfile)
    private readonly profileRepository: Repository<DiscoveryProfile>,
  ) {}

  /**
   * Active candidates the user has not swiped on yet, matching every supplied
   * filter. Candidates with an active profile boost come first. Pages are keyed
   * on (boost rank, profile id), so swiping between requests neither skips nor
   * repeats candidates.
   */
  async getCards(
    userId: string,
    query: DiscoveryCardsQueryDto,
  ): Promise<CursorPage<DiscoveryCard>> {
    const { ageMin, ageMax, maxDistance, interests, cursor } = query;

    if (ageMin !== undefined && ageMax !== undefined && ageMin > ageMax) {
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
    if (interests?.length) {
      qb.andWhere('profile.interests && CAST(:interests AS text[])', { interests });
    }
    if (maxDistance !== undefined) {
      const { latitude, longitude } = await this.getLocation(userId);
      qb.andWhere(`${DISTANCE_SQL} <= :maxDistance`, { latitude, longitude, maxDistance });
    }

    const page = await cursorPaginate(qb, query, {
      order: 'ASC',
      sortExpression: {
        sql: BOOST_RANK_SQL,
        value: (profile) => (this.isBoosted(profile, now) ? 0 : 1),
      },
    });
    return { data: page.data.map((profile) => this.toCard(profile)), meta: page.meta };
  }

  private async getLocation(
    userId: string,
  ): Promise<{ latitude: number; longitude: number }> {
    const profile = await this.profileRepository.findOne({ where: { userId } });
    if (profile?.latitude == null || profile?.longitude == null) {
      throw new BadRequestException(
        'maxDistance requires a location on your discovery profile',
      );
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

  private toCard(profile: DiscoveryProfile): DiscoveryCard {
    return {
      userId: profile.userId,
      username: profile.user.username,
      displayName: profile.user.displayName ?? null,
      bio: profile.user.bio ?? null,
      age: differenceInYears(new Date(), parseISO(profile.birthDate)),
      interests: profile.interests,
    };
  }
}
