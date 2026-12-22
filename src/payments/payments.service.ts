import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { UsersService } from '../users/users.service';

export interface CheckoutSessionResult {
  url: string;
  sessionId: string;
}

export interface SubscriptionStatus {
  plan: string;
  expiryDate: Date | null;
  active: boolean;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;
  private readonly priceId: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly usersService: UsersService,
  ) {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    if (!secretKey) {
      throw new Error('STRIPE_SECRET_KEY is not configured');
    }
    this.stripe = new Stripe(secretKey, {
      apiVersion: '2023-10-16',
    });
    this.webhookSecret = this.configService.get<string>('STRIPE_WEBHOOK_SECRET') ?? '';
    this.priceId = this.configService.get<string>('STRIPE_PREMIUM_PRICE_ID') ?? '';
  }

  async createCheckoutSession(userId: string, email?: string): Promise<CheckoutSessionResult> {
    if (!this.priceId) {
      throw new BadRequestException('Premium price is not configured');
    }

    const successUrl =
      this.configService.get<string>('STRIPE_SUCCESS_URL') ??
      'http://localhost:3000/payments/success?session_id={CHECKOUT_SESSION_ID}';
    const cancelUrl =
      this.configService.get<string>('STRIPE_CANCEL_URL') ?? 'http://localhost:3000/payments/cancel';

    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: this.priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: userId,
      customer_email: email,
      metadata: { userId },
    });

    if (!session.url) {
      throw new BadRequestException('Failed to create Stripe Checkout session');
    }

    return { url: session.url, sessionId: session.id };
  }

  constructEvent(payload: Buffer | string, signature: string): Stripe.Event {
    if (!this.webhookSecret) {
      throw new BadRequestException('Stripe webhook secret is not configured');
    }
    try {
      return this.stripe.webhooks.constructEvent(payload, signature, this.webhookSecret);
    } catch (err) {
      this.logger.warn(`Stripe webhook signature verification failed: ${(err as Error).message}`);
      throw new BadRequestException('Invalid Stripe webhook signature');
    }
  }

  async handleWebhookEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.client_reference_id ?? session.metadata?.userId;
        if (!userId) {
          this.logger.warn(`Checkout session ${session.id} missing userId`);
          return;
        }
        const expiryDate = await this.resolveExpiryDate(session.subscription as string | null);
        await this.usersService.updateSubscription(userId, 'premium', expiryDate);
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        const userId = subscription.metadata?.userId;
        if (!userId) {
          this.logger.warn(`Subscription ${subscription.id} missing userId`);
          return;
        }
        const active = subscription.status === 'active' || subscription.status === 'trialing';
        const expiryDate = active
          ? new Date(subscription.current_period_end * 1000)
          : null;
        await this.usersService.updateSubscription(userId, active ? 'premium' : 'free', expiryDate);
        break;
      }
      default:
        this.logger.debug(`Unhandled Stripe event type: ${event.type}`);
    }
  }

  async getSubscriptionStatus(userId: string): Promise<SubscriptionStatus> {
    const user = await this.usersService.findById(userId);
    const plan = user?.subscriptionPlan ?? 'free';
    const expiryDate = user?.subscriptionExpiry ?? null;
    const active = plan === 'premium' && (!expiryDate || expiryDate > new Date());
    return { plan, expiryDate, active };
  }

  private async resolveExpiryDate(subscriptionId: string | null): Promise<Date | null> {
    if (!subscriptionId) {
      return null;
    }
    try {
      const subscription = await this.stripe.subscriptions.retrieve(subscriptionId);
      return new Date(subscription.current_period_end * 1000);
    } catch (err) {
      this.logger.warn(`Failed to retrieve subscription ${subscriptionId}: ${(err as Error).message}`);
      return null;
    }
  }
}
