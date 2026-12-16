import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EMAIL_HANDOFF_GRACE_MS } from './email-handoff.service.js';

@Injectable()
export class DispatchSweepService {
  constructor(private readonly prisma: PrismaService) {}

  async runOnce(now: Date = new Date()): Promise<{ swept: number }> {
    const cutoff = new Date(now.getTime() - EMAIL_HANDOFF_GRACE_MS);
    const stale = await this.prisma.proposal.findMany({
      where: {
        status: 'APPROVED',
        dispatchClaimedAt: { not: null, lte: cutoff },
      },
      select: { id: true },
      orderBy: [{ dispatchClaimedAt: 'asc' }, { id: 'asc' }],
      take: 50,
    });
    const results = await Promise.all(
      stale.map((proposal) => this.sweepOne(proposal.id, cutoff)),
    );
    return { swept: results.filter(Boolean).length };
  }

  private async sweepOne(proposalId: string, cutoff: Date): Promise<boolean> {
    const meta = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: { invoiceId: true },
    });
    if (!meta) return false;

    return this.prisma.$transaction(
      async (tx) => {
        // Lock order: invoice first, then proposal.
        if (meta.invoiceId) {
          const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "invoices"
            WHERE "id" = CAST(${meta.invoiceId} AS uuid)
            FOR UPDATE
          `;
          if (locked.length === 0) return false;
        }
        await tx.$queryRaw`
          SELECT "id" FROM "proposals"
          WHERE "id" = CAST(${proposalId} AS uuid)
          FOR UPDATE
        `;
        const proposal = await tx.proposal.findUnique({
          where: { id: proposalId },
          select: {
            id: true,
            workspaceId: true,
            status: true,
            approvedVersion: true,
            dispatchClaimedAt: true,
          },
        });
        if (
          !proposal ||
          proposal.status !== 'APPROVED' ||
          !proposal.dispatchClaimedAt ||
          proposal.dispatchClaimedAt.getTime() > cutoff.getTime()
        ) {
          return false;
        }
        const updated = await tx.proposal.updateMany({
          where: {
            id: proposal.id,
            status: 'APPROVED',
            dispatchClaimedAt: { lte: cutoff },
          },
          data: { status: 'UNCONFIRMED' },
        });
        if (updated.count !== 1) return false;
        await tx.auditEvent.create({
          data: {
            workspaceId: proposal.workspaceId,
            proposalId: proposal.id,
            actorKind: 'SYSTEM',
            action: 'EMAIL_DISPATCHED',
            version: proposal.approvedVersion,
            outcome: 'UNCONFIRMED',
          },
          select: { id: true },
        });
        return true;
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
  }
}
