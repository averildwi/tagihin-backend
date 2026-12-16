import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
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
import { InvoicesService } from '../invoices/invoices.service.js';
import { IssueInvoiceDto } from './dto/issue-invoice.dto.js';
import { MilestonesService } from './milestones.service.js';

@ApiTags('Milestones')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('milestones')
export class MilestonesController {
  constructor(
    private readonly milestonesService: MilestonesService,
    private readonly invoicesService: InvoicesService,
  ) {}

  @Post(':milestoneId/confirm-progress')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[AUTH] Confirm progress' })
  async confirmProgress(
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @CurrentUser('id') userId: string,
  ) {
    const milestone = await this.milestonesService.confirmProgress(
      milestoneId,
      userId,
    );
    return new MessageResponse(milestone, 'Progress confirmed');
  }

  @Post(':milestoneId/issue-invoice')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '[AUTH] Issue milestone invoice' })
  async issueInvoice(
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: IssueInvoiceDto,
    @CurrentUser('id') userId: string,
  ) {
    const invoice = await this.invoicesService.issueMilestone(
      milestoneId,
      dto,
      userId,
    );
    return new MessageResponse(invoice, 'Invoice issued');
  }
}
