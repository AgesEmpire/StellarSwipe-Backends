import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Req,
  Headers,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PendingDeletionRestoreGuard } from '../auth/guards/pending-deletion-restore.guard';
import { RolesGuard } from '../authorization/guards/roles.guard';
import { Roles } from '../authorization/decorators/roles.decorator';
import { UserProfileDto } from './dto/user-profile.dto';
import Stripe from 'stripe';

@Controller()
export class UsersController {
  private readonly stripe: Stripe;

  constructor(private readonly usersService: UsersService) {
    this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string, {
      apiVersion: '2023-10-16',
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/me')
  async getMyProfile(@Req() req: any) {
    const user = await this.usersService.findById(req.user.id);
    const profileCompletion = await this.usersService.getProfileCompletion(user);
    return { ...UserProfileDto.from(user), profileCompletion };
  }

  @UseGuards(JwtAuthGuard)
  @Get('users/me/subscription')
  async getMySubscription(@Req() req: any) {
    const user = await this.usersService.findById(req.user.id);
    return {
      plan: user?.subscriptionPlan ?? 'free',
      expiresAt: user?.subscriptionExpiresAt ?? null,
    };
  }

  /** Starts the grace period: the account is soft-deleted and scheduled for removal. */
  @UseGuards(JwtAuthGuard)
  @Delete('users/me')
  async deleteMyAccount(@Req() req: any) {
    const scheduledDeletionAt = await this.usersService.requestAccountDeletion(req.user.id);
    return { scheduledDeletionAt };
  }

  /** Cancels a pending deletion while the grace period is still open. */
  @UseGuards(PendingDeletionRestoreGuard)
  @Post('users/me/restore')
  async restoreMyAccount(@Req() req: any) {
    await this.usersService.restoreAccount(req.user.id);
    return { restored: true };
  }

  @UseGuards(JwtAuthGuard)
  @Delete('users/me')
  @HttpCode(HttpStatus.OK)
  async deleteMyAccount(@Req() req: any) {
    await this.usersService.softDelete(req.user.id);
    return { message: 'Account deactivated' };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('users/:id/restore')
  @HttpCode(HttpStatus.OK)
  async restoreUser(@Param('id', ParseUUIDPipe) id: string) {
    await this.usersService.restore(id);
    return { message: 'Account reactivated' };
  }

  @UseGuards(JwtAuthGuard)
  @Post('users/me/boost')
  async activateBoost(@Req() req: any) {
    const boostedUntil = await this.usersService.activateBoost(req.user.id);
    return { boostedUntil };
  }

  @UseGuards(JwtAuthGuard)
  @Post('payments/checkout')
  async createCheckoutSession(@Req() req: any, @Body() body: { priceId?: string }) {
    const priceId = body?.priceId ?? process.env.STRIPE_PREMIUM_PRICE_ID;
    if (!priceId) {
      throw new BadRequestException('Missing Stripe price id');
    }

    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: process.env.STRIPE_SUCCESS_URL ?? 'http://localhost:3000/premium/success',
      cancel_url: process.env.STRIPE_CANCEL_URL ?? 'http://localhost:3000/premium/cancel',
      client_reference_id: String(req.user.id),
      metadata: { userId: String(req.user.id) },
    });

    return { url: session.url };
  }

  @Post('payments/webhook')
  @HttpCode(200)
  async handleStripeWebhook(
    @Req() req: any,
    @Headers('stripe-signature') signature: string,
  ) {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET as string;
    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
    } catch (err) {
      throw new BadRequestException(`Webhook Error: ${(err as Error).message}`);
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.metadata?.userId ?? session.client_reference_id;
        if (userId) {
          await this.usersService.updateSubscription(userId, 'premium', new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
        }
        break;
      }
      case 'customer.subscription.deleted':
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        const userId = subscription.metadata?.userId;
        if (userId) {
          const active = subscription.status === 'active' || subscription.status === 'trialing';
          const expiresAt = active
            ? new Date((subscription as any).current_period_end * 1000)
            : null;
          await this.usersService.updateSubscription(userId, active ? 'premium' : 'free', expiresAt);
        }
        break;
      }
      default:
        break;
    }

    return { received: true };
  }
}
