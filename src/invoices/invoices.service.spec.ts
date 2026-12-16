import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { InvoicesService } from './invoices.service.js';

describe('InvoicesService.createOneOff', () => {
  let service: InvoicesService;
  let prisma: {
    client: { findUnique: Mock };
    invoice: { create: Mock };
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    prisma = {
      client: { findUnique: vi.fn() },
      invoice: { create: vi.fn() },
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
      ({
        data,
      }: {
        data: {
          reference: string;
          shareToken: string;
          issuerName: string;
          clientName: string;
          amountIdr: bigint;
          dueOn: Date;
          status: 'OPEN';
        };
      }) =>
        Promise.resolve({
          id: 'invoice-1',
          clientId: dto.clientId,
          milestoneId: null,
          reference: data.reference,
          shareToken: data.shareToken,
          amountIdr: data.amountIdr,
          dueOn: data.dueOn,
          status: data.status,
          createdAt: new Date('2026-12-16T00:00:00.000Z'),
        }),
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
