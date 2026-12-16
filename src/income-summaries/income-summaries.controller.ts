import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { IncomeSummariesService } from './income-summaries.service.js';

@ApiTags('Income Summaries')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('income-summaries')
export class IncomeSummariesController {
  constructor(
    private readonly incomeSummariesService: IncomeSummariesService,
  ) {}

  @Get('current')
  @ApiOperation({ summary: '[AUTH] Read income totals' })
  current(@CurrentUser('id') userId: string) {
    return this.incomeSummariesService.current(userId);
  }
}
