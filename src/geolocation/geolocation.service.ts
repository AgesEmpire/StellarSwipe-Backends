import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { DiscoveryQueryDto } from './dto/discovery-query.dto';
import { UpdateLocationDto } from './dto/update-location.dto';
import { UserLocation } from './entities/user-location.entity';

export interface DiscoveryCandidate {
  id: string;
  username: string;
  displayName?: string;
  bio?: string;
  /** Rounded up to whole kilometers so exact positions are not exposed. */
  distanceKm: number;
}

@Injectable()
export class GeolocationService {
  constructor(
    @InjectRepository(UserLocation)
    private readonly locationRepository: Repository<UserLocation>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async updateLocation(
    userId: string,
    { latitude, longitude }: UpdateLocationDto,
  ): Promise<UpdateLocationDto> {
    await this.locationRepository.upsert(
      {
        userId,
        location: { type: 'Point', coordinates: [longitude, latitude] },
      },
      ['userId'],
    );
    return { latitude, longitude };
  }

  /** Active users within `maxDistance` km of the caller, nearest first. */
  async findCandidates(
    userId: string,
    { maxDistance, page, limit }: DiscoveryQueryDto,
  ): Promise<DiscoveryCandidate[]> {
    if (!(await this.locationRepository.existsBy({ userId }))) {
      throw new BadRequestException(
        'Set your location before discovering nearby users',
      );
    }

    const { entities, raw } = await this.userRepository
      .createQueryBuilder('u')
      .innerJoin(UserLocation, 'loc', 'loc.userId = u.id')
      .innerJoin(UserLocation, 'me', 'me.userId = :userId', { userId })
      .select(['u.id', 'u.username', 'u.displayName', 'u.bio'])
      .addSelect('ST_Distance(loc.location, me.location)', 'distance')
      .where('u.id <> :userId')
      .andWhere('u.isActive = true')
      .andWhere('ST_DWithin(loc.location, me.location, :meters)', {
        meters: maxDistance * 1000,
      })
      .orderBy('distance', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawAndEntities<{ distance: string }>();

    return entities.map((user, i) => ({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      bio: user.bio,
      distanceKm: Math.max(1, Math.ceil(Number(raw[i].distance) / 1000)),
    }));
  }
}
