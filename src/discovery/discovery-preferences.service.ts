import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UpdateDiscoveryPreferencesDto } from './dto/update-discovery-preferences.dto';
import { DiscoveryGender, MIN_AGE } from './entities/discovery-profile.entity';
import { DiscoveryPreference } from './entities/discovery-preference.entity';

export interface DiscoveryPreferences {
  ageMin: number;
  ageMax: number | null;
  maxDistance: number | null;
  gender: DiscoveryGender | null;
}

@Injectable()
export class DiscoveryPreferencesService {
  constructor(
    @InjectRepository(DiscoveryPreference)
    private readonly preferenceRepository: Repository<DiscoveryPreference>,
  ) {}

  async getPreferences(userId: string): Promise<DiscoveryPreferences> {
    const preference = await this.preferenceRepository.findOne({ where: { userId } });
    return this.toView(preference);
  }

  async updatePreferences(
    userId: string,
    dto: UpdateDiscoveryPreferencesDto,
  ): Promise<DiscoveryPreferences> {
    const preference =
      (await this.preferenceRepository.findOne({ where: { userId } })) ??
      this.preferenceRepository.create({ userId });

    for (const [field, value] of Object.entries(dto)) {
      if (value !== undefined) {
        (preference as unknown as Record<string, unknown>)[field] = value;
      }
    }

    if (preference.ageMax != null && preference.ageMin > preference.ageMax) {
      throw new BadRequestException('ageMin must not be greater than ageMax');
    }

    const saved = await this.preferenceRepository.save(preference);
    return this.toView(saved);
  }

  private toView(preference: DiscoveryPreference | null): DiscoveryPreferences {
    return {
      ageMin: preference?.ageMin ?? MIN_AGE,
      ageMax: preference?.ageMax ?? null,
      maxDistance: preference?.maxDistance ?? null,
      gender: preference?.gender ?? null,
    };
  }
}
