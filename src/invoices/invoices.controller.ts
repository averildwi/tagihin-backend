import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import {
  MessageResponse,
  Paginated,
} from '../common/interceptors/transform.interceptor.js';
import { CreateInvoiceDto } from './dto/create-invoice.dto.js';
import { QueryInvoicesDto } from './dto/query-invoices.dto.js';
import { InvoicesService } from './invoices.service.js';

@ApiTags('Invoices')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('invoices')
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  @ApiOperation({ summary: '[AUTH] Create one-off invoice' })
  async create(
    @Body() dto: CreateInvoiceDto,
    @CurrentUser('id') userId: string,
  ) {
    const invoice = await this.invoicesService.createOneOff(dto, userId);
    return new MessageResponse(invoice, 'Invoice created');
  }

  @Get()
  @ApiOperation({ summary: '[AUTH] List invoices' })
  async findAll(
    @Query() query: QueryInvoicesDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.invoicesService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }

  @Get(':invoiceId')
  @ApiOperation({ summary: '[AUTH] Read invoice' })
  findOne(
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.invoicesService.findOne(invoiceId, userId);
  }
}
