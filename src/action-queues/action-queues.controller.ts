import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { Paginated } from '../common/interceptors/transform.interceptor.js';
import { ActionQueuesService } from './action-queues.service.js';
import { QueryActionQueueDto } from './dto/query-action-queue.dto.js';

@ApiTags('Action Queues')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('action-queues')
export class ActionQueuesController {
  constructor(private readonly actionQueuesService: ActionQueuesService) {}

  @Get('current/items')
  @ApiOperation({ summary: '[AUTH] List billing actions' })
  async current(
    @Query() query: QueryActionQueueDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.actionQueuesService.current(query, userId);
    return new Paginated(result.data, result.meta);
  }
}
