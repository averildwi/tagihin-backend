import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import {
  formatDateOnly,
  parseDateOnly,
  wibToday,
} from '../src/common/helpers/date.helper.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import {
  XenditPaymentStatus,
  XenditWebhookEvent,
  type XenditPaymentWebhookDto,
} from '../src/payments/dto/xendit-payment-webhook.dto.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

function shiftDate(date: string, days: number): string {
  const value = parseDateOnly(date);
  value.setUTCDate(value.getUTCDate() + days);
  return formatDateOnly(value);
}

describe('Proposal admission and invalidation (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let payments: PaymentsService;
  let http: App;
  const prefix = 'proposal-admission-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    proposals = app.get(ProposalsService);
    payments = app.get(PaymentsService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
    const owned = {
      client: { workspace: { owner: { email: { startsWith: prefix } } } },
    };
    await prisma.auditEvent.deleteMany({
      where: {
        workspace: { owner: { email: { startsWith: prefix } } },
      },
    });
    await prisma.proposalRevision.deleteMany({
      where: {
        proposal: {
          workspace: { owner: { email: { startsWith: prefix } } },
        },
      },
    });
    await prisma.proposal.deleteMany({
      where: {
        workspace: { owner: { email: { startsWith: prefix } } },
      },
    });
    await prisma.payment.deleteMany({ where: { invoice: owned } });
    await prisma.paymentEvent.deleteMany({
      where: { qrRequest: { invoice: owned } },
    });
    await prisma.qrRequest.deleteMany({ where: { invoice: owned } });
    await prisma.invoice.deleteMany({ where: owned });
    await prisma.milestone.deleteMany({
      where: {
        project: {
          client: { workspace: { owner: { email: { startsWith: prefix } } } },
        },
      },
    });
    await prisma.project.deleteMany({
      where: {
        client: { workspace: { owner: { email: { startsWith: prefix } } } },
      },
    });
    await prisma.client.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.workspace.deleteMany({
      where: { owner: { email: { startsWith: prefix } } },
    });
    await prisma.user.deleteMany({
      where: { email: { startsWith: prefix } },
    });
    await app.close();
  });

  async function ownerWithWorkspace() {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName: 'Proposal Workspace',
    });
    if (!owner.workspace) throw new Error('workspace not provisioned');
    const client = await prisma.client.create({
      data: {
        workspaceId: owner.workspace.id,
        displayName: 'Studio Demo',
        email: 'studio@example.test',
      },
      select: { id: true },
    });
    const token = await signIn(http, owner.email, owner.password);
    return { owner, workspace: owner.workspace, client, token };
  }

  it('cancels a pending issuance proposal when the milestone is billed manually and a stale re-check inserts nothing', async () => {
    const { workspace, client, token } = await ownerWithWorkspace();
    const today = wibToday();
    const project = await prisma.project.create({
      data: {
        clientId: client.id,
        title: 'Website',
        milestones: {
          create: [
            {
              label: 'Ready',
              amountIdr: 2400000n,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, -1)),
            },
          ],
        },
      },
      select: { id: true, milestones: { select: { id: true } } },
    });
    const milestone = project.milestones[0];
    if (!milestone) throw new Error('milestone missing');
    const candidate = {
      type: 'ISSUE_INVOICE' as const,
      targetId: milestone.id,
      facts: [{ kind: 'MILESTONE', recordId: milestone.id }],
      reason: 'Milestone is ready to bill',
      emailDraft: {
        subject: 'Invoice ready',
        body: 'Please find the invoice: https://agent.example.test/pay',
      },
    };

    const first = await proposals.admitCandidate(workspace.id, candidate);
    expect(first.status).toBe('created');
    const duplicate = await proposals.admitCandidate(workspace.id, candidate);
    expect(duplicate.status).toBe('duplicate');
    expect(
      await prisma.proposal.count({
        where: { workspaceId: workspace.id, milestoneId: milestone.id },
      }),
    ).toBe(1);

    const issueRes = await request(http)
      .post(`/api/milestones/${milestone.id}/issue-invoice`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ dueOn: '2027-01-12' })
      .expect(200);
    expect((issueRes.body as { message: string }).message).toBe(
      'Invoice issued',
    );

    const stored = await prisma.proposal.findFirstOrThrow({
      where: { workspaceId: workspace.id, milestoneId: milestone.id },
      select: { id: true, status: true },
    });
    expect(stored.status).toBe('CANCELLED');
    expect(
      await prisma.auditEvent.count({
        where: { proposalId: stored.id, action: 'PROPOSAL_CANCELLED' },
      }),
    ).toBe(1);

    // Re-evaluation after billing sees INVOICED and cannot create another action.
    const [afterIssue, stale] = await Promise.all([
      proposals.admitCandidate(workspace.id, candidate),
      proposals.admitCandidate(workspace.id, candidate),
    ]);
    expect([afterIssue.status, stale.status]).toEqual(['stale', 'stale']);
    expect(
      await prisma.proposal.count({
        where: { workspaceId: workspace.id, milestoneId: milestone.id },
      }),
    ).toBe(1);
  });

  it('cancels a pending reminder and creates one settlement proposal atomically on verified payment', async () => {
    const { workspace, client } = await ownerWithWorkspace();
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Proposal Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2020-01-05'),
        status: 'OPEN',
      },
      select: { id: true, shareToken: true },
    });
    const reminder = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: invoice.id,
      facts: [{ kind: 'INVOICE', recordId: invoice.id }],
      reason: 'Invoice is overdue',
    });
    expect(reminder.status).toBe('created');

    const providerRequestId = `pr-${randomUUID()}`;
    const merchantReference = `tagihin-qr-${randomUUID()}`;
    await prisma.qrRequest.create({
      data: {
        invoiceId: invoice.id,
        merchantReference,
        providerRequestId,
        status: 'ACTIVE',
        qrString: 'QR-PAYLOAD',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });
    const webhook: XenditPaymentWebhookDto = {
      event: XenditWebhookEvent.PAYMENT_CAPTURE,
      business_id: 'demo-business',
      created: '2027-01-04T07:12:23.731Z',
      data: {
        business_id: 'demo-business',
        payment_id: `py-${randomUUID()}`,
        payment_request_id: providerRequestId,
        reference_id: merchantReference,
        country: 'ID',
        currency: 'IDR',
        channel_code: 'QRIS',
        type: 'PAY',
        capture_method: 'AUTOMATIC',
        status: XenditPaymentStatus.SUCCEEDED,
        request_amount: 1800000,
        captures: [
          {
            capture_id: `cptr-${randomUUID()}`,
            capture_timestamp: '2027-01-04T07:12:37.200Z',
            capture_amount: 1800000,
          },
        ],
      },
    };

    await payments.applyXenditEvent(webhook);
    await payments.applyXenditEvent(webhook);

    const rows = await prisma.proposal.findMany({
      where: { workspaceId: workspace.id, invoiceId: invoice.id },
      select: { type: true, status: true },
      orderBy: { type: 'asc' },
    });
    expect(rows).toEqual([
      { type: 'SEND_REMINDER', status: 'CANCELLED' },
      { type: 'SETTLE_PAYMENT', status: 'PENDING' },
    ]);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { invoiceId: invoice.id },
      select: { status: true },
    });
    expect(payment.status).toBe('DETECTED');
    expect(
      await prisma.auditEvent.count({
        where: {
          workspaceId: workspace.id,
          action: 'PROPOSAL_CREATED',
          proposal: { type: 'SETTLE_PAYMENT' },
        },
      }),
    ).toBe(1);
  });
});
