import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { UpdateLocationDto } from './dto/update-location.dto';
import { IpGeolocationService } from './ip-geolocation.service';

export type LocationSource = 'manual' | 'ip';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly ipGeolocationService: IpGeolocationService,
  ) {}

  async findById(id: string): Promise<User | null> {
    return this.usersRepository.findOne({ where: { id } });
  }

  /**
   * Called after successful authentication. If the user has no manual
   * location set, attempt to derive an approximate location from their IP.
   */
  async handleLogin(userId: string, ipAddress?: string): Promise<User | null> {
    const user = await this.findById(userId);
    if (!user) {
      return null;
    }

    if (user.locationSource === 'manual' || user.location) {
      return user;
    }

    if (!ipAddress) {
      return user;
    }

    try {
      const geo = await this.ipGeolocationService.lookup(ipAddress);
      if (!geo) {
        return user;
      }

      user.location = geo;
      user.locationSource = 'ip';
      return this.usersRepository.save(user);
    } catch (error) {
      this.logger.warn(
        `IP geolocation failed for user ${userId}: ${(error as Error).message}`,
      );
      return user;
    }
  }

  /**
   * Manual location updates always override any IP-derived location.
   */
  async updateLocation(
    userId: string,
    dto: UpdateLocationDto,
  ): Promise<User | null> {
    const user = await this.findById(userId);
    if (!user) {
      return null;
    }

    user.location = {
      latitude: dto.latitude,
      longitude: dto.longitude,
      city: dto.city,
      country: dto.country,
    };
    user.locationSource = 'manual';

    return this.usersRepository.save(user);
  }

  /**
   * Resolve the location used for discovery filtering, preferring a manual
   * location and falling back to the IP-derived location.
   */
  resolveDiscoveryLocation(user: User): User['location'] | null {
    if (!user) {
      return null;
    }
    if (user.locationSource === 'manual' && user.location) {
      return user.location;
    }
    return user.location ?? null;
  }
}
