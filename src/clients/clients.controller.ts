import {
  Body,
  Controller,
  Get,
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
import { ClientsService } from './clients.service.js';
import { CreateClientDto } from './dto/create-client.dto.js';
import { QueryClientsDto } from './dto/query-clients.dto.js';

@ApiTags('Clients')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('clients')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Post()
  @ApiOperation({ summary: '[AUTH] Create client' })
  async create(
    @Body() dto: CreateClientDto,
    @CurrentUser('id') userId: string,
  ) {
    const client = await this.clientsService.create(dto, userId);
    return new MessageResponse(client, 'Client created');
  }

  @Get()
  @ApiOperation({ summary: '[AUTH] List clients' })
  async findAll(
    @Query() query: QueryClientsDto,
    @CurrentUser('id') userId: string,
  ) {
    const result = await this.clientsService.findAll(query, userId);
    return new Paginated(result.data, result.meta);
  }
}
