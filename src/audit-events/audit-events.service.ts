import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { formatDateOnly } from '../common/helpers/date.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { parseFacts } from '../proposals/proposal.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { QueryAuditEventsDto } from './dto/query-audit-events.dto.js';

export const auditEventSelect = {
  id: true,
  proposalId: true,
  actorKind: true,
  actorUserId: true,
  action: true,
  version: true,
  outcome: true,
  createdAt: true,
} satisfies Prisma.AuditEventSelect;

const auditRevisionSelect = {
  version: true,
  reason: true,
  facts: true,
  dueOn: true,
  recipientEmail: true,
  emailSubject: true,
  emailBody: true,
} satisfies Prisma.ProposalRevisionSelect;

@Injectable()
export class AuditEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async findAll(query: QueryAuditEventsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.AuditEventWhereInput = {
      workspaceId: workspace.id,
    };
    if (query.proposalId) where.proposalId = query.proposalId;

    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.auditEvent.findMany({
          where,
          select: auditEventSelect,
          skip: query.skip,
          take: query.limit,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const total = await tx.auditEvent.count({ where });

        const revisions = new Map<
          number,
          {
            version: number;
            reason: string;
            facts: ReturnType<typeof parseFacts>;
            dueOn: string | null;
            recipientEmail: string | null;
            emailSubject: string | null;
            emailBody: string | null;
          }
        >();
        if (query.proposalId) {
          const versions = rows
            .map((row) => row.version)
            .filter((version): version is number => version !== null);
          if (versions.length > 0) {
            const revisionRows = await tx.proposalRevision.findMany({
              where: {
                proposalId: query.proposalId,
                version: { in: versions },
              },
              select: auditRevisionSelect,
            });
            for (const revision of revisionRows) {
              revisions.set(revision.version, {
                version: revision.version,
                reason: revision.reason,
                facts: parseFacts(revision.facts),
                dueOn: revision.dueOn ? formatDateOnly(revision.dueOn) : null,
                recipientEmail: revision.recipientEmail,
                emailSubject: revision.emailSubject,
                emailBody: revision.emailBody,
              });
            }
          }
        }

        const data = rows.map((row) => {
          const revision =
            query.proposalId && row.version !== null
              ? revisions.get(row.version)
              : undefined;
          return {
            id: row.id,
            proposalId: row.proposalId,
            actorKind: row.actorKind,
            actorUserId: row.actorUserId,
            action: row.action,
            version: row.version,
            outcome: row.outcome,
            createdAt: row.createdAt.toISOString(),
            ...(revision ? { revision } : {}),
          };
        });
        return paginate(data, total, query.page, query.limit);
      },
      { timeout: 20_000 },
    );
  }
}
