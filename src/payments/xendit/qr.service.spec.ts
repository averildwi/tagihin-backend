import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { QrService } from './qr.service.js';
import { eligibleProviderAmount, isSupportedQrAmount } from './qr.helper.js';
import { XenditAdapter } from './xendit.adapter.js';

describe('QrService', () => {
  let service: QrService;
  let prisma: {
    invoice: { findUnique: Mock };
    qrRequest: { findFirst: Mock; updateMany: Mock };
    $transaction: Mock;
  };
  let tx: {
    $queryRaw: Mock;
    invoice: { findUnique: Mock };
    qrRequest: {
      findFirst: Mock;
      findUnique: Mock;
      create: Mock;
      updateMany: Mock;
    };
  };
  let adapter: {
    businessId: string;
    createPaymentRequest: Mock;
    getPaymentRequest: Mock;
  };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn(),
      invoice: { findUnique: vi.fn() },
      qrRequest: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
    };
    prisma = {
      invoice: { findUnique: vi.fn() },
      qrRequest: { findFirst: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    adapter = {
      businessId: 'demo-business',
      createPaymentRequest: vi.fn(),
      getPaymentRequest: vi.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        QrService,
        { provide: PrismaService, useValue: prisma },
        { provide: XenditAdapter, useValue: adapter },
      ],
    }).compile();
    service = moduleRef.get(QrService);
  });

  const attempt = (over: Record<string, unknown> = {}) => ({
    id: 'qr-1',
    invoiceId: 'invoice-1',
    merchantReference: 'tagihin-qr-ref',
    providerRequestId: 'pr-1',
    status: 'ACTIVE',
    qrString: 'QR-PAYLOAD',
    expiresAt: new Date(Date.now() + 60_000),
    quarantinedAt: null,
    ...over,
  });

  const invoice = (over: Record<string, unknown> = {}) => ({
    id: 'invoice-1',
    status: 'OPEN',
    amountIdr: 1800000n,
    ...over,
  });

  describe('QrService.prepareQr', () => {
    it('returns the same 404 for an unknown token', async () => {
      prisma.invoice.findUnique.mockResolvedValue(null);

      await expect(service.prepareQr('unknown')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(adapter.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('rejects review, paid and unsupported amounts before provider I/O', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValueOnce(invoice({ status: 'PAID' }));
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });

      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      tx.invoice.findUnique.mockResolvedValueOnce(
        invoice({ amountIdr: 10_000_001n }),
      );
      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(adapter.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('reuses an active unexpired QR without calling the provider again', async () => {
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 0 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(attempt());

      const result = await service.prepareQr('a'.repeat(43));

      expect(result).toEqual({
        channel: 'QRIS',
        testMode: true,
        qrString: 'QR-PAYLOAD',
        expiresAt: expect.any(String) as string,
      });
      expect(adapter.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('reserves CREATING before provider I/O and stores ACTIVE after success', async () => {
      const created = attempt({
        status: 'CREATING',
        providerRequestId: null,
        qrString: null,
        expiresAt: null,
      });
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 0 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      tx.qrRequest.create.mockResolvedValue(created);
      tx.qrRequest.findUnique.mockResolvedValue(created);
      tx.qrRequest.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      adapter.createPaymentRequest.mockResolvedValue({
        kind: 'created',
        providerRequestId: 'pr-1',
        qrString: 'QR-PAYLOAD',
        expiresAt,
      });

      const result = await service.prepareQr('a'.repeat(43));

      expect(tx.qrRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: 'CREATING' }) as unknown,
        select: expect.any(Object) as unknown,
      });
      expect(tx.qrRequest.create.mock.invocationCallOrder[0]).toBeLessThan(
        adapter.createPaymentRequest.mock.invocationCallOrder[0] as number,
      );
      expect(tx.qrRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ACTIVE',
            providerRequestId: 'pr-1',
            qrString: 'QR-PAYLOAD',
          }) as unknown,
        }),
      );
      expect(result).toEqual({
        channel: 'QRIS',
        testMode: true,
        qrString: 'QR-PAYLOAD',
        expiresAt: expiresAt.toISOString(),
      });
    });

    it('marks an uncertain create UNCONFIRMED and returns 503', async () => {
      const created = attempt({
        status: 'CREATING',
        providerRequestId: null,
        qrString: null,
        expiresAt: null,
      });
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 0 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      tx.qrRequest.create.mockResolvedValue(created);
      tx.qrRequest.findUnique.mockResolvedValue(created);
      adapter.createPaymentRequest.mockResolvedValue({
        kind: 'uncertain',
        providerRequestId: null,
      });

      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(tx.qrRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'UNCONFIRMED' }) as unknown,
        }),
      );
    });

    it('returns 503 while a CREATING or UNCONFIRMED or quarantined slot exists', async () => {
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 0 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          attempt({ status: 'CREATING', providerRequestId: null }),
        );

      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      tx.qrRequest.findFirst
        .mockResolvedValueOnce({ id: 'quarantined' })
        .mockResolvedValueOnce(attempt({ quarantinedAt: new Date() }));
      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(adapter.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('does not replace an expired ACTIVE QR when provider proof is absent', async () => {
      const expired = attempt({ expiresAt: new Date(Date.now() - 60_000) });
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 0 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(expired);
      adapter.getPaymentRequest.mockResolvedValue({ kind: 'transient' });

      await expect(service.prepareQr('a'.repeat(43))).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(adapter.createPaymentRequest).not.toHaveBeenCalled();
    });

    it('replaces only after an authoritative provider expiry and retains the old row', async () => {
      const expired = attempt({ expiresAt: new Date(Date.now() - 60_000) });
      const replacement = attempt({
        id: 'qr-2',
        status: 'CREATING',
        providerRequestId: null,
        qrString: null,
        expiresAt: null,
      });
      const newExpiry = new Date(Date.now() + 30 * 60_000);
      prisma.invoice.findUnique.mockResolvedValue({ id: 'invoice-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'invoice-1' }]);
      tx.invoice.findUnique.mockResolvedValue(invoice());
      tx.qrRequest.updateMany.mockResolvedValue({ count: 1 });
      tx.qrRequest.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(expired);
      const current = { ...expired };
      tx.qrRequest.findUnique
        .mockResolvedValueOnce(expired)
        .mockResolvedValueOnce(replacement);
      tx.qrRequest.create.mockResolvedValue(replacement);
      adapter.getPaymentRequest.mockResolvedValue({
        kind: 'found',
        snapshot: {
          paymentRequestId: 'pr-1',
          businessId: 'demo-business',
          referenceId: 'tagihin-qr-ref',
          type: 'PAY',
          country: 'ID',
          currency: 'IDR',
          requestAmount: 1800000,
          captureMethod: 'AUTOMATIC',
          channelCode: 'QRIS',
          status: 'EXPIRED',
          expiresAt: current.expiresAt,
          qrString: null,
        },
      });
      adapter.createPaymentRequest.mockResolvedValue({
        kind: 'created',
        providerRequestId: 'pr-2',
        qrString: 'QR-NEW',
        expiresAt: newExpiry,
      });

      const result = await service.prepareQr('a'.repeat(43));

      expect(tx.qrRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'qr-1',
            status: 'ACTIVE',
          }) as unknown,
          data: { status: 'EXPIRED' },
        }),
      );
      expect(tx.qrRequest.create).toHaveBeenCalled();
      expect(result).toEqual({
        channel: 'QRIS',
        testMode: true,
        qrString: 'QR-NEW',
        expiresAt: newExpiry.toISOString(),
      });
    });
  });

  describe('QrService.isQrAvailable', () => {
    it('is false for non-open, unsupported, quarantined, unresolved or locally expired attempts', async () => {
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'PAID',
          amountIdr: 1800000n,
        }),
      ).toBe(false);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 10_000_001n,
        }),
      ).toBe(false);

      prisma.$transaction.mockResolvedValueOnce([{ id: 'q' }, null]);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 1800000n,
        }),
      ).toBe(false);

      prisma.$transaction.mockResolvedValueOnce([
        null,
        { status: 'UNCONFIRMED', qrString: null, expiresAt: null },
      ]);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 1800000n,
        }),
      ).toBe(false);

      prisma.$transaction.mockResolvedValueOnce([
        null,
        {
          status: 'ACTIVE',
          qrString: 'QR',
          expiresAt: new Date(Date.now() - 1000),
        },
      ]);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 1800000n,
        }),
      ).toBe(false);
    });

    it('is true when no slot exists or an unexpired active QR is usable', async () => {
      prisma.$transaction.mockResolvedValueOnce([null, null]);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 1800000n,
        }),
      ).toBe(true);

      prisma.$transaction.mockResolvedValueOnce([
        null,
        {
          status: 'ACTIVE',
          qrString: 'QR',
          expiresAt: new Date(Date.now() + 60_000),
        },
      ]);
      expect(
        await service.isQrAvailable({
          id: 'invoice-1',
          status: 'OPEN',
          amountIdr: 1800000n,
        }),
      ).toBe(true);
    });
  });

  describe('QR helpers', () => {
    it('enforces the QRIS amount range and whole provider amounts', () => {
      expect(isSupportedQrAmount(1n)).toBe(true);
      expect(isSupportedQrAmount(10_000_000n)).toBe(true);
      expect(isSupportedQrAmount(0n)).toBe(false);
      expect(isSupportedQrAmount(10_000_001n)).toBe(false);
      expect(eligibleProviderAmount(1800000)).toBe(1800000n);
      expect(eligibleProviderAmount(1800000.5)).toBeNull();
      expect(eligibleProviderAmount(10_000_001)).toBeNull();
      expect(eligibleProviderAmount('1800000')).toBeNull();
    });
  });
});
