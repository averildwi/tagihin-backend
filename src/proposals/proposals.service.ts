import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProposalType } from '../../generated/prisma/client.js';
import {
  formatDateOnly,
  parseDateOnly,
  wibToday,
} from '../common/helpers/date.helper.js';
import {
  generateInvoiceReference,
  generateShareToken,
} from '../common/helpers/invoice.helper.js';
import { idrToString } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { deriveMilestoneStatus } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { QueryProposalsDto } from './dto/query-proposals.dto.js';
import { ApproveProposalDto } from './dto/approve-proposal.dto.js';
import { ReviseProposalDto } from './dto/revise-proposal.dto.js';
import { SkipProposalDto } from './dto/skip-proposal.dto.js';
import { EmailHandoffService } from './email-handoff.service.js';
import {
  type AgentCandidate,
  type ProposalFact,
  type ProposalRevisionFields,
  computeEligibilityKey,
  factsToJson,
  hashPayload,
  isUuidLike,
  normalizeIssuanceBody,
  parseFacts,
} from './proposal.helper.js';

export const proposalRevisionSelect = {
  version: true,
  reason: true,
  facts: true,
  eligibilityKey: true,
  dueOn: true,
  recipientEmail: true,
  emailSubject: true,
  emailBody: true,
} satisfies Prisma.ProposalRevisionSelect;

export const proposalSelect = {
  id: true,
  workspaceId: true,
  milestoneId: true,
  invoiceId: true,
  approvedById: true,
  approvedAt: true,
  approvedVersion: true,
  currentVersion: true,
  equivalenceKey: true,
  type: true,
  status: true,
  dispatchClaimedAt: true,
  providerEmailId: true,
  createdAt: true,
  milestone: {
    select: { agreedDueOn: true },
  },
  revisions: {
    select: proposalRevisionSelect,
    orderBy: { version: 'desc' },
    take: 1,
  },
} satisfies Prisma.ProposalSelect;

export type ProposalRow = Prisma.ProposalGetPayload<{
  select: typeof proposalSelect;
}>;

export type ProposalRevisionRow = Prisma.ProposalRevisionGetPayload<{
  select: typeof proposalRevisionSelect;
}>;

export type AdmitResult =
  | {
      status: 'created';
      proposalId: string;
      proposal: ReturnType<typeof mapProposal>;
    }
  | { status: 'duplicate' | 'stale' | 'suppressed' };

const EXECUTABLE_TYPES: ReadonlySet<ProposalType> = new Set([
  'ISSUE_INVOICE',
  'SEND_REMINDER',
  'SETTLE_PAYMENT',
]);

const REMINDER_SUPPRESSING_STATUSES = [
  'SKIPPED',
  'EXECUTED',
  'FAILED',
  'UNCONFIRMED',
] as const;

type ApprovalOutcome =
  'APPROVED' | 'CANCELLED' | 'EXECUTED' | 'FAILED' | 'UNCONFIRMED';

function outcomeForStatus(status: string): ApprovalOutcome {
  if (
    status === 'EXECUTED' ||
    status === 'FAILED' ||
    status === 'UNCONFIRMED' ||
    status === 'CANCELLED'
  ) {
    return status;
  }
  return 'APPROVED';
}

function currentRevision(row: ProposalRow): ProposalRevisionRow | null {
  const revision = row.revisions.find(
    (item) => item.version === row.currentVersion,
  );
  return revision ?? row.revisions[0] ?? null;
}

export function mapProposal(row: ProposalRow) {
  const revision = currentRevision(row);
  const dueOn = revision?.dueOn ? formatDateOnly(revision.dueOn) : null;
  const isIssuance = row.type === 'ISSUE_INVOICE';
  const hasAgreedDueOn = Boolean(row.milestone?.agreedDueOn);
  const dueOnSource = !isIssuance
    ? null
    : hasAgreedDueOn
      ? ('AGREED' as const)
      : dueOn
        ? ('OWNER' as const)
        : ('MISSING' as const);
  const dueOnEditable =
    row.status === 'PENDING' && isIssuance && !hasAgreedDueOn;
  const canApprove =
    row.status === 'PENDING' &&
    EXECUTABLE_TYPES.has(row.type) &&
    revision !== null &&
    (!isIssuance || dueOn !== null);

  return {
    id: row.id,
    type: row.type,
    status: row.status,
    version: row.currentVersion,
    milestoneId: row.milestoneId,
    invoiceId: row.invoiceId,
    reason: revision?.reason ?? '',
    facts: revision ? parseFacts(revision.facts) : [],
    dueOn,
    dueOnSource,
    dueOnEditable,
    recipientEmail: revision?.recipientEmail ?? null,
    emailSubject: revision?.emailSubject ?? null,
    emailBody: revision?.emailBody ?? null,
    canApprove,
    approvedById: row.approvedById,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class ProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly emailHandoff: EmailHandoffService,
  ) {}

  async admitCandidate(
    workspaceId: string,
    candidate: AgentCandidate,
    actorKind = 'AGENT',
  ): Promise<AdmitResult> {
    if (
      !isUuidLike(candidate.targetId) ||
      !Array.isArray(candidate.facts) ||
      candidate.facts.length === 0 ||
      typeof candidate.reason !== 'string' ||
      candidate.reason.trim().length === 0
    ) {
      return { status: 'stale' };
    }

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          switch (candidate.type) {
            case 'ISSUE_INVOICE':
              return this.admitIssueInTx(tx, workspaceId, candidate, actorKind);
            case 'SEND_REMINDER':
              return this.admitReminderInTx(
                tx,
                workspaceId,
                candidate,
                actorKind,
              );
            case 'SETTLE_PAYMENT':
              return this.admitSettlementInTx(
                tx,
                workspaceId,
                candidate,
                actorKind,
              );
            case 'WAIT':
            case 'NEEDS_CONTEXT':
              return this.admitAdvisoryInTx(
                tx,
                workspaceId,
                candidate,
                actorKind,
              );
            default:
              return { status: 'stale' } as const;
          }
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // A parallel admission committed the same equivalence key first.
        return { status: 'duplicate' };
      }
      throw error;
    }
  }

  async admitBoardCandidates(
    workspaceId: string,
    candidates: AgentCandidate[],
    actorKind = 'AGENT',
  ): Promise<{ proposalCount: number; discardedStaleCount: number }> {
    const results = await Promise.all(
      candidates.map((candidate) =>
        this.admitCandidate(workspaceId, candidate, actorKind),
      ),
    );
    return {
      proposalCount: results.filter((result) => result.status === 'created')
        .length,
      discardedStaleCount: results.filter((result) => result.status === 'stale')
        .length,
    };
  }

  private async lockMilestone(
    tx: Prisma.TransactionClient,
    milestoneId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "milestones"
      WHERE "id" = CAST(${milestoneId} AS uuid)
      FOR UPDATE
    `;
    return rows.length > 0;
  }

  private async lockInvoice(
    tx: Prisma.TransactionClient,
    invoiceId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "invoices"
      WHERE "id" = CAST(${invoiceId} AS uuid)
      FOR UPDATE
    `;
    return rows.length > 0;
  }

  private async resolveCandidateFacts(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    candidateFacts: { kind: string; recordId: string }[],
  ): Promise<ProposalFact[] | null> {
    const seen = new Set<string>();
    const facts: ProposalFact[] = [];
    for (const input of candidateFacts) {
      if (
        typeof input?.kind !== 'string' ||
        typeof input?.recordId !== 'string' ||
        !isUuidLike(input.recordId)
      ) {
        return null;
      }
      const key = `${input.kind}:${input.recordId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fact = await this.resolveAuthoritativeFact(
        tx,
        workspaceId,
        input.kind,
        input.recordId,
      );
      if (!fact) return null;
      facts.push(fact);
    }
    return facts.length > 0 ? facts : null;
  }

  private async resolveAuthoritativeFact(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    kind: string,
    recordId: string,
  ): Promise<ProposalFact | null> {
    if (kind === 'MILESTONE') {
      const row = await tx.milestone.findUnique({
        where: { id: recordId },
        select: {
          id: true,
          label: true,
          amountIdr: true,
          trigger: true,
          readyOn: true,
          progressConfirmedAt: true,
          invoice: { select: { id: true } },
          project: { select: { client: { select: { workspaceId: true } } } },
        },
      });
      if (!row || row.project.client.workspaceId !== workspaceId) return null;
      const status = deriveMilestoneStatus(row, wibToday());
      return {
        kind: 'MILESTONE',
        recordId: row.id,
        summary: `${row.label} (${idrToString(row.amountIdr)} IDR, ${status})`,
      };
    }
    if (kind === 'INVOICE') {
      const row = await tx.invoice.findUnique({
        where: { id: recordId },
        select: {
          id: true,
          reference: true,
          amountIdr: true,
          dueOn: true,
          status: true,
          client: { select: { workspaceId: true } },
        },
      });
      if (!row || row.client.workspaceId !== workspaceId) return null;
      return {
        kind: 'INVOICE',
        recordId: row.id,
        summary: `Invoice ${row.reference} (${idrToString(row.amountIdr)} IDR, due ${formatDateOnly(row.dueOn)}, ${row.status})`,
      };
    }
    if (kind === 'PAYMENT') {
      const row = await tx.payment.findUnique({
        where: { id: recordId },
        select: {
          id: true,
          source: true,
          status: true,
          amountIdr: true,
          invoice: { select: { client: { select: { workspaceId: true } } } },
        },
      });
      if (!row || row.invoice.client.workspaceId !== workspaceId) return null;
      return {
        kind: 'PAYMENT',
        recordId: row.id,
        summary: `Payment ${row.source} ${row.status} (${idrToString(row.amountIdr)} IDR)`,
      };
    }
    if (kind === 'PAYMENT_PROMISE') {
      const row = await tx.paymentPromise.findUnique({
        where: { id: recordId },
        select: {
          id: true,
          promisedOn: true,
          invoice: { select: { client: { select: { workspaceId: true } } } },
        },
      });
      if (!row || row.invoice.client.workspaceId !== workspaceId) return null;
      return {
        kind: 'PAYMENT_PROMISE',
        recordId: row.id,
        summary: `Payment promise for ${formatDateOnly(row.promisedOn)}`,
      };
    }
    return null;
  }

  private async findActiveDuplicate(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    equivalenceKey: string,
  ) {
    return tx.proposal.findFirst({
      where: {
        workspaceId,
        equivalenceKey,
        status: { in: ['PENDING', 'APPROVED'] },
      },
      select: { id: true },
    });
  }

  private async createProposalInTx(
    tx: Prisma.TransactionClient,
    input: {
      workspaceId: string;
      type: ProposalType;
      status: 'PENDING' | 'ADVISORY';
      milestoneId: string | null;
      invoiceId: string | null;
      equivalenceKey: string;
      revision: ProposalRevisionFields;
      actorKind: string;
    },
  ): Promise<AdmitResult> {
    const revisionData = {
      version: 1,
      reason: input.revision.reason,
      facts: factsToJson(input.revision.facts),
      eligibilityKey: computeEligibilityKey({
        equivalenceKey: input.equivalenceKey,
        dueOn: input.revision.dueOn,
        recipientEmail: input.revision.recipientEmail,
        emailSubject: input.revision.emailSubject,
        emailBody: input.revision.emailBody,
      }),
      dueOn: input.revision.dueOn ? parseDateOnly(input.revision.dueOn) : null,
      recipientEmail: input.revision.recipientEmail,
      emailSubject: input.revision.emailSubject,
      emailBody: input.revision.emailBody,
    };

    const created = await tx.proposal.create({
      data: {
        workspaceId: input.workspaceId,
        type: input.type,
        status: input.status,
        milestoneId: input.milestoneId,
        invoiceId: input.invoiceId,
        equivalenceKey: input.equivalenceKey,
        revisions: { create: revisionData },
      },
      select: { id: true },
    });
    await tx.auditEvent.create({
      data: {
        workspaceId: input.workspaceId,
        proposalId: created.id,
        actorKind: input.actorKind,
        action: 'PROPOSAL_CREATED',
        version: 1,
        outcome: null,
      },
      select: { id: true },
    });
    const row = await tx.proposal.findUniqueOrThrow({
      where: { id: created.id },
      select: proposalSelect,
    });
    return {
      status: 'created',
      proposalId: row.id,
      proposal: mapProposal(row),
    };
  }

  private async admitIssueInTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    candidate: AgentCandidate,
    actorKind: string,
  ): Promise<AdmitResult> {
    if (!(await this.lockMilestone(tx, candidate.targetId))) {
      return { status: 'stale' };
    }
    const milestone = await tx.milestone.findUnique({
      where: { id: candidate.targetId },
      select: {
        id: true,
        projectId: true,
        label: true,
        amountIdr: true,
        trigger: true,
        readyOn: true,
        progressCondition: true,
        progressConfirmedAt: true,
        agreedDueOn: true,
        invoice: { select: { id: true } },
        project: {
          select: {
            clientId: true,
            client: {
              select: {
                displayName: true,
                email: true,
                workspaceId: true,
              },
            },
          },
        },
      },
    });
    if (!milestone || milestone.project.client.workspaceId !== workspaceId) {
      return { status: 'stale' };
    }
    const status = deriveMilestoneStatus(milestone, wibToday());
    if (status !== 'READY' || milestone.invoice) {
      return { status: 'stale' };
    }
    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      candidate.facts,
    );
    if (!resolvedFacts) return { status: 'stale' };
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'MILESTONE' && fact.recordId === milestone.id,
      )
    ) {
      return { status: 'stale' };
    }

    const agreedDueOn = milestone.agreedDueOn
      ? formatDateOnly(milestone.agreedDueOn)
      : null;
    const client = milestone.project.client;
    const equivalenceKey = hashPayload({
      type: 'ISSUE_INVOICE',
      target: { kind: 'MILESTONE', id: milestone.id },
      facts: resolvedFacts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      milestone: {
        projectId: milestone.projectId,
        clientId: milestone.project.clientId,
        label: milestone.label,
        amountIdr: idrToString(milestone.amountIdr),
        trigger: milestone.trigger,
        readyOn: milestone.readyOn ? formatDateOnly(milestone.readyOn) : null,
        progressCondition: milestone.progressCondition,
        progressConfirmedAt: milestone.progressConfirmedAt
          ? milestone.progressConfirmedAt.toISOString()
          : null,
        agreedDueOn,
      },
      recipientEmail: client.email,
    });

    const active = await this.findActiveDuplicate(
      tx,
      workspaceId,
      equivalenceKey,
    );
    if (active) return { status: 'duplicate' };

    const draftSubject = candidate.emailDraft?.subject?.trim();
    const draftBody = candidate.emailDraft?.body?.trim();
    const emailSubject =
      draftSubject && draftSubject.length > 0
        ? draftSubject
        : `Invoice for ${milestone.label}`;
    const emailBody = normalizeIssuanceBody(
      draftBody && draftBody.length > 0
        ? draftBody
        : `Hello ${client.displayName},\n\nPlease find the invoice for ${milestone.label}.\n\n${'{{shareUrl}}'}`,
    );

    return this.createProposalInTx(tx, {
      workspaceId,
      type: 'ISSUE_INVOICE',
      status: 'PENDING',
      milestoneId: milestone.id,
      invoiceId: null,
      equivalenceKey,
      actorKind,
      revision: {
        reason: candidate.reason.trim(),
        facts: resolvedFacts,
        dueOn: agreedDueOn,
        recipientEmail: client.email,
        emailSubject,
        emailBody,
      },
    });
  }

  private async loadReminderInvoice(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    invoiceId: string,
  ) {
    if (!(await this.lockInvoice(tx, invoiceId))) return null;
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        reference: true,
        clientId: true,
        milestoneId: true,
        amountIdr: true,
        dueOn: true,
        status: true,
        payment: { select: { id: true } },
        client: {
          select: { displayName: true, email: true, workspaceId: true },
        },
        promises: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, promisedOn: true },
        },
      },
    });
    if (!invoice || invoice.client.workspaceId !== workspaceId) return null;
    return invoice;
  }

  private async admitReminderInTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    candidate: AgentCandidate,
    actorKind: string,
  ): Promise<AdmitResult> {
    const invoice = await this.loadReminderInvoice(
      tx,
      workspaceId,
      candidate.targetId,
    );
    if (!invoice) return { status: 'stale' };
    const today = wibToday();
    if (
      invoice.status !== 'OPEN' ||
      invoice.payment !== null ||
      formatDateOnly(invoice.dueOn) >= today
    ) {
      return { status: 'stale' };
    }
    const latestPromise = invoice.promises[0] ?? null;
    if (latestPromise && formatDateOnly(latestPromise.promisedOn) >= today) {
      return { status: 'stale' };
    }

    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      candidate.facts,
    );
    if (!resolvedFacts) return { status: 'stale' };
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'INVOICE' && fact.recordId === invoice.id,
      )
    ) {
      return { status: 'stale' };
    }
    const facts = [...resolvedFacts];
    if (
      latestPromise &&
      !facts.some(
        (fact) =>
          fact.kind === 'PAYMENT_PROMISE' && fact.recordId === latestPromise.id,
      )
    ) {
      facts.push({
        kind: 'PAYMENT_PROMISE',
        recordId: latestPromise.id,
        summary: `Payment promise for ${formatDateOnly(latestPromise.promisedOn)}`,
      });
    }

    const equivalenceKey = hashPayload({
      type: 'SEND_REMINDER',
      target: { kind: 'INVOICE', id: invoice.id },
      facts: facts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      invoice: {
        reference: invoice.reference,
        clientId: invoice.clientId,
        milestoneId: invoice.milestoneId,
        amountIdr: idrToString(invoice.amountIdr),
        dueOn: formatDateOnly(invoice.dueOn),
        clientEmail: invoice.client.email,
      },
      latestPromise: latestPromise
        ? {
            id: latestPromise.id,
            promisedOn: formatDateOnly(latestPromise.promisedOn),
          }
        : null,
    });

    const active = await this.findActiveDuplicate(
      tx,
      workspaceId,
      equivalenceKey,
    );
    if (active) return { status: 'duplicate' };

    const suppressed = await tx.proposal.findFirst({
      where: {
        workspaceId,
        type: 'SEND_REMINDER',
        equivalenceKey,
        status: { in: [...REMINDER_SUPPRESSING_STATUSES] },
      },
      select: { id: true },
    });
    if (suppressed) return { status: 'suppressed' };

    const draftSubject = candidate.emailDraft?.subject?.trim();
    const draftBody = candidate.emailDraft?.body?.trim();
    const emailSubject =
      draftSubject && draftSubject.length > 0
        ? draftSubject
        : `Reminder: invoice ${invoice.reference}`;
    const emailBody =
      draftBody && draftBody.length > 0
        ? draftBody
        : `Hello ${invoice.client.displayName},\n\nThis is a reminder for invoice ${invoice.reference} (${idrToString(invoice.amountIdr)} IDR) due on ${formatDateOnly(invoice.dueOn)}.`;

    return this.createProposalInTx(tx, {
      workspaceId,
      type: 'SEND_REMINDER',
      status: 'PENDING',
      milestoneId: invoice.milestoneId,
      invoiceId: invoice.id,
      equivalenceKey,
      actorKind,
      revision: {
        reason: candidate.reason.trim(),
        facts,
        dueOn: null,
        recipientEmail: invoice.client.email,
        emailSubject,
        emailBody,
      },
    });
  }

  private async admitSettlementInTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    candidate: AgentCandidate,
    actorKind: string,
  ): Promise<AdmitResult> {
    if (!(await this.lockInvoice(tx, candidate.targetId))) {
      return { status: 'stale' };
    }
    const invoice = await tx.invoice.findUnique({
      where: { id: candidate.targetId },
      select: {
        id: true,
        reference: true,
        amountIdr: true,
        status: true,
        clientId: true,
        milestoneId: true,
        client: { select: { workspaceId: true, email: true } },
        payment: {
          select: {
            id: true,
            source: true,
            status: true,
            amountIdr: true,
          },
        },
      },
    });
    if (!invoice || invoice.client.workspaceId !== workspaceId) {
      return { status: 'stale' };
    }
    if (
      invoice.status !== 'PAYMENT_REVIEW' ||
      !invoice.payment ||
      invoice.payment.status !== 'DETECTED' ||
      invoice.payment.amountIdr !== invoice.amountIdr
    ) {
      return { status: 'stale' };
    }

    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      candidate.facts,
    );
    if (!resolvedFacts) return { status: 'stale' };
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'INVOICE' && fact.recordId === invoice.id,
      )
    ) {
      return { status: 'stale' };
    }
    const facts = [...resolvedFacts];
    if (
      !facts.some(
        (fact) =>
          fact.kind === 'PAYMENT' && fact.recordId === invoice.payment?.id,
      )
    ) {
      facts.push({
        kind: 'PAYMENT',
        recordId: invoice.payment.id,
        summary: `Payment ${invoice.payment.source} ${invoice.payment.status} (${idrToString(invoice.payment.amountIdr)} IDR)`,
      });
    }

    const equivalenceKey = hashPayload({
      type: 'SETTLE_PAYMENT',
      target: { kind: 'INVOICE', id: invoice.id },
      facts: facts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      invoice: {
        reference: invoice.reference,
        clientId: invoice.clientId,
        milestoneId: invoice.milestoneId,
        amountIdr: idrToString(invoice.amountIdr),
      },
      payment: {
        id: invoice.payment.id,
        source: invoice.payment.source,
        status: invoice.payment.status,
        amountIdr: idrToString(invoice.payment.amountIdr),
      },
    });

    const active = await this.findActiveDuplicate(
      tx,
      workspaceId,
      equivalenceKey,
    );
    if (active) return { status: 'duplicate' };

    return this.createProposalInTx(tx, {
      workspaceId,
      type: 'SETTLE_PAYMENT',
      status: 'PENDING',
      milestoneId: invoice.milestoneId,
      invoiceId: invoice.id,
      equivalenceKey,
      actorKind,
      revision: {
        reason: candidate.reason.trim(),
        facts,
        dueOn: null,
        recipientEmail: null,
        emailSubject: null,
        emailBody: null,
      },
    });
  }

  private async admitAdvisoryInTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    candidate: AgentCandidate,
    actorKind: string,
  ): Promise<AdmitResult> {
    const milestone = await tx.milestone.findUnique({
      where: { id: candidate.targetId },
      select: {
        id: true,
        project: { select: { client: { select: { workspaceId: true } } } },
      },
    });
    const invoice = milestone
      ? null
      : await tx.invoice.findUnique({
          where: { id: candidate.targetId },
          select: {
            id: true,
            milestoneId: true,
            client: { select: { workspaceId: true } },
          },
        });

    let kind: 'MILESTONE' | 'INVOICE' | null = null;
    let milestoneId: string | null = null;
    let invoiceId: string | null = null;
    let invoiceMilestoneId: string | null = null;
    if (milestone) {
      if (milestone.project.client.workspaceId !== workspaceId) {
        return { status: 'stale' };
      }
      kind = 'MILESTONE';
      milestoneId = milestone.id;
    } else if (invoice) {
      if (invoice.client.workspaceId !== workspaceId) {
        return { status: 'stale' };
      }
      kind = 'INVOICE';
      invoiceId = invoice.id;
      invoiceMilestoneId = invoice.milestoneId;
    } else {
      return { status: 'stale' };
    }

    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      candidate.facts,
    );
    if (!resolvedFacts) return { status: 'stale' };
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === kind && fact.recordId === candidate.targetId,
      )
    ) {
      return { status: 'stale' };
    }

    const equivalenceKey = hashPayload({
      type: candidate.type,
      target: { kind, id: candidate.targetId },
      facts: resolvedFacts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
    });
    const existingAdvisory = await tx.proposal.findFirst({
      where: {
        workspaceId,
        type: candidate.type,
        status: 'ADVISORY',
        equivalenceKey,
      },
      select: { id: true },
    });
    if (existingAdvisory) return { status: 'duplicate' };

    return this.createProposalInTx(tx, {
      workspaceId,
      type: candidate.type,
      status: 'ADVISORY',
      milestoneId: milestoneId ?? invoiceMilestoneId,
      invoiceId,
      equivalenceKey,
      actorKind,
      revision: {
        reason: candidate.reason.trim(),
        facts: resolvedFacts,
        dueOn: null,
        recipientEmail: null,
        emailSubject: null,
        emailBody: null,
      },
    });
  }

  /**
   * Cancels pending or approved-but-unsent proposals for a milestone while the
   * caller already holds the milestone lock.
   */
  async cancelMilestoneProposalsTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    milestoneId: string,
  ): Promise<number> {
    const proposals = await tx.proposal.findMany({
      where: {
        workspaceId,
        milestoneId,
        status: { in: ['PENDING', 'APPROVED'] },
        type: { in: ['ISSUE_INVOICE', 'WAIT', 'NEEDS_CONTEXT'] },
      },
      select: { id: true, currentVersion: true },
    });
    if (proposals.length === 0) return 0;
    const ids = proposals.map((item) => item.id);
    await tx.proposal.updateMany({
      where: { id: { in: ids }, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'CANCELLED' },
    });
    await tx.auditEvent.createMany({
      data: proposals.map((item) => ({
        workspaceId,
        proposalId: item.id,
        actorKind: 'SYSTEM',
        action: 'PROPOSAL_CANCELLED',
        version: item.currentVersion,
        outcome: 'CANCELLED',
      })),
    });
    return proposals.length;
  }

  /**
   * Cancels collection proposals (issuance/reminder) for an invoice while the
   * caller already holds the invoice lock.
   */
  async cancelInvoiceCollectionProposalsTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    invoiceId: string,
    milestoneId: string | null,
  ): Promise<number> {
    const or: Prisma.ProposalWhereInput[] = [{ invoiceId }];
    if (milestoneId) {
      or.push({ type: 'ISSUE_INVOICE', milestoneId });
    }
    const proposals = await tx.proposal.findMany({
      where: {
        workspaceId,
        status: { in: ['PENDING', 'APPROVED'] },
        type: { in: ['ISSUE_INVOICE', 'SEND_REMINDER'] },
        OR: or,
      },
      select: { id: true, currentVersion: true },
    });
    if (proposals.length === 0) return 0;
    const ids = proposals.map((item) => item.id);
    await tx.proposal.updateMany({
      where: { id: { in: ids }, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'CANCELLED' },
    });
    await tx.auditEvent.createMany({
      data: proposals.map((item) => ({
        workspaceId,
        proposalId: item.id,
        actorKind: 'SYSTEM',
        action: 'PROPOSAL_CANCELLED',
        version: item.currentVersion,
        outcome: 'CANCELLED',
      })),
    });
    return proposals.length;
  }

  /** Cancels reminder proposals for an invoice; the caller holds the invoice lock. */
  async cancelInvoiceReminderProposalsTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    invoiceId: string,
  ): Promise<number> {
    const proposals = await tx.proposal.findMany({
      where: {
        workspaceId,
        invoiceId,
        type: 'SEND_REMINDER',
        status: { in: ['PENDING', 'APPROVED'] },
      },
      select: { id: true, currentVersion: true },
    });
    if (proposals.length === 0) return 0;
    const ids = proposals.map((item) => item.id);
    await tx.proposal.updateMany({
      where: { id: { in: ids }, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'CANCELLED' },
    });
    await tx.auditEvent.createMany({
      data: proposals.map((item) => ({
        workspaceId,
        proposalId: item.id,
        actorKind: 'SYSTEM',
        action: 'PROPOSAL_CANCELLED',
        version: item.currentVersion,
        outcome: 'CANCELLED',
      })),
    });
    return proposals.length;
  }

  /**
   * Creates the settlement review proposal for a verified payment while the
   * caller already holds the invoice lock. Equivalent active proposals are reused.
   */
  async ensureSettlementProposalTx(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    invoiceId: string,
  ): Promise<void> {
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        status: true,
        clientId: true,
        milestoneId: true,
        amountIdr: true,
        reference: true,
        client: { select: { workspaceId: true } },
        payment: {
          select: {
            id: true,
            source: true,
            status: true,
            amountIdr: true,
          },
        },
      },
    });
    if (
      !invoice ||
      invoice.client.workspaceId !== workspaceId ||
      invoice.status !== 'PAYMENT_REVIEW' ||
      !invoice.payment ||
      invoice.payment.status !== 'DETECTED'
    ) {
      return;
    }
    const existing = await tx.proposal.findFirst({
      where: {
        workspaceId,
        invoiceId,
        type: 'SETTLE_PAYMENT',
        status: { in: ['PENDING', 'APPROVED'] },
      },
      select: { id: true },
    });
    if (existing) return;

    const payment = invoice.payment;
    const facts: ProposalFact[] = [
      {
        kind: 'INVOICE',
        recordId: invoice.id,
        summary: `Invoice ${invoice.reference} (${idrToString(invoice.amountIdr)} IDR, ${invoice.status})`,
      },
      {
        kind: 'PAYMENT',
        recordId: payment.id,
        summary: `Payment ${payment.source} ${payment.status} (${idrToString(payment.amountIdr)} IDR)`,
      },
    ];
    const equivalenceKey = hashPayload({
      type: 'SETTLE_PAYMENT',
      target: { kind: 'INVOICE', id: invoice.id },
      facts: facts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      invoice: {
        reference: invoice.reference,
        clientId: invoice.clientId,
        milestoneId: invoice.milestoneId,
        amountIdr: idrToString(invoice.amountIdr),
      },
      payment: {
        id: payment.id,
        source: payment.source,
        status: payment.status,
        amountIdr: idrToString(payment.amountIdr),
      },
    });
    const duplicate = await this.findActiveDuplicate(
      tx,
      workspaceId,
      equivalenceKey,
    );
    if (duplicate) return;

    await this.createProposalInTx(tx, {
      workspaceId,
      type: 'SETTLE_PAYMENT',
      status: 'PENDING',
      milestoneId: invoice.milestoneId,
      invoiceId: invoice.id,
      equivalenceKey,
      actorKind: 'SYSTEM',
      revision: {
        reason: 'Verified payment is awaiting settlement review',
        facts,
        dueOn: null,
        recipientEmail: null,
        emailSubject: null,
        emailBody: null,
      },
    });
  }

  private async lockProposalRow(
    tx: Prisma.TransactionClient,
    proposalId: string,
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT "id" FROM "proposals"
      WHERE "id" = CAST(${proposalId} AS uuid)
      FOR UPDATE
    `;
  }

  async findAll(query: QueryProposalsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.ProposalWhereInput = {
      workspaceId: workspace.id,
    };
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;
    if (query.invoiceId) where.invoiceId = query.invoiceId;
    if (query.milestoneId) where.milestoneId = query.milestoneId;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.proposal.findMany({
        where,
        select: proposalSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.proposal.count({ where }),
    ]);
    return paginate(rows.map(mapProposal), total, query.page, query.limit);
  }

  private reminderEquivalenceKey(
    invoice: {
      id: string;
      reference: string;
      clientId: string;
      milestoneId: string | null;
      amountIdr: bigint;
      dueOn: Date;
      client: { email: string };
    },
    facts: ProposalFact[],
    latestPromise: { id: string; promisedOn: Date } | null,
  ): string {
    return hashPayload({
      type: 'SEND_REMINDER',
      target: { kind: 'INVOICE', id: invoice.id },
      facts: facts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      invoice: {
        reference: invoice.reference,
        clientId: invoice.clientId,
        milestoneId: invoice.milestoneId,
        amountIdr: idrToString(invoice.amountIdr),
        dueOn: formatDateOnly(invoice.dueOn),
        clientEmail: invoice.client.email,
      },
      latestPromise: latestPromise
        ? {
            id: latestPromise.id,
            promisedOn: formatDateOnly(latestPromise.promisedOn),
          }
        : null,
    });
  }

  private async validateIssueMaterial(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    row: ProposalRow,
    facts: ProposalFact[],
  ): Promise<{
    clientId: string;
    clientName: string;
    clientEmail: string;
    amountIdr: bigint;
    agreedDueOn: string | null;
    facts: ProposalFact[];
  } | null> {
    if (!row.milestoneId) return null;
    const milestone = await tx.milestone.findUnique({
      where: { id: row.milestoneId },
      select: {
        id: true,
        projectId: true,
        label: true,
        amountIdr: true,
        trigger: true,
        readyOn: true,
        progressCondition: true,
        progressConfirmedAt: true,
        agreedDueOn: true,
        invoice: { select: { id: true } },
        project: {
          select: {
            clientId: true,
            client: {
              select: {
                displayName: true,
                email: true,
                workspaceId: true,
              },
            },
          },
        },
      },
    });
    if (!milestone || milestone.project.client.workspaceId !== workspaceId) {
      return null;
    }
    if (
      deriveMilestoneStatus(milestone, wibToday()) !== 'READY' ||
      milestone.invoice
    ) {
      return null;
    }
    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      facts.map((fact) => ({ kind: fact.kind, recordId: fact.recordId })),
    );
    if (!resolvedFacts) return null;
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'MILESTONE' && fact.recordId === milestone.id,
      )
    ) {
      return null;
    }
    const agreedDueOn = milestone.agreedDueOn
      ? formatDateOnly(milestone.agreedDueOn)
      : null;
    const client = milestone.project.client;
    const equivalenceKey = hashPayload({
      type: 'ISSUE_INVOICE',
      target: { kind: 'MILESTONE', id: milestone.id },
      facts: resolvedFacts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      milestone: {
        projectId: milestone.projectId,
        clientId: milestone.project.clientId,
        label: milestone.label,
        amountIdr: idrToString(milestone.amountIdr),
        trigger: milestone.trigger,
        readyOn: milestone.readyOn ? formatDateOnly(milestone.readyOn) : null,
        progressCondition: milestone.progressCondition,
        progressConfirmedAt: milestone.progressConfirmedAt
          ? milestone.progressConfirmedAt.toISOString()
          : null,
        agreedDueOn,
      },
      recipientEmail: client.email,
    });
    if (equivalenceKey !== row.equivalenceKey) return null;
    return {
      clientId: milestone.project.clientId,
      clientName: client.displayName,
      clientEmail: client.email,
      amountIdr: milestone.amountIdr,
      agreedDueOn,
      facts: resolvedFacts,
    };
  }

  private async validateSettlementMaterial(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    row: ProposalRow,
    facts: ProposalFact[],
  ): Promise<{ paymentId: string } | null> {
    if (!row.invoiceId) return null;
    const invoice = await tx.invoice.findUnique({
      where: { id: row.invoiceId },
      select: {
        id: true,
        reference: true,
        amountIdr: true,
        status: true,
        clientId: true,
        milestoneId: true,
        client: { select: { workspaceId: true } },
        payment: {
          select: { id: true, source: true, status: true, amountIdr: true },
        },
      },
    });
    if (!invoice || invoice.client.workspaceId !== workspaceId) return null;
    if (
      invoice.status !== 'PAYMENT_REVIEW' ||
      !invoice.payment ||
      invoice.payment.status !== 'DETECTED' ||
      invoice.payment.amountIdr !== invoice.amountIdr
    ) {
      return null;
    }
    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      facts.map((fact) => ({ kind: fact.kind, recordId: fact.recordId })),
    );
    if (!resolvedFacts) return null;
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'INVOICE' && fact.recordId === invoice.id,
      )
    ) {
      return null;
    }
    const normalizedFacts = [...resolvedFacts];
    if (
      !normalizedFacts.some(
        (fact) =>
          fact.kind === 'PAYMENT' && fact.recordId === invoice.payment?.id,
      )
    ) {
      normalizedFacts.push({
        kind: 'PAYMENT',
        recordId: invoice.payment.id,
        summary: `Payment ${invoice.payment.source} ${invoice.payment.status} (${idrToString(invoice.payment.amountIdr)} IDR)`,
      });
    }
    const equivalenceKey = hashPayload({
      type: 'SETTLE_PAYMENT',
      target: { kind: 'INVOICE', id: invoice.id },
      facts: normalizedFacts.map((fact) => ({
        kind: fact.kind,
        recordId: fact.recordId,
      })),
      invoice: {
        reference: invoice.reference,
        clientId: invoice.clientId,
        milestoneId: invoice.milestoneId,
        amountIdr: idrToString(invoice.amountIdr),
      },
      payment: {
        id: invoice.payment.id,
        source: invoice.payment.source,
        status: invoice.payment.status,
        amountIdr: idrToString(invoice.payment.amountIdr),
      },
    });
    if (equivalenceKey !== row.equivalenceKey) return null;
    return { paymentId: invoice.payment.id };
  }

  private async validateReminderMaterial(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    row: ProposalRow,
    facts: ProposalFact[],
  ): Promise<{ clientEmail: string; facts: ProposalFact[] } | null> {
    if (!row.invoiceId) return null;
    const invoice = await tx.invoice.findUnique({
      where: { id: row.invoiceId },
      select: {
        id: true,
        reference: true,
        clientId: true,
        milestoneId: true,
        amountIdr: true,
        dueOn: true,
        status: true,
        payment: { select: { id: true } },
        client: {
          select: { displayName: true, email: true, workspaceId: true },
        },
        promises: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, promisedOn: true },
        },
      },
    });
    if (!invoice || invoice.client.workspaceId !== workspaceId) return null;
    const today = wibToday();
    if (
      invoice.status !== 'OPEN' ||
      invoice.payment !== null ||
      formatDateOnly(invoice.dueOn) >= today
    ) {
      return null;
    }
    const latestPromise = invoice.promises[0] ?? null;
    if (latestPromise && formatDateOnly(latestPromise.promisedOn) >= today) {
      return null;
    }
    const resolvedFacts = await this.resolveCandidateFacts(
      tx,
      workspaceId,
      facts.map((fact) => ({ kind: fact.kind, recordId: fact.recordId })),
    );
    if (!resolvedFacts) return null;
    if (
      !resolvedFacts.some(
        (fact) => fact.kind === 'INVOICE' && fact.recordId === invoice.id,
      )
    ) {
      return null;
    }
    const normalizedFacts = [...resolvedFacts];
    if (
      latestPromise &&
      !normalizedFacts.some(
        (fact) =>
          fact.kind === 'PAYMENT_PROMISE' && fact.recordId === latestPromise.id,
      )
    ) {
      normalizedFacts.push({
        kind: 'PAYMENT_PROMISE',
        recordId: latestPromise.id,
        summary: `Payment promise for ${formatDateOnly(latestPromise.promisedOn)}`,
      });
    }
    if (
      this.reminderEquivalenceKey(invoice, normalizedFacts, latestPromise) !==
      row.equivalenceKey
    ) {
      return null;
    }
    return { clientEmail: invoice.client.email, facts: normalizedFacts };
  }

  async revise(proposalId: string, dto: ReviseProposalDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const initial = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: {
        id: true,
        workspaceId: true,
        type: true,
        milestoneId: true,
        invoiceId: true,
      },
    });
    if (!initial) throw new NotFoundException('Proposal not found');
    if (initial.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }

    return this.prisma.$transaction(
      async (tx) => {
        if (initial.type === 'ISSUE_INVOICE' && initial.milestoneId) {
          await this.lockMilestone(tx, initial.milestoneId);
        } else if (initial.invoiceId) {
          await this.lockInvoice(tx, initial.invoiceId);
        }
        await this.lockProposalRow(tx, proposalId);

        const row = await tx.proposal.findUnique({
          where: { id: proposalId },
          select: proposalSelect,
        });
        if (!row) throw new NotFoundException('Proposal not found');
        if (row.workspaceId !== workspace.id) {
          throw new ForbiddenException('Access denied');
        }
        if (row.status !== 'PENDING') {
          throw new BadRequestException('Invalid state');
        }
        if (row.currentVersion !== dto.version) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const previous = currentRevision(row);
        if (!previous) {
          throw new BadRequestException('Proposal is no longer current');
        }

        const hasDueOn = dto.dueOn !== undefined;
        const hasSubject = dto.emailSubject !== undefined;
        const hasBody = dto.emailBody !== undefined;
        if (!hasDueOn && !hasSubject && !hasBody) {
          throw new BadRequestException('Invalid state');
        }
        if (hasDueOn && (row.type !== 'ISSUE_INVOICE' || !row.milestoneId)) {
          throw new BadRequestException('Invalid state');
        }
        if (
          (hasSubject || hasBody) &&
          row.type !== 'ISSUE_INVOICE' &&
          row.type !== 'SEND_REMINDER'
        ) {
          throw new BadRequestException('Invalid state');
        }

        const storedFacts = parseFacts(previous.facts);
        let recipientEmail = previous.recipientEmail;
        let dueOn = previous.dueOn ? formatDateOnly(previous.dueOn) : null;
        let facts = storedFacts;

        if (row.type === 'ISSUE_INVOICE') {
          const material = await this.validateIssueMaterial(
            tx,
            workspace.id,
            row,
            storedFacts,
          );
          if (!material) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (
            previous.recipientEmail !== null &&
            previous.recipientEmail !== material.clientEmail
          ) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (hasDueOn) {
            if (material.agreedDueOn !== null) {
              throw new BadRequestException('Invalid state');
            }
            dueOn = dto.dueOn ?? null;
          } else if (material.agreedDueOn !== null) {
            dueOn = material.agreedDueOn;
          }
          recipientEmail = material.clientEmail;
          facts = material.facts;
        } else if (row.type === 'SEND_REMINDER') {
          const material = await this.validateReminderMaterial(
            tx,
            workspace.id,
            row,
            storedFacts,
          );
          if (!material) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (
            previous.recipientEmail !== null &&
            previous.recipientEmail !== material.clientEmail
          ) {
            throw new BadRequestException('Proposal is no longer current');
          }
          recipientEmail = material.clientEmail;
          facts = material.facts;
          dueOn = null;
        }

        let emailSubject = previous.emailSubject;
        let emailBody = previous.emailBody;
        if (hasSubject) emailSubject = dto.emailSubject ?? null;
        if (hasBody) emailBody = dto.emailBody ?? null;
        if (row.type === 'ISSUE_INVOICE' && hasBody) {
          if (!emailBody) throw new BadRequestException('Invalid state');
          if (!emailBody.includes('{{shareUrl}}')) {
            emailBody = `${emailBody}\n\n{{shareUrl}}`;
          }
        }
        if (
          (row.type === 'ISSUE_INVOICE' || row.type === 'SEND_REMINDER') &&
          hasSubject &&
          !emailSubject
        ) {
          throw new BadRequestException('Invalid state');
        }

        const newVersion = row.currentVersion + 1;
        const updated = await tx.proposal.updateMany({
          where: {
            id: proposalId,
            status: 'PENDING',
            currentVersion: dto.version,
          },
          data: { currentVersion: { increment: 1 } },
        });
        if (updated.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const eligibilityKey = computeEligibilityKey({
          equivalenceKey: row.equivalenceKey,
          dueOn,
          recipientEmail,
          emailSubject,
          emailBody,
        });
        await tx.proposalRevision.create({
          data: {
            proposalId,
            version: newVersion,
            reason: previous.reason,
            facts: factsToJson(facts),
            eligibilityKey,
            dueOn: dueOn ? parseDateOnly(dueOn) : null,
            recipientEmail,
            emailSubject,
            emailBody,
          },
          select: { id: true },
        });
        await tx.auditEvent.create({
          data: {
            workspaceId: workspace.id,
            proposalId,
            actorUserId: userId,
            actorKind: 'OWNER',
            action: 'PROPOSAL_REVISED',
            version: newVersion,
            outcome: null,
          },
          select: { id: true },
        });
        const updatedRow = await tx.proposal.findUniqueOrThrow({
          where: { id: proposalId },
          select: proposalSelect,
        });
        return mapProposal(updatedRow);
      },
      { timeout: 20_000 },
    );
  }

  async skip(proposalId: string, dto: SkipProposalDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const initial = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: {
        id: true,
        workspaceId: true,
        type: true,
        milestoneId: true,
        invoiceId: true,
      },
    });
    if (!initial) throw new NotFoundException('Proposal not found');
    if (initial.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }

    return this.prisma.$transaction(
      async (tx) => {
        if (initial.type === 'ISSUE_INVOICE' && initial.milestoneId) {
          await this.lockMilestone(tx, initial.milestoneId);
        } else if (initial.invoiceId) {
          await this.lockInvoice(tx, initial.invoiceId);
        }
        await this.lockProposalRow(tx, proposalId);
        const row = await tx.proposal.findUnique({
          where: { id: proposalId },
          select: proposalSelect,
        });
        if (!row) throw new NotFoundException('Proposal not found');
        if (row.workspaceId !== workspace.id) {
          throw new ForbiddenException('Access denied');
        }
        if (row.status !== 'PENDING') {
          throw new BadRequestException('Invalid state');
        }
        if (row.currentVersion !== dto.version) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const updated = await tx.proposal.updateMany({
          where: {
            id: proposalId,
            status: 'PENDING',
            currentVersion: dto.version,
          },
          data: { status: 'SKIPPED' },
        });
        if (updated.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        await tx.auditEvent.create({
          data: {
            workspaceId: workspace.id,
            proposalId,
            actorUserId: userId,
            actorKind: 'OWNER',
            action: 'PROPOSAL_SKIPPED',
            version: dto.version,
            outcome: 'SKIPPED',
          },
          select: { id: true },
        });
        const updatedRow = await tx.proposal.findUniqueOrThrow({
          where: { id: proposalId },
          select: proposalSelect,
        });
        return mapProposal(updatedRow);
      },
      { timeout: 20_000 },
    );
  }

  async approve(proposalId: string, dto: ApproveProposalDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const initial = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: {
        id: true,
        workspaceId: true,
        type: true,
        milestoneId: true,
        invoiceId: true,
        status: true,
        approvedVersion: true,
      },
    });
    if (!initial) throw new NotFoundException('Proposal not found');
    if (initial.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }

    if (initial.status !== 'PENDING') {
      if (
        initial.approvedVersion !== null &&
        ['APPROVED', 'EXECUTED', 'FAILED', 'UNCONFIRMED', 'CANCELLED'].includes(
          initial.status,
        )
      ) {
        if (initial.approvedVersion !== dto.version) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const row = await this.prisma.proposal.findUniqueOrThrow({
          where: { id: proposalId },
          select: proposalSelect,
        });
        return {
          proposal: mapProposal(row),
          ...(row.invoiceId ? { invoiceId: row.invoiceId } : {}),
          outcome: outcomeForStatus(row.status),
        };
      }
      throw new BadRequestException('Invalid state');
    }
    if (!EXECUTABLE_TYPES.has(initial.type)) {
      throw new BadRequestException('Invalid state');
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        if (initial.type === 'ISSUE_INVOICE') {
          if (
            !initial.milestoneId ||
            !(await this.lockMilestone(tx, initial.milestoneId))
          ) {
            throw new BadRequestException('Proposal is no longer current');
          }
        } else {
          if (
            !initial.invoiceId ||
            !(await this.lockInvoice(tx, initial.invoiceId))
          ) {
            throw new BadRequestException('Proposal is no longer current');
          }
        }
        await this.lockProposalRow(tx, proposalId);
        const row = await tx.proposal.findUnique({
          where: { id: proposalId },
          select: proposalSelect,
        });
        if (!row) throw new NotFoundException('Proposal not found');
        if (row.workspaceId !== workspace.id) {
          throw new ForbiddenException('Access denied');
        }
        if (row.status !== 'PENDING') {
          if (
            row.approvedVersion !== null &&
            row.approvedVersion === dto.version &&
            [
              'APPROVED',
              'EXECUTED',
              'FAILED',
              'UNCONFIRMED',
              'CANCELLED',
            ].includes(row.status)
          ) {
            return {
              proposalRow: row,
              invoiceId: row.invoiceId,
              outcome: outcomeForStatus(row.status),
              claimed: false,
            };
          }
          if (
            row.approvedVersion !== null &&
            row.approvedVersion !== dto.version
          ) {
            throw new BadRequestException('Proposal is no longer current');
          }
          throw new BadRequestException('Invalid state');
        }
        if (row.currentVersion !== dto.version) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const previous = currentRevision(row);
        if (!previous) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const storedFacts = parseFacts(previous.facts);

        if (row.type === 'ISSUE_INVOICE') {
          const material = await this.validateIssueMaterial(
            tx,
            workspace.id,
            row,
            storedFacts,
          );
          if (!material) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (previous.recipientEmail !== material.clientEmail) {
            throw new BadRequestException('Proposal is no longer current');
          }
          const dueOn = previous.dueOn ? formatDateOnly(previous.dueOn) : null;
          if (!dueOn) {
            throw new BadRequestException('Invalid state');
          }
          if (material.agreedDueOn !== null && dueOn !== material.agreedDueOn) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (!previous.emailSubject || !previous.emailBody) {
            throw new BadRequestException('Proposal is no longer current');
          }
          const expectedEligibility = computeEligibilityKey({
            equivalenceKey: row.equivalenceKey,
            dueOn,
            recipientEmail: previous.recipientEmail,
            emailSubject: previous.emailSubject,
            emailBody: previous.emailBody,
          });
          if (expectedEligibility !== previous.eligibilityKey) {
            throw new BadRequestException('Proposal is no longer current');
          }

          const invoice = await tx.invoice.create({
            data: {
              clientId: material.clientId,
              milestoneId: row.milestoneId,
              reference: generateInvoiceReference(),
              shareToken: generateShareToken(),
              issuerName: workspace.displayName,
              clientName: material.clientName,
              amountIdr: material.amountIdr,
              dueOn: parseDateOnly(dueOn),
              status: 'OPEN',
            },
            select: { id: true },
          });
          const now = new Date();
          const claimed = await tx.proposal.updateMany({
            where: {
              id: proposalId,
              status: 'PENDING',
              currentVersion: dto.version,
              approvedVersion: null,
            },
            data: {
              status: 'APPROVED',
              approvedById: userId,
              approvedAt: now,
              approvedVersion: dto.version,
              dispatchClaimedAt: now,
              invoiceId: invoice.id,
            },
          });
          if (claimed.count !== 1) {
            throw new BadRequestException('Proposal is no longer current');
          }
          await tx.auditEvent.create({
            data: {
              workspaceId: workspace.id,
              proposalId,
              actorUserId: userId,
              actorKind: 'OWNER',
              action: 'PROPOSAL_APPROVED',
              version: dto.version,
              outcome: 'APPROVED',
            },
            select: { id: true },
          });
          const updated = await tx.proposal.findUniqueOrThrow({
            where: { id: proposalId },
            select: proposalSelect,
          });
          return {
            proposalRow: updated,
            invoiceId: invoice.id,
            outcome: 'APPROVED' as const,
            claimed: true,
          };
        }

        if (row.type === 'SEND_REMINDER') {
          const material = await this.validateReminderMaterial(
            tx,
            workspace.id,
            row,
            storedFacts,
          );
          if (!material) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (previous.recipientEmail !== material.clientEmail) {
            throw new BadRequestException('Proposal is no longer current');
          }
          if (!previous.emailSubject || !previous.emailBody) {
            throw new BadRequestException('Proposal is no longer current');
          }
          const expectedEligibility = computeEligibilityKey({
            equivalenceKey: row.equivalenceKey,
            dueOn: null,
            recipientEmail: previous.recipientEmail,
            emailSubject: previous.emailSubject,
            emailBody: previous.emailBody,
          });
          if (expectedEligibility !== previous.eligibilityKey) {
            throw new BadRequestException('Proposal is no longer current');
          }
          const now = new Date();
          const claimed = await tx.proposal.updateMany({
            where: {
              id: proposalId,
              status: 'PENDING',
              currentVersion: dto.version,
              approvedVersion: null,
            },
            data: {
              status: 'APPROVED',
              approvedById: userId,
              approvedAt: now,
              approvedVersion: dto.version,
              dispatchClaimedAt: now,
            },
          });
          if (claimed.count !== 1) {
            throw new BadRequestException('Proposal is no longer current');
          }
          await tx.auditEvent.create({
            data: {
              workspaceId: workspace.id,
              proposalId,
              actorUserId: userId,
              actorKind: 'OWNER',
              action: 'PROPOSAL_APPROVED',
              version: dto.version,
              outcome: 'APPROVED',
            },
            select: { id: true },
          });
          const updated = await tx.proposal.findUniqueOrThrow({
            where: { id: proposalId },
            select: proposalSelect,
          });
          return {
            proposalRow: updated,
            invoiceId: row.invoiceId,
            outcome: 'APPROVED' as const,
            claimed: true,
          };
        }

        const material = await this.validateSettlementMaterial(
          tx,
          workspace.id,
          row,
          storedFacts,
        );
        if (!material || !row.invoiceId) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const now = new Date();
        const claimed = await tx.proposal.updateMany({
          where: {
            id: proposalId,
            status: 'PENDING',
            currentVersion: dto.version,
            approvedVersion: null,
          },
          data: {
            status: 'APPROVED',
            approvedById: userId,
            approvedAt: now,
            approvedVersion: dto.version,
          },
        });
        if (claimed.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const invoiceTransition = await tx.invoice.updateMany({
          where: { id: row.invoiceId, status: 'PAYMENT_REVIEW' },
          data: { status: 'PAID' },
        });
        if (invoiceTransition.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const paymentTransition = await tx.payment.updateMany({
          where: { id: material.paymentId, status: 'DETECTED' },
          data: { status: 'RECORDED', recordedAt: now, recordedById: userId },
        });
        if (paymentTransition.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        const executed = await tx.proposal.updateMany({
          where: {
            id: proposalId,
            status: 'APPROVED',
            approvedVersion: dto.version,
          },
          data: { status: 'EXECUTED' },
        });
        if (executed.count !== 1) {
          throw new BadRequestException('Proposal is no longer current');
        }
        await tx.auditEvent.createMany({
          data: [
            {
              workspaceId: workspace.id,
              proposalId,
              actorUserId: userId,
              actorKind: 'OWNER',
              action: 'PROPOSAL_APPROVED',
              version: dto.version,
              outcome: 'APPROVED',
            },
            {
              workspaceId: workspace.id,
              proposalId,
              actorUserId: userId,
              actorKind: 'OWNER',
              action: 'PROPOSAL_EXECUTED',
              version: dto.version,
              outcome: 'EXECUTED',
            },
          ],
        });
        const updated = await tx.proposal.findUniqueOrThrow({
          where: { id: proposalId },
          select: proposalSelect,
        });
        return {
          proposalRow: updated,
          invoiceId: row.invoiceId,
          outcome: 'EXECUTED' as const,
          claimed: true,
        };
      },
      { timeout: 20_000, maxWait: 5_000 },
    );

    let outcome: ApprovalOutcome = result.outcome;
    let row = result.proposalRow;
    if (
      result.claimed &&
      (initial.type === 'ISSUE_INVOICE' || initial.type === 'SEND_REMINDER')
    ) {
      outcome = await this.emailHandoff.dispatchApproved(
        proposalId,
        dto.version,
      );
      row = await this.prisma.proposal.findUniqueOrThrow({
        where: { id: proposalId },
        select: proposalSelect,
      });
    }
    return {
      proposal: mapProposal(row),
      ...(result.invoiceId ? { invoiceId: result.invoiceId } : {}),
      outcome,
    };
  }

  async findOne(proposalId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const row = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: proposalSelect,
    });
    if (!row) throw new NotFoundException('Proposal not found');
    if (row.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }
    return mapProposal(row);
  }

  async requireOwnedProposal(proposalId: string, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const row = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: proposalSelect,
    });
    if (!row) throw new NotFoundException('Proposal not found');
    if (row.workspaceId !== workspace.id) {
      throw new ForbiddenException('Access denied');
    }
    return { workspace, row };
  }

  assertOwningWorkspace(row: ProposalRow, workspaceId: string): void {
    if (row.workspaceId !== workspaceId) {
      throw new ForbiddenException('Access denied');
    }
  }

  assertPending(row: ProposalRow): void {
    if (row.status !== 'PENDING') {
      throw new BadRequestException('Invalid state');
    }
  }
}
