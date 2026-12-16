import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { ActionQueuesService } from './action-queues.service.js';

describe('ActionQueuesService.current', () => {
  let service: ActionQueuesService;
  let tx: {
    proposal: { findMany: Mock };
    invoice: { findMany: Mock };
    paymentEvent: { findMany: Mock };
    milestone: { findMany: Mock };
  };
  let prisma: { $transaction: Mock };

  beforeEach(async () => {
    tx = {
      proposal: { findMany: vi.fn().mockResolvedValue([]) },
      invoice: { findMany: vi.fn().mockResolvedValue([]) },
      paymentEvent: { findMany: vi.fn().mockResolvedValue([]) },
      milestone: { findMany: vi.fn().mockResolvedValue([]) },
    };
    prisma = {
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ActionQueuesService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: WorkspacesService,
          useValue: {
            requireOwnedWorkspace: vi
              .fn()
              .mockResolvedValue({ id: 'ws-1', displayName: 'Demo' }),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(ActionQueuesService);
  });

  it('scopes all queue queries to the owned workspace in one snapshot', async () => {
    await service.current({ page: 1, limit: 20, skip: 0 }, 'user-1');

    expect(tx.proposal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId: 'ws-1' }) as unknown,
      }),
    );
    expect(tx.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          client: { workspaceId: 'ws-1' },
        }) as unknown,
      }),
    );
    expect(tx.paymentEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          qrRequest: { invoice: { client: { workspaceId: 'ws-1' } } },
        }) as unknown,
      }),
    );
    expect(tx.milestone.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          project: { client: { workspaceId: 'ws-1' } },
        }) as unknown,
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' }),
    );
  });

  it('sorts by reconciliation, payment review, proposal review then bill milestone and deduplicates targets', async () => {
    tx.paymentEvent.findMany.mockResolvedValue([
      {
        id: 'event-1',
        qrRequest: {
          invoice: {
            id: 'invoice-r1',
            reference: 'INV-R1',
            amountIdr: 1800000n,
            dueOn: new Date('2027-01-05T00:00:00.000Z'),
            milestoneId: null,
            milestone: null,
          },
        },
      },
      {
        id: 'event-1',
        qrRequest: {
          invoice: {
            id: 'invoice-r1',
            reference: 'INV-R1',
            amountIdr: 1800000n,
            dueOn: new Date('2027-01-05T00:00:00.000Z'),
            milestoneId: null,
            milestone: null,
          },
        },
      },
    ]);
    tx.invoice.findMany.mockResolvedValue([
      {
        id: 'invoice-pay',
        reference: 'INV-PAY',
        amountIdr: 2000000n,
        dueOn: new Date('2027-01-03T00:00:00.000Z'),
        milestoneId: null,
        milestone: null,
        proposals: [{ id: 'settle-1' }],
      },
    ]);
    tx.proposal.findMany.mockResolvedValue([
      {
        id: 'reminder-1',
        type: 'SEND_REMINDER',
        milestoneId: null,
        invoiceId: 'invoice-pay',
        revisions: [{ dueOn: null }],
        milestone: null,
        invoice: {
          id: 'invoice-pay',
          reference: 'INV-PAY',
          amountIdr: 2000000n,
          dueOn: new Date('2027-01-03T00:00:00.000Z'),
          milestoneId: null,
          milestone: null,
        },
      },
    ]);
    tx.milestone.findMany.mockResolvedValue([
      {
        id: 'milestone-1',
        projectId: 'project-1',
        label: 'Ready milestone',
        amountIdr: 1500000n,
        trigger: 'PROGRESS',
        readyOn: null,
        progressConfirmedAt: new Date(),
        agreedDueOn: new Date('2027-01-10T00:00:00.000Z'),
      },
    ]);

    const result = await service.current(
      { page: 1, limit: 20, skip: 0 },
      'user-1',
    );

    expect(result.meta.total).toBe(4);
    expect(result.data.map((item) => item.kind)).toEqual([
      'RECONCILE_PAYMENT',
      'REVIEW_PAYMENT',
      'REVIEW_PROPOSAL',
      'BILL_MILESTONE',
    ]);
    expect(result.data[1]).toMatchObject({
      proposalId: 'settle-1',
      invoiceId: 'invoice-pay',
      reconciliationStatus: null,
    });
    expect(result.data[0]).toMatchObject({
      eventId: 'event-1',
      reconciliationStatus: 'NEEDS_REVIEW',
      invoiceId: 'invoice-r1',
    });
  });

  it('filters by kind and paginates without changing totals', async () => {
    tx.milestone.findMany.mockResolvedValue([
      {
        id: 'milestone-1',
        projectId: 'project-1',
        label: 'One',
        amountIdr: 1000000n,
        trigger: 'PROGRESS',
        readyOn: null,
        progressConfirmedAt: new Date(),
        agreedDueOn: null,
      },
      {
        id: 'milestone-2',
        projectId: 'project-1',
        label: 'Two',
        amountIdr: 2000000n,
        trigger: 'PROGRESS',
        readyOn: null,
        progressConfirmedAt: new Date(),
        agreedDueOn: null,
      },
    ]);

    const filtered = await service.current(
      { page: 1, limit: 1, skip: 0, kind: 'BILL_MILESTONE' },
      'user-1',
    );
    expect(filtered.meta).toEqual({
      total: 2,
      page: 1,
      limit: 1,
      totalPages: 2,
    });
    expect(filtered.data).toHaveLength(1);
    expect(filtered.data[0]?.kind).toBe('BILL_MILESTONE');
  });
});
