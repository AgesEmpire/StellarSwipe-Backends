import { Controller, Post, Req, Headers, HttpCode, Logger } from '@nestjs/common';
import { Request } from 'express';
import { StripeWebhookService } from './stripe-webhook.service';
import { SubscriptionCacheService } from '../premium/subscription-cache.service';

@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripeWebhookService: StripeWebhookService,
    private readonly subscriptionCache: SubscriptionCacheService,
  ) {}

  @Post()
  @HttpCode(200)
  async handleWebhook(
    @Req() req: Request,
    @Headers('stripe-signature') signature: string,
  ) {
    const event = this.stripeWebhookService.constructEvent(
      req.rawBody,
      signature,
    );

    await this.stripeWebhookService.handleEvent(event);

    // Refresh cached subscription status so premium guards see the latest state.
    const customerId = this.extractCustomerId(event);
    if (customerId) {
      await this.subscriptionCache.invalidateByCustomerId(customerId);
    }

    this.logger.log(`Processed Stripe webhook event: ${event.type}`);
    return { received: true };
  }

  private extractCustomerId(event: any): string | undefined {
    const object = event?.data?.object;
    return object?.customer ?? object?.customer_id ?? undefined;
  }
}
