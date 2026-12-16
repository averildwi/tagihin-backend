import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MilestoneTrigger } from '../../generated/prisma/client.js';
import { wibToday } from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { mapMilestone, milestoneSelect } from './milestone.helper.js';

@Injectable()
export class MilestonesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async confirmProgress(milestoneId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      select: {
        ...milestoneSelect,
        project: {
          select: {
            client: { select: { workspaceId: true } },
          },
        },
      },
    });
    if (!milestone) throw new NotFoundException('Milestone not found');
    if (milestone.project.client.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }
    if (milestone.trigger !== MilestoneTrigger.PROGRESS) {
      throw new BadRequestException('Invalid state');
    }

    // Conditional first confirmation: a repeat or parallel request cannot overwrite it.
    await this.prisma.milestone.updateMany({
      where: { id: milestone.id, progressConfirmedAt: null },
      data: { progressConfirmedAt: new Date() },
    });

    const updated = await this.prisma.milestone.findUnique({
      where: { id: milestone.id },
      select: milestoneSelect,
    });
    if (!updated) throw new NotFoundException('Milestone not found');
    return mapMilestone(updated, wibToday());
  }
}
