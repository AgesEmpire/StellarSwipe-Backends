import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationPreference } from './entities/notification-preference.entity';
import { UpdatePreferencesDto } from '../dto/update-preferences.dto';
import { UpdateTypePreferencesDto } from './dto/type-preferences.dto';

/** Notification types a user can opt out of entirely (all channels). */
export type TypeToggle = 'matches' | 'messages' | 'promotions';

export interface TypePreferencesResponse {
  matches: boolean;
  messages: boolean;
  promotions: boolean;
}

export interface PreferenceChannel {
  email: boolean;
  push: boolean;
}

export interface PreferencesResponse {
  userId: string;
  tradeUpdates: PreferenceChannel;
  signalPerformance: PreferenceChannel;
  systemAlerts: PreferenceChannel;
  marketing: PreferenceChannel;
  quietHours: {
    enabled: boolean;
    start?: string;
    end?: string;
    timezone: string;
  };
  thresholds: Partial<Record<NotificationType, number>>;
  digest: {
    enabled: boolean;
    frequency: 'hourly' | 'daily';
    hour: number;
  };
  locale: string;
  updatedAt: Date;
}

export type NotificationType =
  | 'tradeUpdates'
  | 'signalPerformance'
  | 'systemAlerts'
  | 'marketing';

export type NotificationChannel = 'email' | 'push';

@Injectable()
export class PreferencesService {
  constructor(
    @InjectRepository(NotificationPreference)
    private readonly preferenceRepository: Repository<NotificationPreference>,
  ) {}

  async getPreferences(userId: string): Promise<PreferencesResponse> {
    const preference = await this.findOrCreate(userId);
    return this.toResponse(preference);
  }

  async updatePreferences(
    userId: string,
    dto: UpdatePreferencesDto,
  ): Promise<PreferencesResponse> {
    const preference = await this.findOrCreate(userId);

    if (dto.tradeUpdates !== undefined) {
      if (dto.tradeUpdates.email !== undefined) {
        preference.tradeUpdatesEmail = dto.tradeUpdates.email;
      }
      if (dto.tradeUpdates.push !== undefined) {
        preference.tradeUpdatesPush = dto.tradeUpdates.push;
      }
    }

    if (dto.signalPerformance !== undefined) {
      if (dto.signalPerformance.email !== undefined) {
        preference.signalPerformanceEmail = dto.signalPerformance.email;
      }
      if (dto.signalPerformance.push !== undefined) {
        preference.signalPerformancePush = dto.signalPerformance.push;
      }
    }

    if (dto.systemAlerts !== undefined) {
      if (dto.systemAlerts.email !== undefined) {
        preference.systemAlertsEmail = dto.systemAlerts.email;
      }
      if (dto.systemAlerts.push !== undefined) {
        preference.systemAlertsPush = dto.systemAlerts.push;
      }
    }

    if (dto.marketing !== undefined) {
      if (dto.marketing.email !== undefined) {
        preference.marketingEmail = dto.marketing.email;
      }
      if (dto.marketing.push !== undefined) {
        preference.marketingPush = dto.marketing.push;
      }
    }

    if (dto.quietHours !== undefined) {
      if (dto.quietHours.enabled !== undefined) {
        preference.quietHoursEnabled = dto.quietHours.enabled;
      }
      if (dto.quietHours.start !== undefined) {
        preference.quietHoursStart = dto.quietHours.start;
      }
      if (dto.quietHours.end !== undefined) {
        preference.quietHoursEnd = dto.quietHours.end;
      }
      if (dto.quietHours.timezone !== undefined) {
        if (!this.isValidTimeZone(dto.quietHours.timezone)) {
          throw new BadRequestException('quietHours.timezone must be a valid IANA timezone');
        }
        preference.timezone = dto.quietHours.timezone;
      }
      if (
        (preference.quietHoursEnabled || dto.quietHours.enabled) &&
        (!preference.quietHoursStart || !preference.quietHoursEnd)
      ) {
        throw new BadRequestException(
          'quietHours.start and quietHours.end are required to enable quiet hours',
        );
      }
    }

    if (dto.thresholds !== undefined) {
      preference.thresholds = { ...preference.thresholds, ...dto.thresholds };
    }

    if (dto.digest !== undefined) {
      if (dto.digest.enabled !== undefined) {
        preference.digestEnabled = dto.digest.enabled;
      }
      if (dto.digest.frequency !== undefined) {
        preference.digestFrequency = dto.digest.frequency;
      }
      if (dto.digest.hour !== undefined) {
        preference.digestHour = dto.digest.hour;
      }
    }

    if (dto.locale !== undefined) {
      preference.locale = dto.locale;
    }

    const saved = await this.preferenceRepository.save(preference);
    return this.toResponse(saved);
  }

  /**
   * Check if a user has a specific notification type/channel enabled.
   * Call this before sending any notification.
   */
  async isEnabled(
    userId: string,
    type: NotificationType,
    channel: NotificationChannel,
  ): Promise<boolean> {
    const preference = await this.findOrCreate(userId);
    return this.channelMap(preference)[type][channel];
  }

  /**
   * Full delivery decision: checks channel opt-in, per-type threshold, and quiet hours.
   * `value`, when provided, is compared against the user's configured threshold for `type`
   * (e.g. a signal score) — the notification is suppressed if it falls below the threshold.
   * Quiet hours suppress everything except systemAlerts.
   */
  async shouldDeliver(
    userId: string,
    type: NotificationType,
    channel: NotificationChannel,
    value?: number,
  ): Promise<boolean> {
    const preference = await this.findOrCreate(userId);

    if (!this.channelMap(preference)[type][channel]) {
      return false;
    }

    const threshold = preference.thresholds?.[type];
    if (threshold !== undefined && value !== undefined && value < threshold) {
      return false;
    }

    if (type !== 'systemAlerts' && this.isWithinQuietHours(preference)) {
      return false;
    }

    return true;
  }

  private channelMap(
    preference: NotificationPreference,
  ): Record<NotificationType, Record<NotificationChannel, boolean>> {
    return {
      tradeUpdates: {
        email: preference.tradeUpdatesEmail,
        push: preference.tradeUpdatesPush,
      },
      signalPerformance: {
        email: preference.signalPerformanceEmail,
        push: preference.signalPerformancePush,
      },
      systemAlerts: {
        email: preference.systemAlertsEmail,
        push: preference.systemAlertsPush,
      },
      marketing: {
        email: preference.marketingEmail,
        push: preference.marketingPush,
      },
    };
  }

  private isWithinQuietHours(
    preference: NotificationPreference,
    at: Date = new Date(),
  ): boolean {
    if (
      !preference.quietHoursEnabled ||
      !preference.quietHoursStart ||
      !preference.quietHoursEnd
    ) {
      return false;
    }

    const minutesNow = this.minutesInTimezone(at, preference.timezone);
    const start = this.toMinutes(preference.quietHoursStart);
    const end = this.toMinutes(preference.quietHoursEnd);

    if (start === end) return true;
    if (start < end) {
      return minutesNow >= start && minutesNow < end;
    }
    // Wraps past midnight, e.g. 22:00 -> 07:00
    return minutesNow >= start || minutesNow < end;
  }

  /**
   * Milliseconds until the user's quiet hours end, or 0 when `at` is outside
   * quiet hours. Computed in the user's timezone so the result lands on the
   * next allowed local time, including across DST transitions.
   */
  async quietHoursRemainingMs(userId: string, at: Date = new Date()): Promise<number> {
    const preference = await this.findOrCreate(userId);
    if (!this.isWithinQuietHours(preference, at)) {
      return 0;
    }

    const end = this.toMinutes(preference.quietHoursEnd!);
    const minutesNow = this.minutesInTimezone(at, preference.timezone);
    const minutesUntilEnd = (end - minutesNow + 1440) % 1440 || 1440;
    const minuteStart = at.getTime() - (at.getUTCSeconds() * 1000 + at.getUTCMilliseconds());
    let target = minuteStart + minutesUntilEnd * 60000;

    // Elapsed time and wall-clock minutes diverge when a DST change falls in
    // between, so re-measure the target in the zone and correct the drift.
    for (let i = 0; i < 2; i++) {
      const local = this.minutesInTimezone(new Date(target), preference.timezone);
      let drift = (end - local + 1440) % 1440;
      if (drift > 720) drift -= 1440;
      if (drift === 0) break;
      target += drift * 60000;
    }

    return Math.max(target - at.getTime(), 0);
  }

  private isValidTimeZone(timezone: string): boolean {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether a scheduled digest should be sent for `preference` right now.
   * Honours the user's enable/disable switch, their configured frequency
   * and hour, and defers (rather than sends) while they're in quiet
   * hours — the digest is picked up on a later run instead of being
   * silenced entirely.
   */
  isDigestDue(preference: NotificationPreference, at: Date = new Date()): boolean {
    if (!preference.digestEnabled) {
      return false;
    }

    if (this.isWithinQuietHours(preference, at)) {
      return false;
    }

    if (preference.digestFrequency === 'hourly') {
      return true;
    }

    const minutesNow = this.minutesInTimezone(at, preference.timezone);
    const currentHour = Math.floor(minutesNow / 60);
    return currentHour === (preference.digestHour ?? 9);
  }

  /**
   * All users with digests enabled whose digest is due to run right now,
   * per `isDigestDue`. Used by the scheduled digest job.
   */
  async findPreferencesDueForDigest(at: Date = new Date()): Promise<NotificationPreference[]> {
    const candidates = await this.preferenceRepository.find({ where: { digestEnabled: true } });
    return candidates.filter((preference) => this.isDigestDue(preference, at));
  }

  async getTypePreferences(userId: string): Promise<TypePreferencesResponse> {
    const preference = await this.findOrCreate(userId);
    return this.typeToggleMap(preference);
  }

  /**
   * Only provided fields are changed; omitted fields keep their current value.
   */
  async updateTypePreferences(
    userId: string,
    dto: UpdateTypePreferencesDto,
  ): Promise<TypePreferencesResponse> {
    const preference = await this.findOrCreate(userId);

    if (dto.matches !== undefined) preference.matchesEnabled = dto.matches;
    if (dto.messages !== undefined) preference.messagesEnabled = dto.messages;
    if (dto.promotions !== undefined) preference.promotionsEnabled = dto.promotions;

    const saved = await this.preferenceRepository.save(preference);
    return this.typeToggleMap(saved);
  }

  /**
   * Whether a user has opted in to a notification type. Call before dispatch.
   */
  async isTypeEnabled(userId: string, toggle: TypeToggle): Promise<boolean> {
    const preference = await this.findOrCreate(userId);
    return this.typeToggleMap(preference)[toggle];
  }

  private typeToggleMap(preference: NotificationPreference): TypePreferencesResponse {
    return {
      matches: preference.matchesEnabled,
      messages: preference.messagesEnabled,
      promotions: preference.promotionsEnabled,
    };
  }

  private toMinutes(hhmm: string): number {
    const [hours, minutes] = hhmm.split(':').map(Number);
    return hours * 60 + minutes;
  }

  private minutesInTimezone(at: Date, timezone: string): number {
    try {
      const formatted = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(at);
      return this.toMinutes(formatted);
    } catch {
      return at.getUTCHours() * 60 + at.getUTCMinutes();
    }
  }

  /**
   * Unsubscribe a user from a specific type and channel.
   * Used by unsubscribe links in emails.
   */
  async unsubscribe(
    userId: string,
    type: NotificationType,
    channel: NotificationChannel,
  ): Promise<PreferencesResponse> {
    const dto: UpdatePreferencesDto = {
      [type]: { [channel]: false },
    };
    return this.updatePreferences(userId, dto);
  }

  private async findOrCreate(userId: string): Promise<NotificationPreference> {
    const existing = await this.preferenceRepository.findOne({
      where: { userId },
    });

    if (existing) return existing;

    // Create with defaults defined on the entity columns
    const preference = this.preferenceRepository.create({ userId });
    return this.preferenceRepository.save(preference);
  }

  private toResponse(preference: NotificationPreference): PreferencesResponse {
    return {
      userId: preference.userId,
      tradeUpdates: {
        email: preference.tradeUpdatesEmail,
        push: preference.tradeUpdatesPush,
      },
      signalPerformance: {
        email: preference.signalPerformanceEmail,
        push: preference.signalPerformancePush,
      },
      systemAlerts: {
        email: preference.systemAlertsEmail,
        push: preference.systemAlertsPush,
      },
      marketing: {
        email: preference.marketingEmail,
        push: preference.marketingPush,
      },
      quietHours: {
        enabled: preference.quietHoursEnabled,
        start: preference.quietHoursStart,
        end: preference.quietHoursEnd,
        timezone: preference.timezone,
      },
      thresholds: preference.thresholds || {},
      digest: {
        enabled: preference.digestEnabled,
        frequency: preference.digestFrequency,
        hour: preference.digestHour,
      },
      locale: preference.locale,
      updatedAt: preference.updatedAt,
    };
  }
}
