import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { PaymentsService } from './payments.service.js';
import {
  XenditPaymentStatus,
  XenditWebhookEvent,
  type XenditPaymentDataDto,
  type XenditPaymentWebhookDto,
} from './dto/xendit-payment-webhook.dto.js';

describe('PaymentsService', () => {
  let service: PaymentsService;
  let prisma: {
    payment: { findMany: Mock; count: Mock };
    $transaction: Mock;
  };
  let tx: {
    $queryRaw: Mock;
    qrRequest: { findUnique: Mock; updateMany: Mock };
    paymentEvent: { findUnique: Mock; create: Mock };
    invoice: { findUnique: Mock; updateMany: Mock };
    payment: { create: Mock };
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn(),
      qrRequest: { findUnique: vi.fn(), updateMany: vi.fn() },
      paymentEvent: { findUnique: vi.fn(), create: vi.fn() },
      invoice: { findUnique: vi.fn(), updateMany: vi.fn() },
      payment: { create: vi.fn() },
    };
    prisma = {
      payment: { findMany: vi.fn(), count: vi.fn() },
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    workspaces = {
      requireOwnedWorkspace: vi
        .fn()
        .mockResolvedValue({ id: 'ws-1', displayName: 'Demo Workspace' }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) =>
              key === 'XENDIT_TEST_BUSINESS_ID' ? 'demo-business' : 'value',
          },
        },
        {
          provide: ProposalsService,
          useValue: {
            cancelInvoiceCollectionProposalsTx: vi.fn(),
            ensureSettlementProposalTx: vi.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  const invoiceId = '11111111-1111-4111-8111-111111111111';
  const dto = {
    amountIdr: '1800000',
    paidAt: '2027-01-04T14:12:00+07:00',
    bankReference: 'BANK-DEMO-01',
  };
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: invoiceId,
    status: 'OPEN',
    amountIdr: 1800000n,
    milestoneId: null,
    client: { workspaceId: 'ws-1' },
    ...over,
  });
  const paymentRow = (over: Record<string, unknown> = {}) => ({
    id: 'payment-1',
    invoiceId,
    source: 'MANUAL_TRANSFER',
    status: 'RECORDED',
    amountIdr: 1800000n,
    paidAt: new Date('2027-01-04T07:12:00.000Z'),
    recordedAt: new Date('2026-12-17T01:00:00.000Z'),
    recordedById: 'user-1',
    bankReference: 'BANK-DEMO-01',
    ...over,
  });

  describe('PaymentsService.recordTransfer', () => {
    it('throws NotFoundException when the invoice lock finds no row', async () => {
      tx.$queryRaw.mockResolvedValue([]);

      await expect(
        service.recordTransfer(invoiceId, dto, 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('rejects a foreign invoice without writing', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(
        invoice({ client: { workspaceId: 'ws-other' } }),
      );

      await expect(
        service.recordTransfer(invoiceId, dto, 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it.each([
      ['not OPEN', invoice({ status: 'PAYMENT_REVIEW' })],
      ['not the exact amount', invoice({ amountIdr: 1800001n })],
    ])('rejects an ineligible invoice when %s', async (_case, row) => {
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(row);

      await expect(
        service.recordTransfer(invoiceId, dto, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('locks the invoice, transitions OPEN to PAID and records one payment', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.invoice.updateMany.mockResolvedValue({ count: 1 });
      tx.payment.create.mockResolvedValue(paymentRow());

      const result = await service.recordTransfer(invoiceId, dto, 'user-1');

      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.invoice.findUnique.mock.invocationCallOrder[0] as number,
      );
      expect(tx.invoice.updateMany).toHaveBeenCalledWith({
        where: { id: invoiceId, status: 'OPEN' },
        data: { status: 'PAID' },
      });
      expect(tx.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          invoiceId,
          recordedById: 'user-1',
          source: 'MANUAL_TRANSFER',
          status: 'RECORDED',
          amountIdr: 1800000n,
          paidAt: new Date('2027-01-04T07:12:00.000Z'),
          bankReference: 'BANK-DEMO-01',
        }) as unknown,
        select: expect.any(Object) as unknown,
      });
      expect(result).toEqual({
        id: 'payment-1',
        invoiceId,
        source: 'MANUAL_TRANSFER',
        status: 'RECORDED',
        amountIdr: '1800000',
        paidAt: '2027-01-04T07:12:00.000Z',
        recordedAt: '2026-12-17T01:00:00.000Z',
        recordedById: 'user-1',
        bankReference: 'BANK-DEMO-01',
      });
    });

    it('rejects a lost conditional transition without creating a payment', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.invoice.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.recordTransfer(invoiceId, dto, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.payment.create).not.toHaveBeenCalled();
    });
  });

  describe('PaymentsService.findAll', () => {
    it('scopes the list to the owned workspace and applies filters', async () => {
      prisma.payment.findMany.mockResolvedValue([paymentRow()]);
      prisma.payment.count.mockResolvedValue(1);

      const result = await service.findAll(
        {
          page: 1,
          limit: 20,
          skip: 0,
          invoiceId,
          status: 'RECORDED',
          source: 'MANUAL_TRANSFER',
        },
        'user-1',
      );

      const where = {
        invoice: { client: { workspaceId: 'ws-1' } },
        invoiceId,
        status: 'RECORDED',
        source: 'MANUAL_TRANSFER',
      };
      expect(prisma.payment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where, skip: 0, take: 20 }),
      );
      expect(result.data[0]).toMatchObject({ amountIdr: '1800000' });
    });
  });

  describe('PaymentsService.applyXenditEvent', () => {
    const webhook = (
      overrides: Partial<XenditPaymentWebhookDto> = {},
      dataOverrides: Partial<XenditPaymentDataDto> = {},
    ): XenditPaymentWebhookDto => ({
      event: XenditWebhookEvent.PAYMENT_CAPTURE,
      business_id: 'demo-business',
      created: '2027-01-04T07:12:23.731Z',
      data: {
        business_id: 'demo-business',
        payment_id: 'py-1',
        payment_request_id: 'pr-1',
        reference_id: 'tagihin-qr-ref',
        country: 'ID',
        currency: 'IDR',
        channel_code: 'QRIS',
        type: 'PAY',
        capture_method: 'AUTOMATIC',
        status: XenditPaymentStatus.SUCCEEDED,
        request_amount: 1800000,
        captures: [
          {
            capture_id: 'cptr-1',
            capture_timestamp: '2027-01-04T07:12:37.200Z',
            capture_amount: 1800000,
          },
        ],
        ...dataOverrides,
      },
      ...overrides,
    });

    const reservation = { id: 'qr-1', invoiceId };
    const qrRequest = {
      id: 'qr-1',
      providerRequestId: 'pr-1',
      quarantinedAt: null,
    };
    const lockedInvoice = {
      id: invoiceId,
      status: 'OPEN',
      amountIdr: 1800000n,
      milestoneId: null,
      client: { workspaceId: 'ws-1' },
      payment: null,
    };

    const arrangeReservation = (
      qr: Record<string, unknown> = qrRequest,
      inv = lockedInvoice,
    ) => {
      tx.qrRequest.findUnique
        .mockResolvedValueOnce(reservation)
        .mockResolvedValueOnce(qr);
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(inv);
      tx.paymentEvent.findUnique.mockResolvedValue(null);
      tx.paymentEvent.create.mockResolvedValue({ id: 'event-1' });
      tx.invoice.updateMany.mockResolvedValue({ count: 1 });
      tx.payment.create.mockResolvedValue({ id: 'payment-1' });
    };

    it('acknowledges an identical replay without writing', async () => {
      tx.qrRequest.findUnique.mockResolvedValueOnce(reservation);
      tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
      tx.invoice.findUnique.mockResolvedValue(lockedInvoice);
      tx.paymentEvent.findUnique.mockResolvedValue({ id: 'event-existing' });

      await service.applyXenditEvent(webhook());

      expect(tx.paymentEvent.create).not.toHaveBeenCalled();
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    });

    it('stores an unmatched event for an unrecognized reference without a receipt', async () => {
      tx.qrRequest.findUnique.mockResolvedValue(null);
      tx.paymentEvent.findUnique.mockResolvedValue(null);
      tx.paymentEvent.create.mockResolvedValue({ id: 'event-1' });

      await service.applyXenditEvent(webhook());

      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          qrRequestId: null,
          result: 'UNMATCHED',
          nextCheckAt: null,
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('disqualifies fractional or mismatched captures as MISMATCHED without a receipt', async () => {
      arrangeReservation();

      await service.applyXenditEvent(
        webhook(
          {},
          {
            captures: [
              {
                capture_id: 'cptr-1',
                capture_timestamp: '2027-01-04T07:12:37.200Z',
                capture_amount: 1800000.5,
              },
            ],
          },
        ),
      );

      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          result: 'MISMATCHED',
          captureAmountIdr: null,
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    });

    it('persists a durable DEFERRED event when the reservation has no bound provider ID', async () => {
      arrangeReservation({ ...qrRequest, providerRequestId: null });

      await service.applyXenditEvent(webhook());

      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          qrRequestId: 'qr-1',
          result: 'DEFERRED',
          nextCheckAt: expect.any(Date) as Date,
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    });

    it('quarantines a conflicting bound provider ID and keeps the callback for review', async () => {
      arrangeReservation();

      await service.applyXenditEvent(
        webhook({}, { payment_request_id: 'pr-conflict' }),
      );

      expect(tx.qrRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'qr-1', quarantinedAt: null },
        data: { quarantinedAt: expect.any(Date) as Date },
      });
      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          result: 'RECONCILIATION_REQUIRED',
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('moves an OPEN invoice to PAYMENT_REVIEW and records one DETECTED payment', async () => {
      arrangeReservation();

      await service.applyXenditEvent(webhook());

      expect(tx.invoice.updateMany).toHaveBeenCalledWith({
        where: { id: invoiceId, status: 'OPEN' },
        data: { status: 'PAYMENT_REVIEW' },
      });
      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          result: 'MATCHED',
          captureAmountIdr: 1800000n,
          currency: 'IDR',
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          invoiceId,
          eventId: 'event-1',
          providerPaymentId: 'py-1',
          source: 'XENDIT_TEST',
          status: 'DETECTED',
          amountIdr: 1800000n,
          paidAt: new Date('2027-01-04T07:12:37.200Z'),
        }) as unknown,
        select: { id: true },
      });
    });

    it('preserves a late verified capture as RECONCILIATION_REQUIRED when a payment already exists', async () => {
      arrangeReservation(qrRequest, {
        ...lockedInvoice,
        status: 'PAID',
        payment: { id: 'payment-existing' },
      });

      await service.applyXenditEvent(webhook());

      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          result: 'RECONCILIATION_REQUIRED',
        }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('ignores non-capture provider events without changing invoice state', async () => {
      arrangeReservation();

      await service.applyXenditEvent(
        webhook(
          { event: XenditWebhookEvent.PAYMENT_FAILURE },
          { status: XenditPaymentStatus.FAILED, captures: undefined },
        ),
      );

      expect(tx.paymentEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ result: 'IGNORED' }) as unknown,
        select: { id: true },
      });
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(tx.invoice.updateMany).not.toHaveBeenCalled();
    });
  });
});
