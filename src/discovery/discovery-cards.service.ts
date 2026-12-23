import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { differenceInYears, parseISO } from 'date-fns';
import { Repository } from 'typeorm';
import { cursorPaginate } from '../common/pagination/cursor-paginate';
import { CursorPage } from '../common/pagination/cursor-pagination.dto';
import { decodeCursor } from '../common/pagination/cursor.util';
import { DiscoveryCardsQueryDto } from './dto/discovery-cards-query.dto';
import { DiscoveryPreferencesService } from './discovery-preferences.service';
import { DiscoveryProfile } from './entities/discovery-profile.entity';
import { Swipe } from './entities/swipe.entity';

const EARTH_RADIUS_KM = 6371;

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
    private readonly preferencesService: DiscoveryPreferencesService,
  ) {}

  /**
   * Active candidates the user has not swiped on yet, matching every supplied
   * filter. Query parameters override the user's saved discovery preferences;
   * the gender preference only exists as a saved preference. Pages are keyed on
   * the profile id, so swiping between requests neither skips nor repeats candidates.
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

    const qb = this.profileRepository
      .createQueryBuilder('profile')
      .innerJoin('profile.user', 'user')
      .addSelect(['user.id', 'user.username', 'user.displayName', 'user.bio'])
      .where('profile.userId != :userId', { userId })
      .andWhere('user.isActive = true')
      .andWhere('user.deletedAt IS NULL');

    const swiped = qb
      .subQuery()
      .select('1')
      .from(Swipe, 'swipe')
      .where('swipe.swiperId = :userId')
      .andWhere('swipe.targetId = profile.userId')
      .getQuery();
    qb.andWhere(`NOT EXISTS ${swiped}`);

    qb.andWhere('profile.birthDate <= CURRENT_DATE - make_interval(years => :ageMin)', {
      ageMin,
    });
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

    const page = await cursorPaginate(qb, query, { sortField: 'id', order: 'ASC' });
    return { data: page.data.map((profile) => this.toCard(profile)), meta: page.meta };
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

  /** Cursors are client-supplied; a non-UUID value would fail in the database. */
  private assertValidCursor(cursor: string): void {
    const { v, id } = decodeCursor(cursor);
    if (!isUUID(v) || !isUUID(id)) {
      throw new BadRequestException('Invalid pagination cursor');
    }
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
