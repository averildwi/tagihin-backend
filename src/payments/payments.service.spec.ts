import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { PaymentsService } from './payments.service.js';

describe('PaymentsService', () => {
  let service: PaymentsService;
  let prisma: {
    payment: { findMany: Mock; count: Mock };
    $transaction: Mock;
  };
  let tx: {
    $queryRaw: Mock;
    invoice: { findUnique: Mock; updateMany: Mock };
    payment: { create: Mock };
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn(),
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
});
