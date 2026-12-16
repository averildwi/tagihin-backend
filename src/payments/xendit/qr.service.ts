import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  CREATING_STALE_MS,
  formatQrInstructions,
  generateMerchantReference,
  isSupportedQrAmount,
  QR_EXPIRY_MINUTES,
  eligibleProviderAmount,
} from './qr.helper.js';
import { XenditAdapter } from './xendit.adapter.js';
import type { XenditCreateResult, XenditLookupResult } from './xendit.types.js';

export const qrAttemptSelect = {
  id: true,
  invoiceId: true,
  merchantReference: true,
  providerRequestId: true,
  status: true,
  qrString: true,
  expiresAt: true,
  quarantinedAt: true,
} satisfies Prisma.QrRequestSelect;

type QrAttemptState = Prisma.QrRequestGetPayload<{
  select: typeof qrAttemptSelect;
}>;

type QrInstructions = ReturnType<typeof formatQrInstructions>;

type PrepareDecision =
  | { kind: 'instructions'; instructions: QrInstructions }
  | { kind: 'existing_expired'; attempt: QrAttemptState }
  | { kind: 'create'; attempt: QrAttemptState; amountIdr: bigint }
  | { kind: 'unavailable' };

@Injectable()
export class QrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapter: XenditAdapter,
  ) {}

  async prepareQr(token: string): Promise<QrInstructions> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { shareToken: token },
      select: { id: true },
    });
    if (!invoice) throw new NotFoundException('Link not found');

    let decision = await this.reserveOrRead(invoice.id);
    if (decision.kind === 'existing_expired') {
      const lookup = await this.adapter.getPaymentRequest(
        decision.attempt.providerRequestId ?? '',
      );
      decision = await this.applyExistingLookup(decision.attempt, lookup);
    }
    if (decision.kind === 'create') {
      const providerAmount = Number(decision.amountIdr);
      if (!Number.isSafeInteger(providerAmount)) {
        throw new BadRequestException('Invalid state');
      }
      const result = await this.adapter.createPaymentRequest({
        referenceId: decision.attempt.merchantReference,
        amountIdr: decision.amountIdr,
        expiresAt: new Date(Date.now() + QR_EXPIRY_MINUTES * 60_000),
      });
      return this.applyCreateResult(decision.attempt, result);
    }
    if (decision.kind === 'instructions') return decision.instructions;
    throw new ServiceUnavailableException('Payment instructions unavailable');
  }

  /** Public payment option availability for an invoice. */
  async isQrAvailable(invoice: {
    id: string;
    status: string;
    amountIdr: bigint;
  }): Promise<boolean> {
    if (invoice.status !== 'OPEN' || !isSupportedQrAmount(invoice.amountIdr)) {
      return false;
    }
    const now = new Date();
    const [quarantined, reserved] = await this.prisma.$transaction([
      this.prisma.qrRequest.findFirst({
        where: { invoiceId: invoice.id, quarantinedAt: { not: null } },
        select: { id: true },
      }),
      this.prisma.qrRequest.findFirst({
        where: {
          invoiceId: invoice.id,
          status: { in: ['CREATING', 'ACTIVE', 'UNCONFIRMED'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true, qrString: true, expiresAt: true },
      }),
    ]);
    if (quarantined) return false;
    if (!reserved) return true;
    if (reserved.status !== 'ACTIVE') return false;
    return Boolean(
      reserved.qrString &&
      reserved.expiresAt &&
      reserved.expiresAt.getTime() > now.getTime(),
    );
  }

  /** Moves stale CREATING reservations to UNCONFIRMED without releasing the slot. */
  async sweepStaleCreating(now: Date = new Date()): Promise<number> {
    const result = await this.prisma.qrRequest.updateMany({
      where: {
        status: 'CREATING',
        quarantinedAt: null,
        createdAt: { lt: new Date(now.getTime() - CREATING_STALE_MS) },
      },
      data: { status: 'UNCONFIRMED' },
    });
    return result.count;
  }

  private async reserveOrRead(invoiceId: string): Promise<PrepareDecision> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "invoices"
        WHERE "id" = CAST(${invoiceId} AS uuid)
        FOR UPDATE
      `;
      if (locked.length === 0) throw new NotFoundException('Link not found');

      const invoice = await tx.invoice.findUnique({
        where: { id: invoiceId },
        select: { id: true, status: true, amountIdr: true },
      });
      if (!invoice) throw new NotFoundException('Link not found');
      if (invoice.status !== 'OPEN') {
        throw new BadRequestException('Invalid state');
      }
      if (!isSupportedQrAmount(invoice.amountIdr)) {
        throw new BadRequestException('Invalid state');
      }

      const now = new Date();
      await tx.qrRequest.updateMany({
        where: {
          invoiceId,
          status: 'CREATING',
          quarantinedAt: null,
          createdAt: { lt: new Date(now.getTime() - CREATING_STALE_MS) },
        },
        data: { status: 'UNCONFIRMED' },
      });

      const quarantined = await tx.qrRequest.findFirst({
        where: { invoiceId, quarantinedAt: { not: null } },
        select: { id: true },
      });
      if (quarantined) return { kind: 'unavailable' };

      const active = await tx.qrRequest.findFirst({
        where: {
          invoiceId,
          status: { in: ['CREATING', 'ACTIVE', 'UNCONFIRMED'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: qrAttemptSelect,
      });
      if (active) {
        if (active.status === 'ACTIVE' && active.qrString && active.expiresAt) {
          if (active.expiresAt.getTime() > now.getTime()) {
            return {
              kind: 'instructions',
              instructions: formatQrInstructions(
                active.qrString,
                active.expiresAt,
              ),
            };
          }
          if (active.providerRequestId) {
            return { kind: 'existing_expired', attempt: active };
          }
        }
        return { kind: 'unavailable' };
      }

      return this.reserveNewAttemptInTx(tx, invoice.id, invoice.amountIdr);
    });
  }

  private async reserveNewAttemptInTx(
    tx: Prisma.TransactionClient,
    invoiceId: string,
    amountIdr: bigint,
  ): Promise<PrepareDecision> {
    const attempt = await tx.qrRequest.create({
      data: {
        invoiceId,
        merchantReference: generateMerchantReference(),
        status: 'CREATING',
      },
      select: qrAttemptSelect,
    });
    return { kind: 'create', attempt, amountIdr };
  }

  private async applyExistingLookup(
    attempt: QrAttemptState,
    lookup: XenditLookupResult,
  ): Promise<PrepareDecision> {
    if (lookup.kind !== 'found') return { kind: 'unavailable' };
    const snapshot = lookup.snapshot;
    const now = new Date();

    const decision = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "invoices"
        WHERE "id" = CAST(${attempt.invoiceId} AS uuid)
        FOR UPDATE
      `;
      if (locked.length === 0) throw new NotFoundException('Link not found');
      const invoice = await tx.invoice.findUnique({
        where: { id: attempt.invoiceId },
        select: { id: true, status: true, amountIdr: true },
      });
      if (!invoice) throw new NotFoundException('Link not found');
      if (invoice.status !== 'OPEN') {
        throw new BadRequestException('Invalid state');
      }
      if (!isSupportedQrAmount(invoice.amountIdr)) {
        throw new BadRequestException('Invalid state');
      }

      const current = await tx.qrRequest.findUnique({
        where: { id: attempt.id },
        select: qrAttemptSelect,
      });
      if (!current || current.quarantinedAt || current.status !== 'ACTIVE') {
        return { kind: 'unavailable' } as const;
      }

      if (snapshot.paymentRequestId !== current.providerRequestId) {
        await tx.qrRequest.updateMany({
          where: { id: current.id, quarantinedAt: null },
          data: { quarantinedAt: now },
        });
        return { kind: 'unavailable' } as const;
      }

      const amount = eligibleProviderAmount(snapshot.requestAmount);
      const snapshotMatches =
        snapshot.businessId === this.adapter.businessId &&
        snapshot.referenceId === current.merchantReference &&
        snapshot.type === 'PAY' &&
        snapshot.country === 'ID' &&
        snapshot.currency === 'IDR' &&
        snapshot.channelCode === 'QRIS' &&
        snapshot.captureMethod === 'AUTOMATIC';
      if (!snapshotMatches || amount === null || amount !== invoice.amountIdr) {
        return { kind: 'unavailable' } as const;
      }

      const expired =
        snapshot.status === 'EXPIRED' ||
        (snapshot.expiresAt !== null &&
          snapshot.expiresAt.getTime() <= now.getTime());
      if (snapshot.status === 'CANCELED' || snapshot.status === 'FAILED') {
        await tx.qrRequest.updateMany({
          where: { id: current.id, status: 'ACTIVE', quarantinedAt: null },
          data: { status: 'UNAVAILABLE' },
        });
        return this.reserveNewAttemptInTx(tx, invoice.id, invoice.amountIdr);
      }
      if (expired) {
        await tx.qrRequest.updateMany({
          where: { id: current.id, status: 'ACTIVE', quarantinedAt: null },
          data: { status: 'EXPIRED' },
        });
        return this.reserveNewAttemptInTx(tx, invoice.id, invoice.amountIdr);
      }
      if (snapshot.status === 'SUCCEEDED') {
        return { kind: 'unavailable' } as const;
      }
      if (snapshot.qrString && snapshot.expiresAt) {
        await tx.qrRequest.updateMany({
          where: { id: current.id, status: 'ACTIVE', quarantinedAt: null },
          data: {
            qrString: snapshot.qrString,
            expiresAt: snapshot.expiresAt,
          },
        });
        return {
          kind: 'instructions',
          instructions: formatQrInstructions(
            snapshot.qrString,
            snapshot.expiresAt,
          ),
        } as const;
      }
      return { kind: 'unavailable' } as const;
    });

    if (decision.kind === 'instructions') return decision;
    if (decision.kind === 'create') return decision;
    return { kind: 'unavailable' };
  }

  private async applyCreateResult(
    attempt: QrAttemptState,
    result: XenditCreateResult,
  ): Promise<QrInstructions> {
    const now = new Date();
    const decision = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "invoices"
        WHERE "id" = CAST(${attempt.invoiceId} AS uuid)
        FOR UPDATE
      `;
      if (locked.length === 0) throw new NotFoundException('Link not found');
      const invoice = await tx.invoice.findUnique({
        where: { id: attempt.invoiceId },
        select: { id: true, status: true, amountIdr: true },
      });
      if (!invoice) throw new NotFoundException('Link not found');

      const current = await tx.qrRequest.findUnique({
        where: { id: attempt.id },
        select: qrAttemptSelect,
      });
      if (!current || current.quarantinedAt) {
        return { kind: 'unavailable' } as const;
      }

      const resultId =
        result.kind === 'created'
          ? result.providerRequestId
          : result.kind === 'uncertain'
            ? result.providerRequestId
            : null;
      if (
        resultId &&
        current.providerRequestId &&
        current.providerRequestId !== resultId
      ) {
        await tx.qrRequest.updateMany({
          where: { id: current.id, quarantinedAt: null },
          data: { quarantinedAt: now },
        });
        return { kind: 'unavailable' } as const;
      }

      if (result.kind === 'rejected') {
        if (
          (current.status === 'CREATING' || current.status === 'UNCONFIRMED') &&
          !current.providerRequestId
        ) {
          await tx.qrRequest.updateMany({
            where: {
              id: current.id,
              status: { in: ['CREATING', 'UNCONFIRMED'] },
              quarantinedAt: null,
            },
            data: { status: 'UNAVAILABLE' },
          });
        }
        return { kind: 'unavailable' } as const;
      }

      if (result.kind === 'uncertain') {
        if (current.status === 'CREATING' || current.status === 'UNCONFIRMED') {
          await tx.qrRequest.updateMany({
            where: {
              id: current.id,
              status: { in: ['CREATING', 'UNCONFIRMED'] },
              quarantinedAt: null,
            },
            data: {
              status: 'UNCONFIRMED',
              ...(current.providerRequestId || !result.providerRequestId
                ? {}
                : { providerRequestId: result.providerRequestId }),
            },
          });
        }
        return { kind: 'unavailable' } as const;
      }

      if (current.status === 'CREATING' || current.status === 'UNCONFIRMED') {
        await tx.qrRequest.updateMany({
          where: {
            id: current.id,
            status: { in: ['CREATING', 'UNCONFIRMED'] },
            quarantinedAt: null,
          },
          data: {
            providerRequestId: result.providerRequestId,
            status: 'ACTIVE',
            qrString: result.qrString,
            expiresAt: result.expiresAt,
          },
        });
        if (invoice.status !== 'OPEN') return { kind: 'not_open' } as const;
        return {
          kind: 'instructions',
          instructions: formatQrInstructions(result.qrString, result.expiresAt),
        } as const;
      }

      if (current.status === 'ACTIVE') {
        if (
          current.qrString &&
          current.expiresAt &&
          current.expiresAt.getTime() > now.getTime()
        ) {
          if (invoice.status !== 'OPEN') return { kind: 'not_open' } as const;
          return {
            kind: 'instructions',
            instructions: formatQrInstructions(
              current.qrString,
              current.expiresAt,
            ),
          } as const;
        }
        return { kind: 'unavailable' } as const;
      }

      if (!current.providerRequestId) {
        await tx.qrRequest.updateMany({
          where: { id: current.id, providerRequestId: null },
          data: { providerRequestId: result.providerRequestId },
        });
      }
      return { kind: 'unavailable' } as const;
    });

    if (decision.kind === 'instructions') return decision.instructions;
    if (decision.kind === 'not_open') {
      throw new BadRequestException('Invalid state');
    }
    throw new ServiceUnavailableException('Payment instructions unavailable');
  }
}
