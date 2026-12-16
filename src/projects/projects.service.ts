import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { parseDateOnly, wibToday } from '../common/helpers/date.helper.js';
import { parseIdr } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { mapMilestone, milestoneSelect } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { CreateProjectDto } from './dto/create-project.dto.js';
import { QueryProjectsDto } from './dto/query-projects.dto.js';

export const projectSelect = {
  id: true,
  clientId: true,
  title: true,
  createdAt: true,
} satisfies Prisma.ProjectSelect;

export const projectDetailSelect = {
  ...projectSelect,
  milestones: {
    select: milestoneSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.ProjectSelect;

type ProjectDetailRow = Prisma.ProjectGetPayload<{
  select: typeof projectDetailSelect;
}>;

function mapProjectDetail(project: ProjectDetailRow, today: string) {
  return {
    id: project.id,
    clientId: project.clientId,
    title: project.title,
    createdAt: project.createdAt,
    milestones: project.milestones.map((milestone) =>
      mapMilestone(milestone, today),
    ),
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async create(dto: CreateProjectDto, clientId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { id: true, workspaceId: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    if (client.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }

    const project = await this.prisma.project.create({
      data: {
        clientId: client.id,
        title: dto.title,
        milestones: {
          create: dto.milestones.map((milestone) => ({
            label: milestone.label,
            amountIdr: parseIdr(milestone.amountIdr),
            trigger: milestone.trigger,
            readyOn: milestone.readyOn
              ? parseDateOnly(milestone.readyOn)
              : null,
            progressCondition: milestone.progressCondition ?? null,
            agreedDueOn: milestone.agreedDueOn
              ? parseDateOnly(milestone.agreedDueOn)
              : null,
          })),
        },
      },
      select: projectDetailSelect,
    });
    return mapProjectDetail(project, wibToday());
  }

  async findAll(query: QueryProjectsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.ProjectWhereInput = {
      client: { workspaceId: workspace.id },
    };
    if (query.clientId) where.clientId = query.clientId;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.project.findMany({
        where,
        select: projectSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.project.count({ where }),
    ]);

    return paginate(data, total, query.page, query.limit);
  }

  async findOne(projectId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const row = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: {
        ...projectDetailSelect,
        client: { select: { workspaceId: true } },
      },
    });
    if (!row) throw new NotFoundException('Project not found');
    if (row.client.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }
    const { client: _client, ...project } = row;
    return mapProjectDetail(project, wibToday());
  }
}
