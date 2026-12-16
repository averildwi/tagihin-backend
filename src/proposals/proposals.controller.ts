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
import { ApproveProposalDto } from './dto/approve-proposal.dto.js';
import { QueryProposalsDto } from './dto/query-proposals.dto.js';
import { ReviseProposalDto } from './dto/revise-proposal.dto.js';
import { SkipProposalDto } from './dto/skip-proposal.dto.js';
import { ProposalsService } from './proposals.service.js';

@ApiTags('Proposals')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('proposals')
export class ProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Get()
  @ApiOperation({ summary: '[AUTH] List proposals' })
  async findAll(
    @Query() query: QueryProposalsDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.proposalsService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }

  @Get(':proposalId')
  @ApiOperation({ summary: '[AUTH] Read current proposal' })
  findOne(
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.proposalsService.findOne(proposalId, userId);
  }

  @Post(':proposalId/revise')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: '[AUTH] Revise pending proposal' })
  async revise(
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @Body() dto: ReviseProposalDto,
    @CurrentUser('id') userId: string,
  ) {
    const proposal = await this.proposalsService.revise(
      proposalId,
      dto,
      userId,
    );
    return new MessageResponse(proposal, 'Proposal revised');
  }

  @Post(':proposalId/approve')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: '[AUTH] Approve current proposal' })
  async approve(
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @Body() dto: ApproveProposalDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.proposalsService.approve(proposalId, dto, userId);
    return new MessageResponse(result, 'Proposal processed');
  }

  @Post(':proposalId/skip')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: '[AUTH] Skip current proposal' })
  async skip(
    @Param('proposalId', ParseUUIDPipe) proposalId: string,
    @Body() dto: SkipProposalDto,
    @CurrentUser('id') userId: string,
  ) {
    const proposal = await this.proposalsService.skip(proposalId, dto, userId);
    return new MessageResponse(proposal, 'Proposal skipped');
  }
}
