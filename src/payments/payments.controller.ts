import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import {
  MessageResponse,
  Paginated,
} from '../common/interceptors/transform.interceptor.js';
import { QueryPaymentsDto } from './dto/query-payments.dto.js';
import { RecordTransferDto } from './dto/record-transfer.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('invoices/:invoiceId/record-transfer')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: '[AUTH] Record checked transfer' })
  async recordTransfer(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() dto: RecordTransferDto,
    @CurrentUser('id') userId: string,
  ) {
    const payment = await this.paymentsService.recordTransfer(
      invoiceId,
      dto,
      userId,
    );
    return new MessageResponse(payment, 'Transfer recorded');
  }

  @Get('payments')
  @ApiOperation({ summary: '[AUTH] List payments' })
  async findAll(
    @Query() query: QueryPaymentsDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.paymentsService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }
}
