import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { Mock } from 'vitest';
import { parseDateOnly } from '../common/helpers/date.helper.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailHandoffService } from './email-handoff.service.js';
import { computeEligibilityKey } from './proposal.helper.js';
import {
  RESEND_TRANSPORT,
  type ResendHttpRequest,
} from './resend-transport.js';

const proposalId = '11111111-1111-4111-8111-111111111111';
const invoiceId = '22222222-2222-4222-8222-222222222222';
const workspaceId = '33333333-3333-4333-8333-333333333333';
const milestoneId = '44444444-4444-4444-8444-444444444444';
const shareToken = 'a'.repeat(43);

describe('EmailHandoffService.dispatchApproved', () => {
  let service: EmailHandoffService;
  let transport: { send: Mock; calls: ResendHttpRequest[] };
  let prisma: { proposal: { findUnique: Mock }; $transaction: Mock };
  let tx: {
    $queryRaw: Mock;
    proposal: { findUnique: Mock; updateMany: Mock };
    invoice: { findUnique: Mock };
    auditEvent: { create: Mock };
  };

  const proposalRow = (overrides: Record<string, unknown> = {}) => {
    const emailBody = 'Please find the invoice: {{shareUrl}}';
    return {
      id: proposalId,
      workspaceId,
      milestoneId,
      invoiceId,
      type: 'ISSUE_INVOICE',
      status: 'APPROVED',
      approvedById: 'user-1',
      approvedAt: new Date(),
      approvedVersion: 1,
      currentVersion: 1,
      equivalenceKey: 'eq',
      dispatchClaimedAt: new Date(),
      revisions: [
        {
          version: 1,
          dueOn: parseDateOnly('2027-01-12'),
          recipientEmail: 'client@example.test',
          emailSubject: 'Invoice ready',
          emailBody,
          eligibilityKey: computeEligibilityKey({
            equivalenceKey: 'eq',
            dueOn: '2027-01-12',
            recipientEmail: 'client@example.test',
            emailSubject: 'Invoice ready',
            emailBody,
          }),
        },
      ],
      ...overrides,
    };
  };

  const invoiceRow = (overrides: Record<string, unknown> = {}) => ({
    id: invoiceId,
    status: 'OPEN',
    dueOn: parseDateOnly('2027-01-12'),
    shareToken,
    milestoneId,
    reference: 'INV-1',
    client: { email: 'client@example.test', workspaceId },
    payment: null,
    promises: [],
    ...overrides,
  });

  beforeEach(async () => {
    transport = {
      calls: [],
      send: vi.fn((request: ResendHttpRequest) => {
        transport.calls.push(request);
        return Promise.resolve({ status: 200, body: { id: 'email-1' } });
      }),
    };
    tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'row' }]),
      proposal: {
        findUnique: vi.fn().mockResolvedValue(proposalRow()),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      invoice: { findUnique: vi.fn().mockResolvedValue(invoiceRow()) },
      auditEvent: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prisma = {
      proposal: {
        findUnique: vi.fn().mockResolvedValue({ invoiceId }),
      },
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        EmailHandoffService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) =>
              key === 'RESEND_API_KEY'
                ? 'resend-key'
                : key === 'MAIL_FROM'
                  ? 'Tagihin <billing@example.test>'
                  : 'https://tagihin.test',
          },
        },
        { provide: RESEND_TRANSPORT, useValue: transport },
      ],
    }).compile();
    service = moduleRef.get(EmailHandoffService);
  });

  it('sends one bounded message and records EXECUTED with the provider id', async () => {
    const outcome = await service.dispatchApproved(proposalId, 1);

    expect(outcome).toBe('EXECUTED');
    expect(transport.calls).toHaveLength(1);
    const request = transport.calls[0];
    expect(request?.url).toBe('https://api.resend.com/emails');
    expect(request?.headers.Authorization).toBe('Bearer resend-key');
    expect(request?.headers['Idempotency-Key']).toBe(
      `tagihin-proposal-${proposalId}-v1`,
    );
    expect(request?.timeoutMs).toBe(5_000);
    const body = JSON.parse(request?.body ?? '{}') as {
      from: string;
      to: string[];
      subject: string;
      text: string;
    };
    expect(body.to).toEqual(['client@example.test']);
    expect(body.text).toContain(`https://tagihin.test/invoices/${shareToken}`);
    expect(tx.proposal.updateMany).toHaveBeenCalledWith({
      where: { id: proposalId, status: 'APPROVED', approvedVersion: 1 },
      data: { status: 'EXECUTED', providerEmailId: 'email-1' },
    });
    expect(tx.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        proposalId,
        action: 'EMAIL_DISPATCHED',
        version: 1,
        outcome: 'EXECUTED',
      }) as unknown,
      select: { id: true },
    });
  });

  it.each([
    ['confirmed provider rejection', 422, { id: 'ignored' }, 'FAILED'],
    ['timeout-style provider error', 500, {}, 'UNCONFIRMED'],
    ['429 throttling', 429, {}, 'UNCONFIRMED'],
    ['2xx without a provider id', 200, {}, 'UNCONFIRMED'],
  ])(
    'records %s truthfully',
    async (_label, status, responseBody, expected) => {
      transport.send.mockResolvedValue({ status, body: responseBody });

      const outcome = await service.dispatchApproved(proposalId, 1);

      expect(outcome).toBe(expected);
      expect(tx.proposal.updateMany).toHaveBeenCalledWith({
        where: { id: proposalId, status: 'APPROVED', approvedVersion: 1 },
        data: { status: expected },
      });
    },
  );

  it('records UNCONFIRMED when the transport throws without retrying', async () => {
    transport.send.mockRejectedValue(new Error('socket timeout'));

    const outcome = await service.dispatchApproved(proposalId, 1);

    expect(outcome).toBe('UNCONFIRMED');
    expect(transport.calls).toHaveLength(0);
    expect(tx.proposal.updateMany).toHaveBeenCalledWith({
      where: { id: proposalId, status: 'APPROVED', approvedVersion: 1 },
      data: { status: 'UNCONFIRMED' },
    });
  });

  it('does not start a handoff after the grace period', async () => {
    tx.proposal.findUnique.mockResolvedValue(
      proposalRow({
        dispatchClaimedAt: new Date(Date.now() - 3 * 60_000),
      }),
    );

    const outcome = await service.dispatchApproved(proposalId, 1);

    expect(outcome).toBe('APPROVED');
    expect(transport.send).not.toHaveBeenCalled();
    expect(tx.proposal.updateMany).not.toHaveBeenCalled();
  });

  it('does not send when payment already cancelled the claimed proposal', async () => {
    tx.proposal.findUnique.mockResolvedValue(
      proposalRow({ status: 'CANCELLED' }),
    );

    const outcome = await service.dispatchApproved(proposalId, 1);

    expect(outcome).toBe('CANCELLED');
    expect(transport.send).not.toHaveBeenCalled();
    expect(tx.proposal.updateMany).not.toHaveBeenCalled();
  });

  it('cancels a stale approved revision before contacting the provider', async () => {
    tx.invoice.findUnique.mockResolvedValue(
      invoiceRow({ dueOn: parseDateOnly('2027-01-13') }),
    );

    const outcome = await service.dispatchApproved(proposalId, 1);

    expect(outcome).toBe('CANCELLED');
    expect(transport.send).not.toHaveBeenCalled();
    expect(tx.proposal.updateMany).toHaveBeenCalledWith({
      where: { id: proposalId, status: 'APPROVED', approvedVersion: 1 },
      data: { status: 'CANCELLED' },
    });
  });
});
