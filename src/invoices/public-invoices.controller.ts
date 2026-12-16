import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ParseDocumentTokenPipe } from '../common/pipes/parse-document-token.pipe.js';
import { InvoicesService } from './invoices.service.js';

@ApiTags('Public Invoices')
@Controller('public-invoices')
export class PublicInvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get(':token')
  @ApiOperation({ summary: '[PUBLIC] Read linked invoice' })
  findPublic(@Param('token', ParseDocumentTokenPipe) token: string) {
    return this.invoicesService.findPublic(token);
  }
}
