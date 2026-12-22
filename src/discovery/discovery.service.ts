import { Injectable } from '@nestjs/common';

export type LocationSource = 'manual' | 'ip';

export interface UserLocation {
  latitude: number;
  longitude: number;
  city?: string;
  region?: string;
  country?: string;
  locationSource: LocationSource;
}

export interface UserLocationRecord {
  location?: UserLocation | null;
}

export interface IpGeolocationResult {
  latitude: number;
  longitude: number;
  city?: string;
  region?: string;
  country?: string;
}

export interface IpGeolocationProvider {
  lookup(ipAddress: string): Promise<IpGeolocationResult | null>;
}

export interface UserLocationStore {
  get(userId: string): Promise<UserLocationRecord | null>;
  save(userId: string, location: UserLocation): Promise<void>;
}

export interface DiscoveryFilter {
  latitude?: number;
  longitude?: number;
  radiusKm?: number;
  locationSource?: LocationSource;
}

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly userLocationStore: UserLocationStore,
    private readonly ipGeolocationProvider: IpGeolocationProvider,
  ) {}

  /**
   * Attempts IP-based geolocation on login only when the user has no manual
   * location set. The derived location is persisted with locationSource 'ip'.
   */
  async resolveLocationOnLogin(
    userId: string,
    ipAddress?: string,
  ): Promise<UserLocation | null> {
    const record = await this.userLocationStore.get(userId);
    const existing = record?.location ?? null;

    if (existing?.locationSource === 'manual') {
      return existing;
    }

    if (!ipAddress) {
      return existing;
    }

    const derived = await this.ipGeolocationProvider.lookup(ipAddress);
    if (!derived) {
      return existing;
    }

    const location: UserLocation = {
      latitude: derived.latitude,
      longitude: derived.longitude,
      city: derived.city,
      region: derived.region,
      country: derived.country,
      locationSource: 'ip',
    };

    await this.userLocationStore.save(userId, location);
    return location;
  }

  /**
   * Manual location updates always override any IP-derived location and mark
   * the source as 'manual'.
   */
  async updateManualLocation(
    userId: string,
    location: Omit<UserLocation, 'locationSource'>,
  ): Promise<UserLocation> {
    const manualLocation: UserLocation = {
      ...location,
      locationSource: 'manual',
    };

    await this.userLocationStore.save(userId, manualLocation);
    return manualLocation;
  }

  /**
   * Builds discovery filtering criteria using the resolved location, whether
   * it came from a manual update or the IP-based fallback.
   */
  async buildDiscoveryFilter(
    userId: string,
    radiusKm?: number,
  ): Promise<DiscoveryFilter> {
    const record = await this.userLocationStore.get(userId);
    const location = record?.location ?? null;

    if (!location) {
      return { radiusKm };
    }

    return {
      latitude: location.latitude,
      longitude: location.longitude,
      radiusKm,
      locationSource: location.locationSource,
    };
  }
}
