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
import { CreateProjectDto } from './dto/create-project.dto.js';
import { QueryProjectsDto } from './dto/query-projects.dto.js';
import { ProjectsService } from './projects.service.js';

@ApiTags('Projects')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Post('clients/:clientId/projects')
  @ApiOperation({ summary: '[AUTH] Create project' })
  async create(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Body() dto: CreateProjectDto,
    @CurrentUser('id') userId: string,
  ) {
    const project = await this.projectsService.create(dto, clientId, userId);
    return new MessageResponse(project, 'Project created');
  }

  @Get('projects')
  @ApiOperation({ summary: '[AUTH] List projects' })
  async findAll(
    @Query() query: QueryProjectsDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.projectsService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }

  @Get('projects/:projectId')
  @ApiOperation({ summary: '[AUTH] Read project' })
  findOne(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectsService.findOne(projectId, userId);
  }
}
