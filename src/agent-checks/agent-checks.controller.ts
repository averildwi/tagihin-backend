import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { AgentChecksService } from './agent-checks.service.js';
import { RunAgentCheckDto } from './dto/run-agent-check.dto.js';

@ApiTags('Agent Checks')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('agent-checks')
export class AgentChecksController {
  constructor(private readonly agentChecksService: AgentChecksService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: '[AUTH] Run billing evaluation' })
  async run(@Body() dto: RunAgentCheckDto, @CurrentUser('id') userId: string) {
    return this.agentChecksService.evaluateWorkspace(userId, dto);
  }
}
