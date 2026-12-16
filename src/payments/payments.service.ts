import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import { idrToString, parseIdr } from '../common/helpers/idr.helper.js';
import { paginate } from '../common/helpers/paginate.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { QueryPaymentsDto } from './dto/query-payments.dto.js';
import { RecordTransferDto } from './dto/record-transfer.dto.js';
import {
  XenditPaymentWebhookDto,
  XenditWebhookEvent,
} from './dto/xendit-payment-webhook.dto.js';
import {
  computeCaptureFingerprint,
  evaluateCaptureEligibility,
  extractVerificationFacts,
} from './xendit/xendit-webhook.helper.js';
import { eligibleProviderAmount } from './xendit/qr.helper.js';

export const paymentSelect = {
  id: true,
  invoiceId: true,
  source: true,
  status: true,
  amountIdr: true,
  paidAt: true,
  recordedAt: true,
  recordedById: true,
  bankReference: true,
} satisfies Prisma.PaymentSelect;

export type PaymentRow = Prisma.PaymentGetPayload<{
  select: typeof paymentSelect;
}>;

export function mapPayment(payment: PaymentRow) {
  return {
    id: payment.id,
    invoiceId: payment.invoiceId,
    source: payment.source,
    status: payment.status,
    amountIdr: idrToString(payment.amountIdr),
    paidAt: payment.paidAt.toISOString(),
    recordedAt: payment.recordedAt?.toISOString() ?? null,
    recordedById: payment.recordedById,
    bankReference: payment.bankReference,
  };
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly config: ConfigService,
    private readonly proposals: ProposalsService,
  ) {}

  async recordTransfer(
    invoiceId: string,
    dto: RecordTransferDto,
    userId: string,
  ) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);

    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "invoices"
        WHERE "id" = CAST(${invoiceId} AS uuid)
        FOR UPDATE
      `;
        if (locked.length === 0) {
          throw new NotFoundException('Invoice not found');
        }

        const invoice = await tx.invoice.findUnique({
          where: { id: invoiceId },
          select: {
            id: true,
            status: true,
            amountIdr: true,
            milestoneId: true,
            client: { select: { workspaceId: true } },
          },
        });
        if (!invoice) throw new NotFoundException('Invoice not found');
        if (invoice.client.workspaceId !== workspace.id) {
          throw new ForbiddenException('Access denied');
        }
        if (invoice.status !== 'OPEN') {
          throw new BadRequestException('Invalid state');
        }
        if (parseIdr(dto.amountIdr) !== invoice.amountIdr) {
          throw new BadRequestException('Invalid state');
        }

        const transitioned = await tx.invoice.updateMany({
          where: { id: invoice.id, status: 'OPEN' },
          data: { status: 'PAID' },
        });
        if (transitioned.count !== 1) {
          throw new BadRequestException('Invalid state');
        }

        const payment = await tx.payment.create({
          data: {
            invoiceId: invoice.id,
            recordedById: userId,
            source: 'MANUAL_TRANSFER',
            status: 'RECORDED',
            amountIdr: invoice.amountIdr,
            paidAt: new Date(dto.paidAt),
            recordedAt: new Date(),
            bankReference: dto.bankReference ?? null,
          },
          select: paymentSelect,
        });
        await this.proposals.cancelInvoiceCollectionProposalsTx(
          tx,
          workspace.id,
          invoice.id,
          invoice.milestoneId,
        );
        return mapPayment(payment);
      },
      { timeout: 20_000 },
    );
  }

  async findAll(query: QueryPaymentsDto, userId: string) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    const where: Prisma.PaymentWhereInput = {
      invoice: { client: { workspaceId: workspace.id } },
    };
    if (query.invoiceId) where.invoiceId = query.invoiceId;
    if (query.status) where.status = query.status;
    if (query.source) where.source = query.source;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        select: paymentSelect,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.payment.count({ where }),
    ]);

    return paginate(data.map(mapPayment), total, query.page, query.limit);
  }

  /**
   * Applies an authenticated Xendit payment webhook under the invoice lock.
   * Identical replays are durable no-ops; nonqualifying evidence never creates a receipt.
   */
  async applyXenditEvent(dto: XenditPaymentWebhookDto): Promise<void> {
    const businessId = this.config.getOrThrow<string>(
      'XENDIT_TEST_BUSINESS_ID',
    );
    const facts = extractVerificationFacts(dto);
    const fingerprint = computeCaptureFingerprint(dto);
    const now = new Date();

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const reservation = await tx.qrRequest.findUnique({
            where: { merchantReference: facts.merchantReference },
            select: { id: true, invoiceId: true },
          });

          let lockedInvoice: {
            id: string;
            status: string;
            amountIdr: bigint;
            milestoneId: string | null;
            workspaceId: string;
            payment: { id: string } | null;
          } | null = null;
          if (reservation) {
            const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "invoices"
            WHERE "id" = CAST(${reservation.invoiceId} AS uuid)
            FOR UPDATE
          `;
            if (locked.length > 0) {
              lockedInvoice = await tx.invoice
                .findUnique({
                  where: { id: reservation.invoiceId },
                  select: {
                    id: true,
                    status: true,
                    amountIdr: true,
                    milestoneId: true,
                    client: { select: { workspaceId: true } },
                    payment: { select: { id: true } },
                  },
                })
                .then((row) =>
                  row
                    ? {
                        id: row.id,
                        status: row.status,
                        amountIdr: row.amountIdr,
                        milestoneId: row.milestoneId,
                        workspaceId: row.client.workspaceId,
                        payment: row.payment,
                      }
                    : null,
                );
            }
          }

          const replay = await tx.paymentEvent.findUnique({
            where: {
              eventType_providerPaymentId_captureFingerprint: {
                eventType: facts.event,
                providerPaymentId: facts.providerPaymentId,
                captureFingerprint: fingerprint,
              },
            },
            select: { id: true },
          });
          if (replay) return;

          const qrRequest = reservation
            ? await tx.qrRequest.findUnique({
                where: { id: reservation.id },
                select: {
                  id: true,
                  providerRequestId: true,
                  quarantinedAt: true,
                },
              })
            : null;

          const captureAmountIdr =
            facts.captures.length === 1
              ? eligibleProviderAmount(facts.captures[0]?.captureAmount)
              : null;

          let result:
            | 'DEFERRED'
            | 'MATCHED'
            | 'MISMATCHED'
            | 'UNMATCHED'
            | 'IGNORED'
            | 'RECONCILIATION_REQUIRED';

          if (!qrRequest) {
            result =
              facts.event === XenditWebhookEvent.PAYMENT_CAPTURE
                ? 'UNMATCHED'
                : 'IGNORED';
          } else if (facts.event !== XenditWebhookEvent.PAYMENT_CAPTURE) {
            result = 'IGNORED';
          } else if (qrRequest.quarantinedAt) {
            result = 'RECONCILIATION_REQUIRED';
          } else if (
            qrRequest.providerRequestId &&
            qrRequest.providerRequestId !== facts.providerRequestId
          ) {
            await tx.qrRequest.updateMany({
              where: { id: qrRequest.id, quarantinedAt: null },
              data: { quarantinedAt: now },
            });
            result = 'RECONCILIATION_REQUIRED';
          } else if (!lockedInvoice) {
            result = 'RECONCILIATION_REQUIRED';
          } else {
            const eligibility = evaluateCaptureEligibility(facts, {
              businessId,
              amountIdr: lockedInvoice.amountIdr,
            });
            if (!eligibility.qualifies) {
              result = 'MISMATCHED';
            } else if (!qrRequest.providerRequestId) {
              result = 'DEFERRED';
            } else if (
              lockedInvoice.status !== 'OPEN' ||
              lockedInvoice.payment !== null
            ) {
              result = 'RECONCILIATION_REQUIRED';
            } else {
              result = 'MATCHED';
            }
          }

          if (result === 'MATCHED' && lockedInvoice) {
            const transitioned = await tx.invoice.updateMany({
              where: { id: lockedInvoice.id, status: 'OPEN' },
              data: { status: 'PAYMENT_REVIEW' },
            });
            if (transitioned.count !== 1) {
              result = 'RECONCILIATION_REQUIRED';
            }
          }

          const event = await tx.paymentEvent.create({
            data: {
              qrRequestId: qrRequest?.id ?? null,
              eventType: facts.event,
              providerPaymentId: facts.providerPaymentId,
              providerRequestId: facts.providerRequestId,
              merchantReference: facts.merchantReference,
              captureFingerprint: fingerprint,
              captureAmountIdr,
              currency: facts.currency,
              result,
              providerCreatedAt: new Date(facts.created),
              verificationFacts: facts as unknown as Prisma.InputJsonValue,
              nextCheckAt:
                result === 'DEFERRED' ? new Date(now.getTime() + 60_000) : null,
            },
            select: { id: true },
          });

          if (result === 'MATCHED' && lockedInvoice) {
            const capture = facts.captures[0];
            await tx.payment.create({
              data: {
                invoiceId: lockedInvoice.id,
                eventId: event.id,
                providerPaymentId: facts.providerPaymentId,
                source: 'XENDIT_TEST',
                status: 'DETECTED',
                amountIdr: lockedInvoice.amountIdr,
                paidAt: new Date(capture.captureTimestamp),
                recordedAt: null,
                recordedById: null,
                bankReference: null,
              },
              select: { id: true },
            });
            await this.proposals.cancelInvoiceCollectionProposalsTx(
              tx,
              lockedInvoice.workspaceId,
              lockedInvoice.id,
              lockedInvoice.milestoneId,
            );
            await this.proposals.ensureSettlementProposalTx(
              tx,
              lockedInvoice.workspaceId,
              lockedInvoice.id,
            );
          }
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // A concurrent identical replay can trip the event unique key after rolling back.
        return;
      }
      throw error;
    }
  }
}
