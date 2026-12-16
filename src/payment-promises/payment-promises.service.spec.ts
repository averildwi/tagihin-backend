import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { PaymentPromisesService } from './payment-promises.service.js';

const invoiceId = '11111111-1111-4111-8111-111111111111';

describe('PaymentPromisesService.create', () => {
  let service: PaymentPromisesService;
  let prisma: { $transaction: Mock };
  let tx: {
    $queryRaw: Mock;
    invoice: { findUnique: Mock };
    paymentPromise: { create: Mock };
    auditEvent: { create: Mock };
  };
  let proposals: { cancelInvoiceReminderProposalsTx: Mock };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: invoiceId }]),
      invoice: {
        findUnique: vi.fn().mockResolvedValue({
          id: invoiceId,
          client: { workspaceId: 'ws-1' },
        }),
      },
      paymentPromise: {
        create: vi.fn().mockResolvedValue({
          id: 'promise-1',
          invoiceId,
          promisedOn: new Date('2027-01-07T00:00:00.000Z'),
          note: 'Client expects to pay Friday',
          createdAt: new Date('2026-12-17T03:00:00.000Z'),
        }),
      },
      auditEvent: { create: vi.fn() },
    };
    prisma = {
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    proposals = { cancelInvoiceReminderProposalsTx: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentPromisesService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: WorkspacesService,
          useValue: {
            requireOwnedWorkspace: vi
              .fn()
              .mockResolvedValue({ id: 'ws-1', displayName: 'Demo' }),
          },
        },
        { provide: ProposalsService, useValue: proposals },
      ],
    }).compile();
    service = moduleRef.get(PaymentPromisesService);
  });

  it('throws NotFoundException when the invoice lock finds no row', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      service.create(invoiceId, { promisedOn: '2027-01-07' }, 'user-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.paymentPromise.create).not.toHaveBeenCalled();
  });

  it('rejects a foreign invoice without writing', async () => {
    tx.invoice.findUnique.mockResolvedValue({
      id: invoiceId,
      client: { workspaceId: 'ws-other' },
    });

    await expect(
      service.create(invoiceId, { promisedOn: '2027-01-07' }, 'user-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.paymentPromise.create).not.toHaveBeenCalled();
  });

  it('records the promise, audits it, cancels stale reminders and leaves invoice fields untouched', async () => {
    const result = await service.create(
      invoiceId,
      {
        promisedOn: '2027-01-07',
        note: 'Client expects to pay Friday',
      },
      'user-1',
    );

    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.invoice.findUnique.mock.invocationCallOrder[0] as number,
    );
    expect(tx.paymentPromise.create).toHaveBeenCalledWith({
      data: {
        invoiceId,
        promisedOn: new Date('2027-01-07T00:00:00.000Z'),
        note: 'Client expects to pay Friday',
      },
      select: expect.any(Object) as unknown,
    });
    expect(tx.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: 'ws-1',
        proposalId: null,
        actorUserId: 'user-1',
        actorKind: 'OWNER',
        action: 'PAYMENT_PROMISE_RECORDED',
      }) as unknown,
      select: { id: true },
    });
    expect(proposals.cancelInvoiceReminderProposalsTx).toHaveBeenCalledWith(
      tx,
      'ws-1',
      invoiceId,
    );
    expect(result).toEqual({
      id: 'promise-1',
      invoiceId,
      promisedOn: '2027-01-07',
      note: 'Client expects to pay Friday',
      createdAt: '2026-12-17T03:00:00.000Z',
    });
  });
});
