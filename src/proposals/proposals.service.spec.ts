import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import {
  computeEligibilityKey,
  normalizeIssuanceBody,
  replaceSharePlaceholder,
  SHARE_URL_PLACEHOLDER,
} from './proposal.helper.js';
import { ProposalsService, mapProposal } from './proposals.service.js';
import { EmailHandoffService } from './email-handoff.service.js';

const milestoneId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const workspaceId = '33333333-3333-4333-8333-333333333333';
const clientId = '44444444-4444-4444-8444-444444444444';

describe('proposal helpers', () => {
  it('binds eligibility keys to the reviewed content and effective due date', () => {
    const base = {
      equivalenceKey: 'eq',
      dueOn: null,
      recipientEmail: 'client@example.test',
      emailSubject: 'Invoice',
      emailBody: 'Body',
    };
    expect(computeEligibilityKey(base)).toBe(
      computeEligibilityKey({ ...base }),
    );
    expect(computeEligibilityKey(base)).not.toBe(
      computeEligibilityKey({ ...base, dueOn: '2027-01-12' }),
    );
    expect(computeEligibilityKey(base)).not.toBe(
      computeEligibilityKey({ ...base, emailBody: 'Edited' }),
    );
  });

  it('keeps one reviewed share-link placeholder and strips model-supplied URLs', () => {
    const normalized = normalizeIssuanceBody(
      'Pay here https://evil.example.test/pay now',
    );
    expect(normalized).not.toContain('evil.example.test');
    expect(normalized).toContain(SHARE_URL_PLACEHOLDER);
    expect(
      replaceSharePlaceholder(
        normalized,
        'https://tagihin.test/invoices/token',
      ),
    ).toContain('https://tagihin.test/invoices/token');
  });
});

describe('Proposal due-date projection', () => {
  const row = (overrides: Record<string, unknown> = {}) =>
    ({
      id: 'proposal-1',
      workspaceId,
      milestoneId,
      invoiceId: null,
      approvedById: null,
      approvedAt: null,
      approvedVersion: null,
      currentVersion: 1,
      equivalenceKey: 'eq',
      type: 'ISSUE_INVOICE',
      status: 'PENDING',
      dispatchClaimedAt: null,
      providerEmailId: null,
      createdAt: new Date('2026-12-17T02:00:00.000Z'),
      milestone: { agreedDueOn: null },
      revisions: [
        {
          version: 1,
          reason: 'Ready',
          facts: [],
          eligibilityKey: 'elig',
          dueOn: null,
          recipientEmail: 'client@example.test',
          emailSubject: 'Invoice',
          emailBody: 'Please pay {{shareUrl}}',
        },
      ],
      ...overrides,
    }) as unknown as Parameters<typeof mapProposal>[0];

  it('marks issuance without agreed date as missing and editable', () => {
    expect(mapProposal(row())).toMatchObject({
      dueOn: null,
      dueOnSource: 'MISSING',
      dueOnEditable: true,
      canApprove: false,
    });
  });

  it('marks an owner-entered date as still editable while pending', () => {
    expect(
      mapProposal(
        row({
          revisions: [
            {
              version: 1,
              reason: 'Ready',
              facts: [],
              eligibilityKey: 'elig',
              dueOn: new Date('2027-01-12T00:00:00.000Z'),
              recipientEmail: 'client@example.test',
              emailSubject: 'Invoice',
              emailBody: 'Please pay {{shareUrl}}',
            },
          ],
        }),
      ),
    ).toMatchObject({
      dueOn: '2027-01-12',
      dueOnSource: 'OWNER',
      dueOnEditable: true,
      canApprove: true,
    });
  });

  it('locks an agreed due date and reports non-issuance proposals without a due-date source', () => {
    expect(
      mapProposal(
        row({
          status: 'EXECUTED',
          milestone: { agreedDueOn: new Date('2027-01-12T00:00:00.000Z') },
          revisions: [
            {
              version: 1,
              reason: 'Ready',
              facts: [],
              eligibilityKey: 'elig',
              dueOn: new Date('2027-01-12T00:00:00.000Z'),
              recipientEmail: 'client@example.test',
              emailSubject: 'Invoice',
              emailBody: 'Please pay {{shareUrl}}',
            },
          ],
        }),
      ),
    ).toMatchObject({
      dueOnSource: 'AGREED',
      dueOnEditable: false,
    });
    expect(
      mapProposal(row({ type: 'SEND_REMINDER', milestoneId: null })),
    ).toMatchObject({ dueOnSource: null, dueOnEditable: false });
  });
});

describe('ProposalsService.admitCandidate', () => {
  let service: ProposalsService;
  let tx: {
    $queryRaw: Mock;
    milestone: { findUnique: Mock };
    invoice: { findUnique: Mock };
    proposal: { findFirst: Mock; create: Mock; findUniqueOrThrow: Mock };
    auditEvent: { create: Mock };
  };
  let prisma: { $transaction: Mock };

  beforeEach(async () => {
    tx = {
      $queryRaw: vi.fn(),
      milestone: { findUnique: vi.fn() },
      invoice: { findUnique: vi.fn() },
      proposal: {
        findFirst: vi.fn(),
        create: vi.fn(),
        findUniqueOrThrow: vi.fn(),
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
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProposalsService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: WorkspacesService,
          useValue: { requireOwnedWorkspace: vi.fn() },
        },
        {
          provide: EmailHandoffService,
          useValue: { dispatchApproved: vi.fn() },
        },
      ],
    }).compile();
    service = moduleRef.get(ProposalsService);
  });

  const candidate = (overrides: Record<string, unknown> = {}) => ({
    type: 'ISSUE_INVOICE' as const,
    targetId: milestoneId,
    facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
    reason: 'Milestone is ready to bill',
    emailDraft: {
      subject: 'Invoice ready',
      body: 'Please pay at https://agent.example.test/pay',
    },
    ...overrides,
  });

  const readyMilestone = (overrides: Record<string, unknown> = {}) => ({
    id: milestoneId,
    projectId: '55555555-5555-4555-8555-555555555555',
    label: 'Revision',
    amountIdr: 2400000n,
    trigger: 'PROGRESS',
    readyOn: null,
    progressCondition: 'Revision confirmed',
    progressConfirmedAt: new Date('2026-12-17T00:00:00.000Z'),
    agreedDueOn: null,
    invoice: null,
    project: {
      clientId,
      client: {
        displayName: 'Studio Demo',
        email: 'studio@example.test',
        workspaceId,
      },
    },
    ...overrides,
  });

  const createdRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'proposal-1',
    workspaceId,
    milestoneId,
    invoiceId: null,
    approvedById: null,
    approvedAt: null,
    approvedVersion: null,
    currentVersion: 1,
    equivalenceKey: 'eq',
    type: 'ISSUE_INVOICE',
    status: 'PENDING',
    dispatchClaimedAt: null,
    providerEmailId: null,
    createdAt: new Date('2026-12-17T02:00:00.000Z'),
    revisions: [
      {
        version: 1,
        reason: 'Milestone is ready to bill',
        facts: [
          {
            kind: 'MILESTONE',
            recordId: milestoneId,
            summary: 'Revision (2400000 IDR, READY)',
          },
        ],
        eligibilityKey: 'elig',
        dueOn: null,
        recipientEmail: 'studio@example.test',
        emailSubject: 'Invoice ready',
        emailBody: `Please pay at\n\n${SHARE_URL_PLACEHOLDER}`,
      },
    ],
    ...overrides,
  });

  it('discards a blocked milestone without creating a proposal', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: milestoneId }]);
    tx.milestone.findUnique.mockResolvedValue(
      readyMilestone({ progressConfirmedAt: null }),
    );

    const result = await service.admitCandidate(workspaceId, candidate());

    expect(result).toEqual({ status: 'stale' });
    expect(tx.proposal.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it('rejects candidate facts that do not belong to the workspace', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: milestoneId }]);
    tx.milestone.findUnique.mockResolvedValue(readyMilestone());
    tx.milestone.findUnique.mockResolvedValueOnce(readyMilestone());
    // resolveAuthoritativeFact reads the same milestone row with a narrower select.
    tx.milestone.findUnique.mockResolvedValueOnce(
      readyMilestone({
        project: { client: { workspaceId: 'other-workspace' } },
      }),
    );

    const result = await service.admitCandidate(workspaceId, candidate());

    expect(result).toEqual({ status: 'stale' });
    expect(tx.proposal.create).not.toHaveBeenCalled();
  });

  it('creates one pending proposal with immutable version 1 and reviewed placeholder email', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: milestoneId }]);
    tx.milestone.findUnique
      .mockResolvedValueOnce(readyMilestone())
      .mockResolvedValueOnce({
        id: milestoneId,
        label: 'Revision',
        amountIdr: 2400000n,
        trigger: 'PROGRESS',
        readyOn: null,
        progressConfirmedAt: new Date('2026-12-17T00:00:00.000Z'),
        invoice: null,
        project: { client: { workspaceId } },
      });
    tx.proposal.findFirst.mockResolvedValue(null);
    tx.proposal.create.mockResolvedValue({ id: 'proposal-1' });
    tx.auditEvent.create.mockResolvedValue({ id: 'audit-1' });
    tx.proposal.findUniqueOrThrow.mockResolvedValue(createdRow());

    const result = await service.admitCandidate(workspaceId, candidate());

    expect(result.status).toBe('created');
    const createArg = tx.proposal.create.mock.calls[0]?.[0] as {
      data: {
        status: string;
        revisions: {
          create: {
            version: number;
            dueOn: unknown;
            emailBody: string;
            eligibilityKey: string;
          };
        };
      };
    };
    expect(createArg.data.status).toBe('PENDING');
    expect(createArg.data.revisions.create.version).toBe(1);
    expect(createArg.data.revisions.create.dueOn).toBeNull();
    expect(createArg.data.revisions.create.emailBody).toContain(
      SHARE_URL_PLACEHOLDER,
    );
    expect(createArg.data.revisions.create.emailBody).not.toContain(
      'agent.example.test',
    );
    expect(tx.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId,
        proposalId: 'proposal-1',
        actorKind: 'AGENT',
        action: 'PROPOSAL_CREATED',
        version: 1,
      }) as unknown,
      select: { id: true },
    });
  });

  it('returns an existing pending duplicate without writing', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: milestoneId }]);
    tx.milestone.findUnique
      .mockResolvedValueOnce(readyMilestone())
      .mockResolvedValueOnce({
        id: milestoneId,
        label: 'Revision',
        amountIdr: 2400000n,
        trigger: 'PROGRESS',
        readyOn: null,
        progressConfirmedAt: new Date('2026-12-17T00:00:00.000Z'),
        invoice: null,
        project: { client: { workspaceId } },
      });
    tx.proposal.findFirst.mockResolvedValue({ id: 'existing-proposal' });

    const result = await service.admitCandidate(workspaceId, candidate());

    expect(result).toEqual({ status: 'duplicate' });
    expect(tx.proposal.create).not.toHaveBeenCalled();
  });

  it('suppresses a reminder with the same fingerprint after a terminal outcome', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: invoiceId }]);
    const invoice = {
      id: invoiceId,
      reference: 'INV-1',
      clientId,
      milestoneId: null,
      amountIdr: 1800000n,
      dueOn: new Date('2020-01-05T00:00:00.000Z'),
      status: 'OPEN',
      payment: null,
      promises: [],
      client: {
        displayName: 'Studio Demo',
        email: 'studio@example.test',
        workspaceId,
      },
    };
    tx.invoice.findUnique.mockResolvedValueOnce(invoice).mockResolvedValueOnce({
      id: invoiceId,
      reference: 'INV-1',
      amountIdr: 1800000n,
      dueOn: new Date('2020-01-05T00:00:00.000Z'),
      status: 'OPEN',
      client: { workspaceId },
    });
    tx.proposal.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'skipped-proposal' });

    const result = await service.admitCandidate(workspaceId, {
      type: 'SEND_REMINDER',
      targetId: invoiceId,
      facts: [{ kind: 'INVOICE', recordId: invoiceId }],
      reason: 'Invoice is overdue',
    });

    expect(result).toEqual({ status: 'suppressed' });
    expect(tx.proposal.create).not.toHaveBeenCalled();
  });
});
