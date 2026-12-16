import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { MessageResponse } from '../common/interceptors/transform.interceptor.js';
import { CreatePaymentPromiseDto } from './dto/create-payment-promise.dto.js';
import { PaymentPromisesService } from './payment-promises.service.js';

@ApiTags('Payment Promises')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('invoices')
export class PaymentPromisesController {
  constructor(
    private readonly paymentPromisesService: PaymentPromisesService,
  ) {}

  @Post(':invoiceId/payment-promises')
  @ApiOperation({ summary: '[AUTH] Record payment promise' })
  async create(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() dto: CreatePaymentPromiseDto,
    @CurrentUser('id') userId: string,
  ) {
    const promise = await this.paymentPromisesService.create(
      invoiceId,
      dto,
      userId,
    );
    return new MessageResponse(promise, 'Payment promise recorded');
  }
}
