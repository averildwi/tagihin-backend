import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { AuditEventsService } from './audit-events.service.js';

describe('AuditEventsService.findAll', () => {
  let service: AuditEventsService;
  let tx: {
    auditEvent: { findMany: Mock; count: Mock };
    proposalRevision: { findMany: Mock };
  };
  let prisma: { $transaction: Mock };

  beforeEach(async () => {
    tx = {
      auditEvent: { findMany: vi.fn(), count: vi.fn() },
      proposalRevision: { findMany: vi.fn() },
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
        AuditEventsService,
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
    service = moduleRef.get(AuditEventsService);
  });

  const event = {
    id: 'audit-1',
    proposalId: 'proposal-1',
    actorKind: 'OWNER',
    actorUserId: 'user-1',
    action: 'PROPOSAL_REVISED',
    version: 2,
    outcome: null,
    createdAt: new Date('2026-12-17T04:00:00.000Z'),
  };

  it('scopes the list to the owner workspace and omits revisions without a proposal filter', async () => {
    tx.auditEvent.findMany.mockResolvedValue([event]);
    tx.auditEvent.count.mockResolvedValue(1);

    const result = await service.findAll(
      { page: 1, limit: 20, skip: 0 },
      'user-1',
    );

    expect(tx.auditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: 'ws-1' },
        skip: 0,
        take: 20,
      }),
    );
    expect(tx.proposalRevision.findMany).not.toHaveBeenCalled();
    expect(result.data[0]).toEqual({
      id: 'audit-1',
      proposalId: 'proposal-1',
      actorKind: 'OWNER',
      actorUserId: 'user-1',
      action: 'PROPOSAL_REVISED',
      version: 2,
      outcome: null,
      createdAt: '2026-12-17T04:00:00.000Z',
    });
  });

  it('attaches immutable revision details only when filtering by proposal', async () => {
    tx.auditEvent.findMany.mockResolvedValue([event]);
    tx.auditEvent.count.mockResolvedValue(1);
    tx.proposalRevision.findMany.mockResolvedValue([
      {
        version: 2,
        reason: 'Milestone is ready',
        facts: [
          {
            kind: 'MILESTONE',
            recordId: 'milestone-1',
            summary: 'Revision (2400000 IDR, READY)',
          },
        ],
        dueOn: new Date('2027-01-12T00:00:00.000Z'),
        recipientEmail: 'client@example.test',
        emailSubject: 'Invoice',
        emailBody: 'Body',
      },
    ]);

    const result = await service.findAll(
      {
        page: 1,
        limit: 20,
        skip: 0,
        proposalId: 'proposal-1',
      },
      'user-1',
    );

    expect(tx.auditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: 'ws-1', proposalId: 'proposal-1' },
      }),
    );
    expect(tx.proposalRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { proposalId: 'proposal-1', version: { in: [2] } },
      }),
    );
    expect(result.data[0]?.revision).toMatchObject({
      version: 2,
      dueOn: '2027-01-12',
      recipientEmail: 'client@example.test',
    });
  });
});
