import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { CreateClientDto } from './dto/create-client.dto.js';
import { QueryClientsDto } from './dto/query-clients.dto.js';

export const clientSelect = {
  id: true,
  displayName: true,
  email: true,
  createdAt: true,
} satisfies Prisma.ClientSelect;

@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async create(dto: CreateClientDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    return this.prisma.client.create({
      data: {
        workspaceId: workspace.id,
        displayName: dto.displayName,
        email: dto.email,
      },
      select: clientSelect,
    });
  }

  async findAll(query: QueryClientsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.ClientWhereInput = { workspaceId: workspace.id };
    if (query.search) {
      where.OR = [
        { displayName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.client.findMany({
        where,
        select: clientSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.client.count({ where }),
    ]);

    return paginate(data, total, query.page, query.limit);
  }
}
