import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { formatDateOnly, wibToday } from '../common/helpers/date.helper.js';
import { idrToString } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { deriveMilestoneStatus } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import {
  QueryActionQueueDto,
  type ActionQueueKind,
} from './dto/query-action-queue.dto.js';

export interface ActionQueueItem {
  kind: ActionQueueKind;
  proposalId: string | null;
  invoiceId: string | null;
  eventId: string | null;
  reconciliationStatus: 'NEEDS_REVIEW' | null;
  projectId: string | null;
  milestoneId: string | null;
  title: string;
  amountIdr: string | null;
  dueOn: string | null;
}

const KIND_PRIORITY: Record<ActionQueueKind, number> = {
  RECONCILE_PAYMENT: 0,
  REVIEW_PAYMENT: 1,
  REVIEW_PROPOSAL: 2,
  BILL_MILESTONE: 3,
};

@Injectable()
export class ActionQueuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async current(query: QueryActionQueueDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const today = wibToday();

    const items = await this.prisma.$transaction(
      async (tx) => {
        const proposals = await tx.proposal.findMany({
          where: {
            workspaceId: workspace.id,
            status: 'PENDING',
            type: { in: ['ISSUE_INVOICE', 'SEND_REMINDER'] },
          },
          select: {
            id: true,
            type: true,
            milestoneId: true,
            invoiceId: true,
            revisions: {
              orderBy: { version: 'desc' },
              take: 1,
              select: { dueOn: true },
            },
            milestone: {
              select: {
                id: true,
                label: true,
                amountIdr: true,
                agreedDueOn: true,
                projectId: true,
              },
            },
            invoice: {
              select: {
                id: true,
                reference: true,
                amountIdr: true,
                dueOn: true,
                milestoneId: true,
                milestone: { select: { projectId: true } },
              },
            },
          },
        });
        const paymentReviewInvoices = await tx.invoice.findMany({
          where: {
            client: { workspaceId: workspace.id },
            status: 'PAYMENT_REVIEW',
          },
          select: {
            id: true,
            reference: true,
            amountIdr: true,
            dueOn: true,
            milestoneId: true,
            milestone: { select: { projectId: true } },
            proposals: {
              where: { type: 'SETTLE_PAYMENT', status: 'PENDING' },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { id: true },
            },
          },
        });
        const reconciliationEvents = await tx.paymentEvent.findMany({
          where: {
            result: { in: ['DEFERRED', 'RECONCILIATION_REQUIRED'] },
            qrRequest: {
              invoice: { client: { workspaceId: workspace.id } },
            },
          },
          select: {
            id: true,
            qrRequest: {
              select: {
                invoice: {
                  select: {
                    id: true,
                    reference: true,
                    amountIdr: true,
                    dueOn: true,
                    milestoneId: true,
                    milestone: { select: { projectId: true } },
                  },
                },
              },
            },
          },
        });
        const milestones = await tx.milestone.findMany({
          where: {
            project: { client: { workspaceId: workspace.id } },
            invoice: { is: null },
          },
          select: {
            id: true,
            projectId: true,
            label: true,
            amountIdr: true,
            trigger: true,
            readyOn: true,
            progressConfirmedAt: true,
            agreedDueOn: true,
          },
        });

        const rows: ActionQueueItem[] = [];
        const seen = new Set<string>();
        const push = (item: ActionQueueItem, key: string) => {
          if (seen.has(key)) return;
          seen.add(key);
          rows.push(item);
        };

        for (const proposal of proposals) {
          const revision = proposal.revisions[0] ?? null;
          const isIssue = proposal.type === 'ISSUE_INVOICE';
          const projectId = isIssue
            ? (proposal.milestone?.projectId ?? null)
            : (proposal.invoice?.milestone?.projectId ?? null);
          const milestoneId = isIssue
            ? proposal.milestoneId
            : (proposal.invoice?.milestoneId ?? proposal.milestoneId);
          const title = isIssue
            ? (proposal.milestone?.label ?? 'Invoice proposal')
            : (proposal.invoice?.reference ?? 'Payment reminder');
          const amountIdr = isIssue
            ? proposal.milestone
              ? idrToString(proposal.milestone.amountIdr)
              : null
            : proposal.invoice
              ? idrToString(proposal.invoice.amountIdr)
              : null;
          const dueOn = isIssue
            ? revision?.dueOn
              ? formatDateOnly(revision.dueOn)
              : proposal.milestone?.agreedDueOn
                ? formatDateOnly(proposal.milestone.agreedDueOn)
                : null
            : proposal.invoice
              ? formatDateOnly(proposal.invoice.dueOn)
              : null;
          push(
            {
              kind: 'REVIEW_PROPOSAL',
              proposalId: proposal.id,
              invoiceId: proposal.invoiceId,
              eventId: null,
              reconciliationStatus: null,
              projectId,
              milestoneId,
              title,
              amountIdr,
              dueOn,
            },
            `REVIEW_PROPOSAL:${proposal.id}`,
          );
        }

        for (const invoice of paymentReviewInvoices) {
          push(
            {
              kind: 'REVIEW_PAYMENT',
              proposalId: invoice.proposals[0]?.id ?? null,
              invoiceId: invoice.id,
              eventId: null,
              reconciliationStatus: null,
              projectId: invoice.milestone?.projectId ?? null,
              milestoneId: invoice.milestoneId,
              title: invoice.reference,
              amountIdr: idrToString(invoice.amountIdr),
              dueOn: formatDateOnly(invoice.dueOn),
            },
            `REVIEW_PAYMENT:${invoice.id}`,
          );
        }

        for (const event of reconciliationEvents) {
          const invoice = event.qrRequest?.invoice;
          if (!invoice) continue;
          push(
            {
              kind: 'RECONCILE_PAYMENT',
              proposalId: null,
              invoiceId: invoice.id,
              eventId: event.id,
              reconciliationStatus: 'NEEDS_REVIEW',
              projectId: invoice.milestone?.projectId ?? null,
              milestoneId: invoice.milestoneId,
              title: invoice.reference,
              amountIdr: idrToString(invoice.amountIdr),
              dueOn: formatDateOnly(invoice.dueOn),
            },
            `RECONCILE_PAYMENT:${event.id}`,
          );
        }

        for (const milestone of milestones) {
          if (
            deriveMilestoneStatus(
              {
                trigger: milestone.trigger,
                readyOn: milestone.readyOn,
                progressConfirmedAt: milestone.progressConfirmedAt,
                invoice: null,
              },
              today,
            ) !== 'READY'
          ) {
            continue;
          }
          push(
            {
              kind: 'BILL_MILESTONE',
              proposalId: null,
              invoiceId: null,
              eventId: null,
              reconciliationStatus: null,
              projectId: milestone.projectId,
              milestoneId: milestone.id,
              title: milestone.label,
              amountIdr: idrToString(milestone.amountIdr),
              dueOn: milestone.agreedDueOn
                ? formatDateOnly(milestone.agreedDueOn)
                : null,
            },
            `BILL_MILESTONE:${milestone.id}`,
          );
        }

        return rows.sort((a, b) => {
          const priority = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
          if (priority !== 0) return priority;
          const dateA = a.dueOn ?? '9999-12-31';
          const dateB = b.dueOn ?? '9999-12-31';
          if (dateA !== dateB) return dateA < dateB ? -1 : 1;
          const idA =
            a.proposalId ?? a.invoiceId ?? a.eventId ?? a.milestoneId ?? '';
          const idB =
            b.proposalId ?? b.invoiceId ?? b.eventId ?? b.milestoneId ?? '';
          return idA < idB ? -1 : idA > idB ? 1 : 0;
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 20_000,
      },
    );

    const filtered = query.kind
      ? items.filter((item) => item.kind === query.kind)
      : items;
    const page = filtered.slice(query.skip, query.skip + query.limit);
    return paginate(page, filtered.length, query.page, query.limit);
  }
}
