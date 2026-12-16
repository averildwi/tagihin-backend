import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { Paginated } from '../common/interceptors/transform.interceptor.js';
import { AuditEventsService } from './audit-events.service.js';
import { QueryAuditEventsDto } from './dto/query-audit-events.dto.js';

@ApiTags('Audit Events')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('audit-events')
export class AuditEventsController {
  constructor(private readonly auditEventsService: AuditEventsService) {}

  @Get()
  @ApiOperation({ summary: '[AUTH] List audit events' })
  async findAll(
    @Query() query: QueryAuditEventsDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.auditEventsService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }
}
