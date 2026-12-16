import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { wibToday } from '../common/helpers/date.helper.js';
import { idrToString } from '../common/helpers/idr.helper.js';
import { deriveMilestoneStatus } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';

@Injectable()
export class IncomeSummariesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async current(userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const snapshot = await this.prisma.$transaction(
      async (tx) => {
        const recorded = await tx.payment.aggregate({
          where: {
            status: 'RECORDED',
            invoice: { client: { workspaceId: workspace.id } },
          },
          _sum: { amountIdr: true },
        });
        const outstanding = await tx.invoice.aggregate({
          where: {
            status: 'OPEN',
            client: { workspaceId: workspace.id },
          },
          _sum: { amountIdr: true },
        });
        const detected = await tx.invoice.aggregate({
          where: {
            status: 'PAYMENT_REVIEW',
            client: { workspaceId: workspace.id },
          },
          _sum: { amountIdr: true },
        });
        const milestones = await tx.milestone.findMany({
          where: {
            project: { client: { workspaceId: workspace.id } },
            invoice: { is: null },
          },
          select: {
            amountIdr: true,
            trigger: true,
            readyOn: true,
            progressConfirmedAt: true,
          },
        });
        return {
          recordedIdr: recorded._sum.amountIdr ?? 0n,
          detectedIdr: detected._sum.amountIdr ?? 0n,
          outstandingIdr: outstanding._sum.amountIdr ?? 0n,
          milestones,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const today = wibToday();
    let readyUnbilledIdr = 0n;
    let notReadyIdr = 0n;
    for (const milestone of snapshot.milestones) {
      if (deriveMilestoneStatus(milestone, today) === 'READY') {
        readyUnbilledIdr += milestone.amountIdr;
      } else {
        notReadyIdr += milestone.amountIdr;
      }
    }

    return {
      currency: 'IDR' as const,
      recordedIdr: idrToString(snapshot.recordedIdr),
      detectedIdr: idrToString(snapshot.detectedIdr),
      outstandingIdr: idrToString(snapshot.outstandingIdr),
      readyUnbilledIdr: idrToString(readyUnbilledIdr),
      notReadyIdr: idrToString(notReadyIdr),
    };
  }
}
