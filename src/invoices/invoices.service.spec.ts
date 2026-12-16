import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { QrService } from '../payments/xendit/qr.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { InvoicesService, publicInvoiceSelect } from './invoices.service.js';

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
    paymentEvent: { findFirst: Mock };
    $transaction: Mock;
  };
  let workspaces: { requireOwnedWorkspace: Mock };
  let qrService: { isQrAvailable: Mock };
  let tx: {
    $queryRaw: Mock;
    milestone: { findUnique: Mock };
    invoice: { create: Mock };
  };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn(),
      milestone: { findUnique: vi.fn() },
      invoice: { create: vi.fn() },
    };
    prisma = {
      client: { findUnique: vi.fn() },
      invoice: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
      paymentEvent: { findFirst: vi.fn() },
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
    qrService = { isQrAvailable: vi.fn().mockResolvedValue(true) };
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
        { provide: QrService, useValue: qrService },
        {
          provide: ProposalsService,
          useValue: { cancelMilestoneProposalsTx: vi.fn() },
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

      await expect(service.createOneOff(dto, 'user-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects a foreign client without writing', async () => {
      prisma.client.findUnique.mockResolvedValue({
        id: dto.clientId,
        displayName: 'Studio Demo',
        workspaceId: 'ws-other',
      });

      await expect(service.createOneOff(dto, 'user-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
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
      prisma.paymentEvent.findFirst.mockResolvedValue(null);

      const result = await service.findOne('invoice-1', 'user-1');

      expect(result.shareUrl).toBe(
        `https://tagihin.test/invoices/${'a'.repeat(43)}`,
      );
      expect(result).not.toHaveProperty('client');
      expect(result).not.toHaveProperty('shareToken');
      expect(result.reconciliation).toBeNull();
    });

    it('projects only safe reconciliation fields for a correlated event', async () => {
      prisma.invoice.findUnique.mockResolvedValue({
        ...invoiceRow(),
        client: { workspaceId: 'ws-1' },
      });
      prisma.paymentEvent.findFirst.mockResolvedValue({
        id: 'event-1',
        createdAt: new Date('2027-01-04T07:12:23.731Z'),
        result: 'RECONCILIATION_REQUIRED',
        qrRequest: { quarantinedAt: null },
      });

      const result = await service.findOne('invoice-1', 'user-1');

      expect(result.reconciliation).toEqual({
        eventId: 'event-1',
        createdAt: '2027-01-04T07:12:23.731Z',
        reconciliationStatus: 'NEEDS_REVIEW',
        reason: 'Payment evidence requires review',
      });
      expect(JSON.stringify(result.reconciliation)).not.toContain('provider');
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
        paymentOptions: [{ channel: 'QRIS', testMode: true, available: true }],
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

  describe('InvoicesService.issueMilestone', () => {
    const milestoneBase = {
      id: 'ms-1',
      amountIdr: 2400000n,
      trigger: 'PROGRESS',
      readyOn: null,
      progressConfirmedAt: new Date('2026-12-16T10:00:00.000Z'),
      agreedDueOn: null,
      invoice: null,
      project: {
        clientId: dto.clientId,
        client: { displayName: 'Studio Demo', workspaceId: 'ws-1' },
      },
    };

    beforeEach(() => {
      tx.$queryRaw.mockResolvedValue([{ id: 'ms-1' }]);
      tx.milestone.findUnique.mockResolvedValue(milestoneBase);
    });

    it('throws NotFoundException when the locked milestone does not exist', async () => {
      tx.$queryRaw.mockResolvedValue([]);

      await expect(
        service.issueMilestone('ms-1', {}, 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException for a foreign milestone without writing', async () => {
      tx.milestone.findUnique.mockResolvedValue({
        ...milestoneBase,
        project: {
          clientId: dto.clientId,
          client: { displayName: 'Studio Demo', workspaceId: 'ws-other' },
        },
      });

      await expect(
        service.issueMilestone('ms-1', { dueOn: '2027-01-12' }, 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects an already billed milestone without writing', async () => {
      tx.milestone.findUnique.mockResolvedValue({
        ...milestoneBase,
        invoice: { id: 'invoice-existing' },
      });

      await expect(
        service.issueMilestone('ms-1', { dueOn: '2027-01-12' }, 'user-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects an unready milestone without writing', async () => {
      tx.milestone.findUnique.mockResolvedValue({
        ...milestoneBase,
        progressConfirmedAt: null,
      });

      await expect(
        service.issueMilestone('ms-1', { dueOn: '2027-01-12' }, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('requires owner input when the agreement has no due date', async () => {
      await expect(
        service.issueMilestone('ms-1', {}, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('rejects an override that disagrees with the agreed due date', async () => {
      tx.milestone.findUnique.mockResolvedValue({
        ...milestoneBase,
        agreedDueOn: new Date('2027-01-12T00:00:00.000Z'),
      });

      await expect(
        service.issueMilestone('ms-1', { dueOn: '2027-01-13' }, 'user-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.invoice.create).not.toHaveBeenCalled();
    });

    it('locks first, then creates one exact invoice from the milestone agreement', async () => {
      tx.invoice.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(
            invoiceRow({
              ...data,
              milestoneId: 'ms-1',
              id: 'invoice-issued',
            }),
          ),
      );

      const result = await service.issueMilestone(
        'ms-1',
        { dueOn: '2027-01-12' },
        'user-1',
      );

      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.milestone.findUnique.mock.invocationCallOrder[0] as number,
      );
      expect(tx.invoice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          clientId: dto.clientId,
          milestoneId: 'ms-1',
          issuerName: 'Demo Workspace',
          clientName: 'Studio Demo',
          amountIdr: 2400000n,
          dueOn: new Date('2027-01-12T00:00:00.000Z'),
          status: 'OPEN',
        }) as unknown,
        select: expect.objectContaining({ shareToken: true }) as unknown,
      });
      expect(result).toMatchObject({
        id: 'invoice-issued',
        milestoneId: 'ms-1',
        amountIdr: '2400000',
        dueOn: '2027-01-12',
        status: 'OPEN',
      });
      expect(result.shareUrl).toMatch(/^https:\/\/tagihin\.test\/invoices\//);
    });

    it('uses an agreed due date when the body omits or repeats it', async () => {
      tx.milestone.findUnique.mockResolvedValue({
        ...milestoneBase,
        trigger: 'DATE',
        readyOn: new Date('2026-01-01T00:00:00.000Z'),
        progressConfirmedAt: null,
        agreedDueOn: new Date('2027-01-12T00:00:00.000Z'),
      });
      tx.invoice.create.mockResolvedValue(
        invoiceRow({
          id: 'invoice-issued',
          milestoneId: 'ms-1',
          dueOn: new Date('2027-01-12T00:00:00.000Z'),
          amountIdr: 2400000n,
        }),
      );

      await service.issueMilestone('ms-1', {}, 'user-1');
      await service.issueMilestone('ms-1', { dueOn: '2027-01-12' }, 'user-1');

      expect(tx.invoice.create).toHaveBeenCalledTimes(2);
      for (const [call] of tx.invoice.create.mock.calls as [
        { data: { dueOn: Date } },
      ][]) {
        expect(call.data.dueOn).toEqual(new Date('2027-01-12T00:00:00.000Z'));
      }
    });
  });
});
