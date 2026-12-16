import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { MessageResponse } from '../common/interceptors/transform.interceptor.js';
import { XenditPaymentWebhookDto } from './dto/xendit-payment-webhook.dto.js';
import { XenditCallbackGuard } from './xendit-callback.guard.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@Controller('webhooks')
export class XenditWebhooksController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('xendit')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @UseGuards(XenditCallbackGuard)
  @ApiOperation({
    summary: '[PUBLIC] Receive payment status',
    description:
      'Authenticated by the Xendit x-callback-token header; no JWT is required.',
  })
  async handle(@Body() dto: XenditPaymentWebhookDto) {
    await this.paymentsService.applyXenditEvent(dto);
    return new MessageResponse(null, 'Webhook acknowledged');
  }
}
