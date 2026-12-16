import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MilestoneTrigger } from '../../generated/prisma/client.js';
import { wibToday } from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { mapMilestone, milestoneSelect } from './milestone.helper.js';

@Injectable()
export class MilestonesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly proposals: ProposalsService,
  ) {}

  async confirmProgress(milestoneId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);

    return this.prisma.$transaction(
      async (tx) => {
        // Proposal admission and manual billing share the milestone lock.
        const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "milestones"
        WHERE "id" = CAST(${milestoneId} AS uuid)
        FOR UPDATE
      `;
        if (locked.length === 0) {
          throw new NotFoundException('Milestone not found');
        }

        const milestone = await tx.milestone.findUnique({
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
        await tx.milestone.updateMany({
          where: { id: milestone.id, progressConfirmedAt: null },
          data: { progressConfirmedAt: new Date() },
        });
        await this.proposals.cancelMilestoneProposalsTx(
          tx,
          workspace.id,
          milestone.id,
        );

        const updated = await tx.milestone.findUnique({
          where: { id: milestone.id },
          select: milestoneSelect,
        });
        if (!updated) throw new NotFoundException('Milestone not found');
        return mapMilestone(updated, wibToday());
      },
      { timeout: 20_000 },
    );
  }
}
