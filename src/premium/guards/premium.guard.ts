import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Subscription } from '../entities/subscription.entity';
import { SubscriptionCacheService } from '../services/subscription-cache.service';

export const PREMIUM_FEATURE_KEY = 'premium_feature';

export interface PremiumFeatureMetadata {
  feature: string;
  upgradeMessage?: string;
}

const DEFAULT_UPGRADE_MESSAGE =
  'This feature requires an active premium subscription. Please upgrade your plan to continue.';

@Injectable()
export class PremiumGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(Subscription)
    private readonly subscriptionRepository: Repository<Subscription>,
    private readonly subscriptionCache: SubscriptionCacheService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request?.user;

    if (!user?.id) {
      throw new ForbiddenException(DEFAULT_UPGRADE_MESSAGE);
    }

    const metadata = this.reflector.getAllAndOverride<PremiumFeatureMetadata>(
      PREMIUM_FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );

    const isActive = await this.hasActiveSubscription(user.id);

    if (!isActive) {
      const message = metadata?.upgradeMessage ?? DEFAULT_UPGRADE_MESSAGE;
      throw new ForbiddenException(message);
    }

    return true;
  }

  private async hasActiveSubscription(userId: string): Promise<boolean> {
    const cached = await this.subscriptionCache.get(userId);

    if (cached !== null && cached !== undefined) {
      return this.isSubscriptionActive(cached);
    }

    const subscription = await this.subscriptionRepository.findOne({
      where: { userId },
      order: { updatedAt: 'DESC' },
    });

    if (!subscription) {
      await this.subscriptionCache.set(userId, null);
      return false;
    }

    await this.subscriptionCache.set(userId, subscription);
    return this.isSubscriptionActive(subscription);
  }

  private isSubscriptionActive(subscription: Subscription | null): boolean {
    if (!subscription) {
      return false;
    }

    const activeStatuses = ['active', 'trialing'];
    if (!activeStatuses.includes(subscription.status)) {
      return false;
    }

    if (subscription.currentPeriodEnd) {
      const expiry = new Date(subscription.currentPeriodEnd).getTime();
      if (Number.isNaN(expiry) || expiry <= Date.now()) {
        return false;
      }
    }

    return true;
  }
}
