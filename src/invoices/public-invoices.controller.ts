import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ParseDocumentTokenPipe } from '../common/pipes/parse-document-token.pipe.js';
import { QrService } from '../payments/xendit/qr.service.js';
import { InvoicesService } from './invoices.service.js';

@ApiTags('Public Invoices')
@Controller('public-invoices')
export class PublicInvoicesController {
  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly qrService: QrService,
  ) {}

  @Get(':token')
  @ApiOperation({ summary: '[PUBLIC] Read linked invoice' })
  findPublic(@Param('token', ParseDocumentTokenPipe) token: string) {
    return this.invoicesService.findPublic(token);
  }

  @Post(':token/prepare-qr')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: '[PUBLIC] Prepare linked test QR',
    description:
      'Scoped by the opaque invoice document token in the path; no JWT is required.',
  })
  prepareQr(@Param('token', ParseDocumentTokenPipe) token: string) {
    return this.qrService.prepareQr(token);
  }
}
