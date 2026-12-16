import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProposalsService } from '../../proposals/proposals.service.js';
import {
  CREATING_STALE_MS,
  deriveRecoveredQrStatus,
  snapshotMatchesExpected,
} from './qr.helper.js';
import { XenditAdapter } from './xendit.adapter.js';
import type { XenditPaymentRequestSnapshot } from './xendit.types.js';
import {
  evaluateCaptureEligibility,
  parseVerificationFacts,
  type XenditVerificationFacts,
} from './xendit-webhook.helper.js';

export const MAX_VERIFICATION_ATTEMPTS = 5;
export const VERIFICATION_LEASE_MS = 2 * 60_000;
const BACKOFF_MINUTES = [1, 2, 4, 8] as const;

export const reconciliationEventSelect = {
  id: true,
  qrRequestId: true,
  eventType: true,
  providerPaymentId: true,
  providerRequestId: true,
  merchantReference: true,
  captureFingerprint: true,
  captureAmountIdr: true,
  currency: true,
  result: true,
  providerCreatedAt: true,
  verificationFacts: true,
  nextCheckAt: true,
  verificationAttempts: true,
  verificationLeaseId: true,
  verificationLeaseUntil: true,
  createdAt: true,
} satisfies Prisma.PaymentEventSelect;

type ReconciliationEventRow = Prisma.PaymentEventGetPayload<{
  select: typeof reconciliationEventSelect;
}>;

class LeaseLostError extends Error {}

@Injectable()
export class QrReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapter: XenditAdapter,
    private readonly proposals: ProposalsService,
  ) {}

  async runOnce(now: Date = new Date()) {
    const swept = await this.prisma.qrRequest.updateMany({
      where: {
        status: 'CREATING',
        quarantinedAt: null,
        createdAt: { lt: new Date(now.getTime() - CREATING_STALE_MS) },
      },
      data: { status: 'UNCONFIRMED' },
    });

    const exhausted = await this.prisma.paymentEvent.updateMany({
      where: {
        result: 'DEFERRED',
        verificationAttempts: { gte: MAX_VERIFICATION_ATTEMPTS },
        OR: [
          { verificationLeaseUntil: null },
          { verificationLeaseUntil: { lte: now } },
        ],
      },
      data: {
        result: 'RECONCILIATION_REQUIRED',
        nextCheckAt: null,
        verificationLeaseId: null,
        verificationLeaseUntil: null,
      },
    });

    const due = await this.prisma.paymentEvent.findMany({
      where: {
        result: 'DEFERRED',
        nextCheckAt: { lte: now },
        verificationAttempts: { lt: MAX_VERIFICATION_ATTEMPTS },
        OR: [
          { verificationLeaseUntil: null },
          { verificationLeaseUntil: { lte: now } },
        ],
      },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 20,
    });

    const results = await Promise.all(
      due.map(({ id }) => this.reconcileEvent(id, now)),
    );

    return {
      swept: swept.count,
      exhausted: exhausted.count,
      processed: results.filter((result) => result.processed).length,
    };
  }

  async reconcileEvent(
    eventId: string,
    now: Date = new Date(),
  ): Promise<{ processed: boolean }> {
    const claimed = await this.claimEvent(eventId, now, false);
    if (!claimed) return { processed: false };
    await this.processClaimed(claimed.event, claimed.leaseId, now);
    return { processed: true };
  }

  /**
   * Operator maintenance path: leases an exhausted stored event and re-drives the
   * same verified lookup/apply path without changing event identity.
   */
  async reDriveEvent(
    eventId: string,
    now: Date = new Date(),
  ): Promise<{ processed: boolean }> {
    const claimed = await this.claimEvent(eventId, now, true);
    if (!claimed) return { processed: false };
    await this.processClaimed(claimed.event, claimed.leaseId, now);
    return { processed: true };
  }

  private async claimEvent(
    eventId: string,
    now: Date,
    allowExhausted: boolean,
  ): Promise<{ leaseId: string; event: ReconciliationEventRow } | null> {
    const leaseId = randomUUID();
    const claimed = await this.prisma.paymentEvent.updateMany({
      where: {
        id: eventId,
        ...(allowExhausted
          ? { result: { in: ['DEFERRED', 'RECONCILIATION_REQUIRED'] } }
          : {
              result: 'DEFERRED',
              nextCheckAt: { lte: now },
              verificationAttempts: { lt: MAX_VERIFICATION_ATTEMPTS },
            }),
        OR: [
          { verificationLeaseUntil: null },
          { verificationLeaseUntil: { lte: now } },
        ],
      },
      data: {
        ...(allowExhausted ? { result: 'DEFERRED', nextCheckAt: null } : {}),
        verificationLeaseId: leaseId,
        verificationLeaseUntil: new Date(now.getTime() + VERIFICATION_LEASE_MS),
        verificationAttempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) return null;
    const event = await this.prisma.paymentEvent.findUnique({
      where: { id: eventId },
      select: reconciliationEventSelect,
    });
    if (!event) return null;
    return { leaseId, event };
  }

  private async processClaimed(
    event: ReconciliationEventRow,
    leaseId: string,
    now: Date,
  ): Promise<void> {
    const facts = parseVerificationFacts(event.verificationFacts);
    if (!facts) {
      await this.finalizeReconciliationRequired(event.id, leaseId);
      return;
    }

    const lookup = await this.adapter.getPaymentRequest(
      event.providerRequestId,
    );
    if (lookup.kind === 'transient') {
      await this.finalizeTransientFailure(event, leaseId, now);
      return;
    }
    if (lookup.kind === 'notFound') {
      await this.finalizeReconciliationRequired(event.id, leaseId);
      return;
    }
    await this.finalizeWithSnapshot(
      event,
      leaseId,
      lookup.snapshot,
      facts,
      now,
    );
  }

  private async finalizeTransientFailure(
    event: ReconciliationEventRow,
    leaseId: string,
    now: Date,
  ): Promise<void> {
    const attempts = event.verificationAttempts;
    const exhausted = attempts >= MAX_VERIFICATION_ATTEMPTS;
    const backoffMinutes =
      BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), 4) - 1];
    await this.prisma.paymentEvent.updateMany({
      where: {
        id: event.id,
        result: 'DEFERRED',
        verificationLeaseId: leaseId,
        verificationLeaseUntil: { gt: new Date() },
      },
      data: {
        result: exhausted ? 'RECONCILIATION_REQUIRED' : 'DEFERRED',
        nextCheckAt: exhausted
          ? null
          : new Date(now.getTime() + backoffMinutes * 60_000),
        verificationLeaseId: null,
        verificationLeaseUntil: null,
      },
    });
  }

  private async finalizeReconciliationRequired(
    eventId: string,
    leaseId: string,
  ): Promise<void> {
    await this.prisma.paymentEvent.updateMany({
      where: {
        id: eventId,
        verificationLeaseId: leaseId,
        verificationLeaseUntil: { gt: new Date() },
      },
      data: {
        result: 'RECONCILIATION_REQUIRED',
        nextCheckAt: null,
        verificationLeaseId: null,
        verificationLeaseUntil: null,
      },
    });
  }

  private async finalizeWithSnapshot(
    event: ReconciliationEventRow,
    leaseId: string,
    snapshot: XenditPaymentRequestSnapshot,
    facts: XenditVerificationFacts,
    now: Date,
  ): Promise<void> {
    if (!event.qrRequestId) {
      await this.finalizeReconciliationRequired(event.id, leaseId);
      return;
    }
    const meta = await this.prisma.qrRequest.findUnique({
      where: { id: event.qrRequestId },
      select: { invoiceId: true },
    });
    if (!meta) {
      await this.finalizeReconciliationRequired(event.id, leaseId);
      return;
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const lockedInvoice = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "invoices"
          WHERE "id" = CAST(${meta.invoiceId} AS uuid)
          FOR UPDATE
        `;
          const lockedEvent = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "payment_events"
          WHERE "id" = CAST(${event.id} AS uuid)
          FOR UPDATE
        `;
          if (lockedInvoice.length === 0 || lockedEvent.length === 0) return;

          const currentEvent = await tx.paymentEvent.findUnique({
            where: { id: event.id },
            select: reconciliationEventSelect,
          });
          if (
            !currentEvent ||
            currentEvent.result !== 'DEFERRED' ||
            currentEvent.verificationLeaseId !== leaseId ||
            !currentEvent.verificationLeaseUntil ||
            currentEvent.verificationLeaseUntil.getTime() <= Date.now()
          ) {
            return;
          }

          const invoice = await tx.invoice.findUnique({
            where: { id: meta.invoiceId },
            select: {
              id: true,
              status: true,
              amountIdr: true,
              milestoneId: true,
              client: { select: { workspaceId: true } },
              payment: { select: { id: true } },
            },
          });
          const finalizeRequired = async () => {
            await tx.paymentEvent.updateMany({
              where: {
                id: currentEvent.id,
                result: 'DEFERRED',
                verificationLeaseId: leaseId,
                verificationLeaseUntil: { gt: new Date() },
              },
              data: {
                result: 'RECONCILIATION_REQUIRED',
                nextCheckAt: null,
                verificationLeaseId: null,
                verificationLeaseUntil: null,
              },
            });
          };

          const qrId = currentEvent.qrRequestId;
          if (!qrId) {
            await finalizeRequired();
            return;
          }
          const qrRequest = await tx.qrRequest.findUnique({
            where: { id: qrId },
            select: {
              id: true,
              merchantReference: true,
              providerRequestId: true,
              status: true,
              qrString: true,
              expiresAt: true,
              quarantinedAt: true,
            },
          });

          if (
            !invoice ||
            !qrRequest ||
            qrRequest.quarantinedAt ||
            !snapshotMatchesExpected(snapshot, {
              businessId: this.adapter.businessId,
              referenceId: currentEvent.merchantReference,
              providerRequestId: currentEvent.providerRequestId,
              amountIdr: invoice.amountIdr,
            }) ||
            qrRequest.merchantReference !== currentEvent.merchantReference
          ) {
            await finalizeRequired();
            return;
          }

          if (
            qrRequest.providerRequestId &&
            qrRequest.providerRequestId !== snapshot.paymentRequestId
          ) {
            await tx.qrRequest.updateMany({
              where: { id: qrRequest.id, quarantinedAt: null },
              data: { quarantinedAt: now },
            });
            await finalizeRequired();
            return;
          }

          if (!qrRequest.providerRequestId) {
            const recoveredStatus = deriveRecoveredQrStatus(snapshot, now);
            await tx.qrRequest.updateMany({
              where: {
                id: qrRequest.id,
                providerRequestId: null,
                quarantinedAt: null,
              },
              data: {
                providerRequestId: snapshot.paymentRequestId,
                status: recoveredStatus,
                ...(snapshot.qrString ? { qrString: snapshot.qrString } : {}),
                ...(snapshot.expiresAt
                  ? { expiresAt: snapshot.expiresAt }
                  : {}),
              },
            });
          }

          const eligibility = evaluateCaptureEligibility(facts, {
            businessId: this.adapter.businessId,
            amountIdr: invoice.amountIdr,
          });
          if (
            !eligibility.qualifies ||
            !eligibility.captureTimestamp ||
            invoice.status !== 'OPEN' ||
            invoice.payment !== null
          ) {
            await finalizeRequired();
            return;
          }

          const transitioned = await tx.invoice.updateMany({
            where: { id: invoice.id, status: 'OPEN' },
            data: { status: 'PAYMENT_REVIEW' },
          });
          if (transitioned.count !== 1) {
            await finalizeRequired();
            return;
          }

          const finalized = await tx.paymentEvent.updateMany({
            where: {
              id: currentEvent.id,
              result: 'DEFERRED',
              verificationLeaseId: leaseId,
              verificationLeaseUntil: { gt: new Date() },
            },
            data: {
              result: 'MATCHED',
              nextCheckAt: null,
              verificationLeaseId: null,
              verificationLeaseUntil: null,
            },
          });
          if (finalized.count !== 1) throw new LeaseLostError();

          await tx.payment.create({
            data: {
              invoiceId: invoice.id,
              eventId: currentEvent.id,
              providerPaymentId: currentEvent.providerPaymentId,
              source: 'XENDIT_TEST',
              status: 'DETECTED',
              amountIdr: invoice.amountIdr,
              paidAt: new Date(eligibility.captureTimestamp),
              recordedAt: null,
              recordedById: null,
              bankReference: null,
            },
            select: { id: true },
          });
          await this.proposals.cancelInvoiceCollectionProposalsTx(
            tx,
            invoice.client.workspaceId,
            invoice.id,
            invoice.milestoneId,
          );
          await this.proposals.ensureSettlementProposalTx(
            tx,
            invoice.client.workspaceId,
            invoice.id,
          );
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (error instanceof LeaseLostError) return;
      throw error;
    }
  }
}
