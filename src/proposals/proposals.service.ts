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
import { idrToString } from '../common/helpers/idr.helper.js';
import { deriveMilestoneStatus } from '../milestones/milestone.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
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

function currentRevision(row: ProposalRow): ProposalRevisionRow | null {
  const revision = row.revisions.find(
    (item) => item.version === row.currentVersion,
  );
  return revision ?? row.revisions[0] ?? null;
}

export function mapProposal(row: ProposalRow) {
  const revision = currentRevision(row);
  const dueOn = revision?.dueOn ? formatDateOnly(revision.dueOn) : null;
  const canApprove =
    row.status === 'PENDING' &&
    EXECUTABLE_TYPES.has(row.type) &&
    revision !== null &&
    (row.type !== 'ISSUE_INVOICE' || dueOn !== null);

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
      return await this.prisma.$transaction(async (tx) => {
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
      });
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
    let proposalCount = 0;
    let discardedStaleCount = 0;
    for (const candidate of candidates) {
      const result = await this.admitCandidate(
        workspaceId,
        candidate,
        actorKind,
      );
      if (result.status === 'created') proposalCount += 1;
      if (result.status === 'stale') discardedStaleCount += 1;
    }
    return { proposalCount, discardedStaleCount };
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
