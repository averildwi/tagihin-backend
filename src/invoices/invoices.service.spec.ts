import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import {
  InvoicesService,
  publicInvoiceSelect,
} from './invoices.service.js';

describe('InvoicesService', () => {
  let service: InvoicesService;
  let prisma: {
    client: { findUnique: Mock };
    invoice: {
      create: Mock;
      findMany: Mock;
      count: Mock;
      findUnique: Mock;
    };
    $transaction: Mock;
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    prisma = {
      client: { findUnique: vi.fn() },
      invoice: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
      $transaction: vi.fn((operations: Promise<unknown>[]) =>
        Promise.all(operations),
      ),
    };
    workspaces = {
      requireOwnedWorkspace: vi
        .fn()
        .mockResolvedValue({ id: 'ws-1', displayName: 'Demo Workspace' }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: () => 'https://tagihin.test/',
          },
        },
      ],
    }).compile();
    service = moduleRef.get(InvoicesService);
  });

  const dto = {
    clientId: '11111111-1111-4111-8111-111111111111',
    amountIdr: '1800000',
    dueOn: '2027-01-05',
  };

  const invoiceRow = (over: Record<string, unknown> = {}) => ({
    id: 'invoice-1',
    reference: 'INV-ABC123',
    clientId: dto.clientId,
    milestoneId: null,
    shareToken: 'a'.repeat(43),
    issuerName: 'Demo Workspace',
    clientName: 'Studio Demo',
    amountIdr: 1800000n,
    dueOn: new Date('2027-01-05T00:00:00.000Z'),
    status: 'OPEN',
    createdAt: new Date('2026-12-16T00:00:00.000Z'),
    ...over,
  });

  describe('InvoicesService.createOneOff', () => {
    it('rejects a missing client without writing', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.createOneOff(dto, 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects a foreign client without writing', async () => {
      prisma.client.findUnique.mockResolvedValue({
        id: dto.clientId,
        displayName: 'Studio Demo',
        workspaceId: 'ws-other',
      });

      await expect(
        service.createOneOff(dto, 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.invoice.create).not.toHaveBeenCalled();
    });

    it('creates an OPEN one-off invoice with snapshots, supported token and shareUrl', async () => {
      prisma.client.findUnique.mockResolvedValue({
        id: dto.clientId,
        displayName: 'Studio Demo',
        workspaceId: 'ws-1',
      });
      prisma.invoice.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(invoiceRow(data)),
      );

      const result = await service.createOneOff(dto, 'user-1');

      const [call] = prisma.invoice.create.mock.calls[0] as [
        {
          data: {
            clientId: string;
            reference: string;
            shareToken: string;
            issuerName: string;
            clientName: string;
            amountIdr: bigint;
            dueOn: Date;
            status: string;
          };
        },
      ];
      expect(call.data).toMatchObject({
        clientId: dto.clientId,
        issuerName: 'Demo Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: new Date('2027-01-05T00:00:00.000Z'),
        status: 'OPEN',
      });
      expect(call.data.reference).toMatch(/^INV-[0-9A-F]{12}$/);
      expect(call.data.shareToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(result).toMatchObject({
        id: 'invoice-1',
        reference: call.data.reference,
        clientId: dto.clientId,
        milestoneId: null,
        amountIdr: '1800000',
        dueOn: '2027-01-05',
        status: 'OPEN',
      });
      expect(result.shareUrl).toBe(
        `https://tagihin.test/invoices/${call.data.shareToken}`,
      );
      expect(JSON.stringify(result)).not.toContain('issuerName');
      expect(JSON.stringify(result)).not.toContain('clientName');
    });
  });

  describe('InvoicesService.findAll', () => {
    it('rejects an inverted due date range before querying', async () => {
      await expect(
        service.findAll(
          {
            page: 1,
            limit: 20,
            skip: 0,
            dueFrom: '2027-02-01',
            dueTo: '2027-01-01',
          },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    });

    it('scopes by workspace and applies client, status and inclusive date filters', async () => {
      prisma.invoice.findMany.mockResolvedValue([invoiceRow()]);
      prisma.invoice.count.mockResolvedValue(1);

      const result = await service.findAll(
        {
          page: 1,
          limit: 20,
          skip: 0,
          clientId: '22222222-2222-4222-8222-222222222222',
          status: 'OPEN',
          dueFrom: '2027-01-01',
          dueTo: '2027-01-31',
        },
        'user-1',
      );

      const where = {
        client: { workspaceId: 'ws-1' },
        clientId: '22222222-2222-4222-8222-222222222222',
        status: 'OPEN',
        dueOn: {
          gte: new Date('2027-01-01T00:00:00.000Z'),
          lte: new Date('2027-01-31T00:00:00.000Z'),
        },
      };
      expect(prisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where, skip: 0, take: 20 }),
      );
      expect(result.data[0]).toMatchObject({
        amountIdr: '1800000',
        dueOn: '2027-01-05',
      });
    });
  });

  describe('InvoicesService.findOne', () => {
    it('throws NotFoundException for an absent invoice', async () => {
      prisma.invoice.findUnique.mockResolvedValue(null);
      await expect(
        service.findOne('invoice-1', 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException for a foreign invoice', async () => {
      prisma.invoice.findUnique.mockResolvedValue({
        ...invoiceRow(),
        client: { workspaceId: 'ws-other' },
      });
      await expect(
        service.findOne('invoice-1', 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns the private projection with shareUrl', async () => {
      prisma.invoice.findUnique.mockResolvedValue({
        ...invoiceRow(),
        client: { workspaceId: 'ws-1' },
      });

      const result = await service.findOne('invoice-1', 'user-1');

      expect(result.shareUrl).toBe(
        `https://tagihin.test/invoices/${'a'.repeat(43)}`,
      );
      expect(result).not.toHaveProperty('client');
      expect(result).not.toHaveProperty('shareToken');
    });
  });

  describe('InvoicesService.findPublic', () => {
    it('returns the same 404 for an unknown token', async () => {
      prisma.invoice.findUnique.mockResolvedValue(null);
      await expect(service.findPublic('unknown')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.invoice.findUnique).toHaveBeenCalledWith({
        where: { shareToken: 'unknown' },
        select: publicInvoiceSelect,
      });
    });

    it('returns the exact OPEN public projection without secrets or internal ids', async () => {
      prisma.invoice.findUnique.mockResolvedValue(invoiceRow());

      const result = await service.findPublic('a'.repeat(43));

      expect(result).toEqual({
        reference: 'INV-ABC123',
        issuerName: 'Demo Workspace',
        clientName: 'Studio Demo',
        amountIdr: '1800000',
        currency: 'IDR',
        dueOn: '2027-01-05',
        status: 'OPEN',
        statusLabel: null,
        paymentOptions: [
          { channel: 'QRIS', testMode: true, available: true },
        ],
      });
    });

    it('returns the review label and hides payment options for PAYMENT_REVIEW', async () => {
      prisma.invoice.findUnique.mockResolvedValue(
        invoiceRow({ status: 'PAYMENT_REVIEW' }),
      );

      const result = await service.findPublic('a'.repeat(43));

      expect(result).toMatchObject({
        status: 'PAYMENT_REVIEW',
        statusLabel: 'Pembayaran terdeteksi, sedang ditinjau',
        paymentOptions: [],
      });
      expect(JSON.stringify(result)).not.toContain('shareToken');
      expect(JSON.stringify(result)).not.toContain(dto.clientId);
    });

    it('hides payment options for PAID invoices', async () => {
      prisma.invoice.findUnique.mockResolvedValue(
        invoiceRow({ status: 'PAID' }),
      );

      const result = await service.findPublic('a'.repeat(43));

      expect(result.paymentOptions).toEqual([]);
      expect(result.statusLabel).toBeNull();
    });
  });
});
