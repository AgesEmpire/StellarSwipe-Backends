import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/user.entity';

const SUBSCRIPTION_CACHE_TTL_SECONDS = 60;
const SUBSCRIPTION_CACHE_PREFIX = 'premium:subscription:';

export interface SubscriptionStatus {
  isPremium: boolean;
  expiresAt: Date | null;
}

@Injectable()
export class PremiumService {
  private readonly logger = new Logger(PremiumService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  /**
   * Returns whether the given user currently has an active premium subscription.
   * Checks the Redis cache first and falls back to the database on a cache miss.
   */
  async isPremium(userId: string): Promise<boolean> {
    const status = await this.getSubscriptionStatus(userId);
    return status.isPremium;
  }

  async getSubscriptionStatus(userId: string): Promise<SubscriptionStatus> {
    const cached = await this.readCache(userId);
    if (cached) {
      return cached;
    }

    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'isPremium', 'premiumExpiresAt'],
    });

    const status: SubscriptionStatus = {
      isPremium: this.isActive(user?.isPremium, user?.premiumExpiresAt),
      expiresAt: user?.premiumExpiresAt ?? null,
    };

    await this.writeCache(userId, status);
    return status;
  }

  /**
   * Invalidates the cached subscription status for a user. Called after each
   * Stripe webhook event so the next guard check reads fresh data.
   */
  async invalidateSubscriptionCache(userId: string): Promise<void> {
    const client = this.getRedisClient();
    if (!client) {
      return;
    }
    try {
      await client.del(`${SUBSCRIPTION_CACHE_PREFIX}${userId}`);
    } catch (error) {
      this.logger.warn(
        `Failed to invalidate subscription cache for user ${userId}: ${error}`,
      );
    }
  }

  /**
   * Refreshes the cached subscription status after a Stripe webhook event.
   */
  async refreshSubscriptionStatus(userId: string): Promise<SubscriptionStatus> {
    await this.invalidateSubscriptionCache(userId);
    return this.getSubscriptionStatus(userId);
  }

  private isActive(
    isPremium: boolean | undefined,
    expiresAt: Date | null | undefined,
  ): boolean {
    if (!isPremium) {
      return false;
    }
    if (!expiresAt) {
      return true;
    }
    return new Date(expiresAt).getTime() > Date.now();
  }

  private async readCache(userId: string): Promise<SubscriptionStatus | null> {
    const client = this.getRedisClient();
    if (!client) {
      return null;
    }
    try {
      const raw = await client.get(`${SUBSCRIPTION_CACHE_PREFIX}${userId}`);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw);
      return {
        isPremium: Boolean(parsed.isPremium),
        expiresAt: parsed.expiresAt ? new Date(parsed.expiresAt) : null,
      };
    } catch (error) {
      this.logger.warn(
        `Failed to read subscription cache for user ${userId}: ${error}`,
      );
      return null;
    }
  }

  private async writeCache(
    userId: string,
    status: SubscriptionStatus,
  ): Promise<void> {
    const client = this.getRedisClient();
    if (!client) {
      return;
    }
    try {
      await client.set(
        `${SUBSCRIPTION_CACHE_PREFIX}${userId}`,
        JSON.stringify({
          isPremium: status.isPremium,
          expiresAt: status.expiresAt ? status.expiresAt.toISOString() : null,
        }),
        'EX',
        SUBSCRIPTION_CACHE_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to write subscription cache for user ${userId}: ${error}`,
      );
    }
  }

  private getRedisClient(): {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, mode: string, ttl: number): Promise<unknown>;
    del(key: string): Promise<unknown>;
  } | null {
    const globalRedis = (globalThis as any).redisClient;
    return globalRedis ?? null;
  }
}
