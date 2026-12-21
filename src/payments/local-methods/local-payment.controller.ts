import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { RateLimit, RateLimitTier } from '../../common/decorators/rate-limit.decorator';
import { WebhookVerifierService } from '../../integrations/webhooks/webhook-verifier.service';
import { LocalPaymentService } from './local-payment.service';
import { MpesaWebhookHandler } from './webhooks/mpesa-webhook.handler';
import { PaystackWebhookHandler } from './webhooks/paystack-webhook.handler';
import { MpesaPaymentDto } from './dto/mpesa-payment.dto';
import { PaystackPaymentDto } from './dto/paystack-payment.dto';

@ApiTags('payments')
@Controller('payments/local')
export class LocalPaymentController {
  constructor(
    private readonly localPaymentService: LocalPaymentService,
    private readonly mpesaWebhookHandler: MpesaWebhookHandler,
    private readonly paystackWebhookHandler: PaystackWebhookHandler,
    private readonly webhookVerifier: WebhookVerifierService,
  ) {}

  @Get('providers')
  listAllProviders() {
    return this.localPaymentService.listAllProviders();
  }

  @Get('providers/:country')
  getProvidersForCountry(@Param('country') country: string) {
    return this.localPaymentService.getAvailableProviders(country);
  }

  @Post('mpesa/initiate')
  @RateLimit({ tier: RateLimitTier.PUBLIC, limit: 10, window: 60 })
  async initiateMpesa(@Body() dto: MpesaPaymentDto) {
    return this.localPaymentService.initiatePayment('KE', 'KES', {
      userId: dto.userId,
      amount: dto.amount,
      currency: 'KES',
      phoneNumber: dto.phoneNumber,
      metadata: dto.metadata,
    });
  }

  @Post('paystack/initiate')
  @RateLimit({ tier: RateLimitTier.PUBLIC, limit: 10, window: 60 })
  async initiatePaystack(@Body() dto: PaystackPaymentDto) {
    const country = dto.currency === 'NGN' ? 'NG' : dto.currency === 'GHS' ? 'GH' : 'NG';
    return this.localPaymentService.initiatePayment(country, dto.currency, {
      userId: dto.userId,
      amount: dto.amount,
      currency: dto.currency,
      metadata: { email: dto.email, ...dto.metadata },
    });
  }

  @Get(':paymentId/status')
  async getStatus(@Param('paymentId') paymentId: string) {
    return this.localPaymentService.getPaymentStatus(paymentId);
  }

  @Get('user/:userId')
  async getUserPayments(@Param('userId') userId: string) {
    return this.localPaymentService.getUserPayments(userId);
  }

  @Post('webhooks/mpesa')
  @RateLimit({ tier: RateLimitTier.PUBLIC, limit: 120, window: 60 })
  async mpesaWebhook(
    @Body() payload: Record<string, any>,
    @Headers('x-mpesa-signature') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    await this.webhookVerifier.validateRequest({
      rawBody: req.rawBody,
      parsedBody: payload,
      signatureHeader: signature,
      providerKeyName: 'MPESA_WEBHOOK_SECRET',
      provider: 'mpesa',
    });
    await this.mpesaWebhookHandler.handle(payload, signature);
    return { received: true };
  }

  @Post('webhooks/paystack')
  @RateLimit({ tier: RateLimitTier.PUBLIC, limit: 120, window: 60 })
  async paystackWebhook(
    @Body() payload: Record<string, any>,
    @Headers('x-paystack-signature') signature: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    await this.webhookVerifier.validateRequest({
      rawBody: req.rawBody,
      parsedBody: payload,
      signatureHeader: signature,
      providerKeyName: 'PAYSTACK_SECRET_KEY',
      algorithm: 'sha512',
      provider: 'paystack',
    });
    await this.paystackWebhookHandler.handle(payload, signature);
    return { received: true };
  }
}
