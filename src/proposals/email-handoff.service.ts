import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import { formatDateOnly, wibToday } from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  computeEligibilityKey,
  replaceSharePlaceholder,
} from './proposal.helper.js';
import {
  RESEND_TRANSPORT,
  type ResendHttpResponse,
  type ResendTransport,
} from './resend-transport.js';

const RESEND_URL = 'https://api.resend.com/emails';
export const EMAIL_PROVIDER_TIMEOUT_MS = 5_000;
export const EMAIL_HANDOFF_GRACE_MS = 2 * 60_000;
export const EMAIL_HANDOFF_DB_TIMEOUT_MS = 15_000;
export const EMAIL_HANDOFF_LOCK_WAIT_MS = 5_000;

export type HandoffOutcome =
  'APPROVED' | 'CANCELLED' | 'EXECUTED' | 'FAILED' | 'UNCONFIRMED';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function existingOutcome(status: string): HandoffOutcome {
  if (
    status === 'EXECUTED' ||
    status === 'CANCELLED' ||
    status === 'FAILED' ||
    status === 'UNCONFIRMED'
  ) {
    return status;
  }
  return 'APPROVED';
}

@Injectable()
export class EmailHandoffService {
  private readonly logger = new Logger(EmailHandoffService.name);
  private readonly apiKey: string;
  private readonly mailFrom: string;
  private readonly publicAppUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    @Inject(RESEND_TRANSPORT) private readonly transport: ResendTransport,
  ) {
    this.apiKey = config.getOrThrow<string>('RESEND_API_KEY');
    this.mailFrom = config.getOrThrow<string>('MAIL_FROM');
    this.publicAppUrl = config
      .getOrThrow<string>('PUBLIC_APP_URL')
      .replace(/\/+$/, '');
  }

  private buildShareUrl(shareToken: string): string {
    return `${this.publicAppUrl}/invoices/${shareToken}`;
  }

  async dispatchApproved(
    proposalId: string,
    approvedVersion: number,
  ): Promise<HandoffOutcome> {
    const meta = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      select: { invoiceId: true },
    });
    if (!meta || !meta.invoiceId) return 'APPROVED';

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const lockedInvoice = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "invoices"
            WHERE "id" = CAST(${meta.invoiceId} AS uuid)
            FOR UPDATE
          `;
          if (lockedInvoice.length === 0) return 'APPROVED';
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
              milestoneId: true,
              invoiceId: true,
              type: true,
              status: true,
              approvedById: true,
              approvedAt: true,
              approvedVersion: true,
              currentVersion: true,
              equivalenceKey: true,
              dispatchClaimedAt: true,
              revisions: {
                where: { version: approvedVersion },
                take: 1,
                select: {
                  version: true,
                  dueOn: true,
                  recipientEmail: true,
                  emailSubject: true,
                  emailBody: true,
                  eligibilityKey: true,
                },
              },
            },
          });
          if (!proposal) return 'APPROVED';
          if (
            proposal.status !== 'APPROVED' ||
            proposal.approvedVersion !== approvedVersion
          ) {
            return existingOutcome(proposal.status);
          }
          if (
            !proposal.invoiceId ||
            !proposal.approvedById ||
            !proposal.approvedAt ||
            !proposal.dispatchClaimedAt
          ) {
            return 'APPROVED';
          }
          const now = new Date();
          if (
            now.getTime() - proposal.dispatchClaimedAt.getTime() >
            EMAIL_HANDOFF_GRACE_MS
          ) {
            // After grace the sweep owns the outcome; this request must not send.
            return 'APPROVED';
          }
          const revision = proposal.revisions[0];
          if (
            !revision ||
            proposal.currentVersion !== approvedVersion ||
            revision.version !== approvedVersion
          ) {
            return this.cancelClaimedInTx(tx, proposal);
          }

          const invoice = await tx.invoice.findUnique({
            where: { id: proposal.invoiceId },
            select: {
              id: true,
              status: true,
              dueOn: true,
              shareToken: true,
              milestoneId: true,
              reference: true,
              client: { select: { email: true, workspaceId: true } },
              payment: { select: { id: true } },
              promises: {
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: 1,
                select: { id: true, promisedOn: true },
              },
            },
          });
          const expectedEligibility = computeEligibilityKey({
            equivalenceKey: proposal.equivalenceKey,
            dueOn: revision.dueOn ? formatDateOnly(revision.dueOn) : null,
            recipientEmail: revision.recipientEmail,
            emailSubject: revision.emailSubject,
            emailBody: revision.emailBody,
          });
          let invalid =
            !invoice ||
            invoice.client.workspaceId !== proposal.workspaceId ||
            invoice.status !== 'OPEN' ||
            invoice.payment !== null ||
            (proposal.milestoneId !== null &&
              invoice.milestoneId !== proposal.milestoneId) ||
            !revision.recipientEmail ||
            revision.recipientEmail !== invoice.client.email ||
            !revision.emailSubject ||
            !revision.emailBody ||
            expectedEligibility !== revision.eligibilityKey;
          if (!invalid && invoice) {
            if (proposal.type === 'ISSUE_INVOICE') {
              if (
                !revision.dueOn ||
                formatDateOnly(invoice.dueOn) !==
                  formatDateOnly(revision.dueOn) ||
                !revision.emailBody?.includes('{{shareUrl}}')
              ) {
                invalid = true;
              }
            } else if (proposal.type === 'SEND_REMINDER') {
              const today = wibToday();
              const latestPromise = invoice.promises[0] ?? null;
              if (
                formatDateOnly(invoice.dueOn) >= today ||
                (latestPromise &&
                  formatDateOnly(latestPromise.promisedOn) >= today)
              ) {
                invalid = true;
              }
            } else {
              invalid = true;
            }
          }
          if (invalid || !invoice) {
            return this.cancelClaimedInTx(tx, proposal);
          }

          const recipient = revision.recipientEmail as string;
          const subject = revision.emailSubject as string;
          const body =
            proposal.type === 'ISSUE_INVOICE'
              ? replaceSharePlaceholder(
                  revision.emailBody as string,
                  this.buildShareUrl(invoice.shareToken),
                )
              : (revision.emailBody as string);

          let response: ResendHttpResponse | null = null;
          try {
            response = await this.transport.send({
              method: 'POST',
              url: RESEND_URL,
              headers: {
                Authorization: `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'Idempotency-Key': `tagihin-proposal-${proposal.id}-v${approvedVersion}`,
              },
              body: JSON.stringify({
                from: this.mailFrom,
                to: [recipient],
                subject,
                text: body,
              }),
              timeoutMs: EMAIL_PROVIDER_TIMEOUT_MS,
            });
          } catch {
            response = null;
          }

          let outcome: 'EXECUTED' | 'FAILED' | 'UNCONFIRMED';
          let providerEmailId: string | null = null;
          if (response && response.status >= 200 && response.status < 300) {
            const bodyRecord = asRecord(response.body);
            const id =
              bodyRecord && typeof bodyRecord.id === 'string'
                ? bodyRecord.id.trim()
                : '';
            if (id.length > 0) {
              outcome = 'EXECUTED';
              providerEmailId = id;
            } else {
              outcome = 'UNCONFIRMED';
            }
          } else if (
            response &&
            response.status >= 400 &&
            response.status < 500 &&
            response.status !== 429 &&
            response.status !== 408
          ) {
            outcome = 'FAILED';
          } else {
            outcome = 'UNCONFIRMED';
          }

          const finalized = await tx.proposal.updateMany({
            where: {
              id: proposal.id,
              status: 'APPROVED',
              approvedVersion,
            },
            data: {
              status: outcome,
              ...(providerEmailId ? { providerEmailId } : {}),
            },
          });
          if (finalized.count !== 1) {
            throw new Error('Email handoff claim lost');
          }
          await tx.auditEvent.create({
            data: {
              workspaceId: proposal.workspaceId,
              proposalId: proposal.id,
              actorKind: 'SYSTEM',
              action: 'EMAIL_DISPATCHED',
              version: approvedVersion,
              outcome,
            },
            select: { id: true },
          });
          return outcome;
        },
        {
          timeout: EMAIL_HANDOFF_DB_TIMEOUT_MS,
          maxWait: EMAIL_HANDOFF_LOCK_WAIT_MS,
        },
      );
    } catch {
      // A rolled-back or interrupted handoff never replays its claim; the sweep
      // marks it UNCONFIRMED after the grace period.
      this.logger.error(
        `Approved email handoff did not finalize for proposal ${proposalId}`,
      );
      return 'APPROVED';
    }
  }

  private async cancelClaimedInTx(
    tx: Prisma.TransactionClient,
    proposal: {
      id: string;
      workspaceId: string;
      approvedVersion: number | null;
    },
  ): Promise<HandoffOutcome> {
    const version = proposal.approvedVersion;
    const updated = await tx.proposal.updateMany({
      where: {
        id: proposal.id,
        status: 'APPROVED',
        ...(version !== null ? { approvedVersion: version } : {}),
      },
      data: { status: 'CANCELLED' },
    });
    if (updated.count !== 1) {
      const current = await tx.proposal.findUnique({
        where: { id: proposal.id },
        select: { status: true },
      });
      return current ? existingOutcome(current.status) : 'APPROVED';
    }
    await tx.auditEvent.create({
      data: {
        workspaceId: proposal.workspaceId,
        proposalId: proposal.id,
        actorKind: 'SYSTEM',
        action: 'PROPOSAL_CANCELLED',
        version,
        outcome: 'CANCELLED',
      },
      select: { id: true },
    });
    return 'CANCELLED';
  }
}
