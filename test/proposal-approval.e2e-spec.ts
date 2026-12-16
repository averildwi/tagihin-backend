import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { parseDateOnly } from '../src/common/helpers/date.helper.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RESEND_TRANSPORT } from '../src/proposals/resend-transport.js';
import type {
  ResendHttpRequest,
  ResendHttpResponse,
  ResendTransport,
} from '../src/proposals/resend-transport.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

class RecordingResendTransport implements ResendTransport {
  calls: ResendHttpRequest[] = [];
  handler: (request: ResendHttpRequest) => ResendHttpResponse = () => ({
    status: 200,
    body: { id: 'email-1' },
  });

  send(request: ResendHttpRequest): Promise<ResendHttpResponse> {
    this.calls.push(request);
    return Promise.resolve(this.handler(request));
  }
}

describe('Proposal approval (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let resend: RecordingResendTransport;
  let http: App;
  const prefix = 'proposal-approval-e2e-';

  beforeAll(async () => {
    resend = new RecordingResendTransport();
    ({ app } = await createApp((builder) =>
      builder.overrideProvider(RESEND_TRANSPORT).useValue(resend),
    ));
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    proposals = app.get(ProposalsService);
    http = app.getHttpServer();
  });

  let emailCounter = 0;
  beforeEach(() => {
    resend.calls = [];
    resend.handler = () =>
      Promise.resolve({ status: 200, body: { id: `email-${++emailCounter}` } });
  });

  afterAll(async () => {
    const owned = {
      client: { workspace: { owner: { email: { startsWith: prefix } } } },
    };
    await prisma.auditEvent.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.proposalRevision.deleteMany({
      where: {
        proposal: { workspace: { owner: { email: { startsWith: prefix } } } },
      },
    });
    await prisma.proposal.deleteMany({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    await prisma.paymentPromise.deleteMany({ where: { invoice: owned } });
    await prisma.payment.deleteMany({ where: { invoice: owned } });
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

  async function ownerWithData() {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName: 'Approval Workspace',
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
    const project = await prisma.project.create({
      data: {
        clientId: client.id,
        title: 'Website',
        milestones: {
          create: [
            {
              label: 'Ready no date',
              amountIdr: 2400000n,
              trigger: 'DATE',
              readyOn: parseDateOnly('2020-01-01'),
            },
          ],
        },
      },
      select: { id: true, milestones: { select: { id: true } } },
    });
    const milestone = project.milestones[0];
    if (!milestone) throw new Error('milestone missing');
    const token = await signIn(http, owner.email, owner.password);
    return {
      owner,
      workspace: owner.workspace,
      client,
      project,
      milestone,
      token,
    };
  }

  const approve = (token: string, proposalId: string, body: unknown) =>
    request(http)
      .post(`/api/proposals/${proposalId}/approve`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  it('requires a due date, claims approval once, issues one linked invoice and replays without new writes', async () => {
    const { workspace, client, milestone, token } = await ownerWithData();
    const created = await proposals.admitCandidate(workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: milestone.id,
      facts: [{ kind: 'MILESTONE', recordId: milestone.id }],
      reason: 'Milestone is ready to bill',
    });
    if (created.status !== 'created') throw new Error('proposal not created');

    await approve(token, created.proposalId, { version: 1 }).expect(400);
    await request(http)
      .post(`/api/proposals/${created.proposalId}/revise`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ version: 1, dueOn: '2027-01-12' })
      .expect(200);

    await approve(token, created.proposalId, { version: 1 }).expect(400);
    await approve(token, created.proposalId, { version: null }).expect(400);

    const approved = await approve(token, created.proposalId, {
      version: 2,
    }).expect(200);
    const body = approved.body as {
      message: string;
      data: {
        proposal: Record<string, unknown>;
        invoiceId: string;
        outcome: string;
      };
    };
    expect(body.message).toBe('Proposal processed');
    expect(body.data.outcome).toBe('EXECUTED');
    expect(body.data.proposal).toMatchObject({
      id: created.proposalId,
      status: 'EXECUTED',
      version: 2,
      invoiceId: body.data.invoiceId,
      approvedById: expect.any(String),
    });
    expect(body.data.proposal.approvedAt).toEqual(expect.any(String));

    const invoices = await prisma.invoice.findMany({
      where: { id: body.data.invoiceId },
      select: {
        clientId: true,
        milestoneId: true,
        amountIdr: true,
        dueOn: true,
        status: true,
        issuerName: true,
        clientName: true,
        shareToken: true,
      },
    });
    expect(invoices).toEqual([
      {
        clientId: client.id,
        milestoneId: milestone.id,
        amountIdr: 2400000n,
        dueOn: parseDateOnly('2027-01-12'),
        status: 'OPEN',
        issuerName: 'Approval Workspace',
        clientName: 'Studio Demo',
        shareToken: expect.any(String),
      },
    ]);
    const proposal = await prisma.proposal.findUniqueOrThrow({
      where: { id: created.proposalId },
      select: {
        status: true,
        invoiceId: true,
        approvedById: true,
        approvedVersion: true,
        dispatchClaimedAt: true,
      },
    });
    expect(proposal).toMatchObject({
      status: 'EXECUTED',
      invoiceId: body.data.invoiceId,
      approvedById: expect.any(String),
      approvedVersion: 2,
      dispatchClaimedAt: expect.any(Date),
    });
    expect(resend.calls).toHaveLength(1);
    const sent = JSON.parse(resend.calls[0]?.body ?? '{}') as {
      from: string;
      to: string[];
      subject: string;
      text: string;
    };
    expect(sent.to).toEqual(['studio@example.test']);
    expect(sent.subject).toEqual(expect.any(String));
    expect(sent.text).toContain(
      `http://localhost:3000/invoices/${invoices[0]?.shareToken}`,
    );
    expect(sent.text).not.toContain('{{shareUrl}}');
    expect(resend.calls[0]?.headers['Idempotency-Key']).toBe(
      `tagihin-proposal-${created.proposalId}-v2`,
    );

    const replay = await approve(token, created.proposalId, {
      version: 2,
    }).expect(200);
    expect(replay.body).toMatchObject({
      data: {
        invoiceId: body.data.invoiceId,
        outcome: 'EXECUTED',
        proposal: { status: 'EXECUTED', invoiceId: body.data.invoiceId },
      },
    });
    expect(resend.calls).toHaveLength(1);
    await approve(token, created.proposalId, { version: 1 }).expect(400);
    expect(
      await prisma.invoice.count({ where: { milestoneId: milestone.id } }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { proposalId: created.proposalId, action: 'PROPOSAL_APPROVED' },
      }),
    ).toBe(1);

    const duplicate = await proposals.admitCandidate(workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: milestone.id,
      facts: [{ kind: 'MILESTONE', recordId: milestone.id }],
      reason: 'Milestone is ready to bill',
    });
    expect(duplicate.status).toBe('stale');
    expect(
      await prisma.proposal.count({
        where: { workspaceId: workspace.id, milestoneId: milestone.id },
      }),
    ).toBe(1);
  });

  it('settles detected payment once and rejects foreign or skipped approvals', async () => {
    const first = await ownerWithData();
    const second = await ownerWithData();
    const invoice = await prisma.invoice.create({
      data: {
        clientId: first.client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Approval Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2027-01-05'),
        status: 'PAYMENT_REVIEW',
      },
      select: { id: true },
    });
    const payment = await prisma.payment.create({
      data: {
        invoiceId: invoice.id,
        source: 'XENDIT_TEST',
        status: 'DETECTED',
        amountIdr: 1800000n,
        paidAt: new Date('2027-01-04T07:12:37.200Z'),
      },
      select: { id: true },
    });
    const proposal = await proposals.admitCandidate(first.workspace.id, {
      type: 'SETTLE_PAYMENT',
      targetId: invoice.id,
      facts: [
        { kind: 'INVOICE', recordId: invoice.id },
        { kind: 'PAYMENT', recordId: payment.id },
      ],
      reason: 'Verified payment awaits review',
    });
    if (proposal.status !== 'created') throw new Error('proposal not created');

    await approve(second.token, proposal.proposalId, { version: 1 }).expect(
      403,
    );
    await approve(first.token, '11111111-1111-4111-8111-111111111111', {
      version: 1,
    }).expect(404);

    const res = await approve(first.token, proposal.proposalId, {
      version: 1,
    }).expect(200);
    expect(res.body).toMatchObject({
      data: {
        outcome: 'EXECUTED',
        invoiceId: invoice.id,
        proposal: { status: 'EXECUTED', canApprove: false },
      },
    });
    expect(
      await prisma.invoice.findUniqueOrThrow({
        where: { id: invoice.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'PAID' });
    expect(
      await prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
        select: { status: true, recordedAt: true, recordedById: true },
      }),
    ).toMatchObject({
      status: 'RECORDED',
      recordedAt: expect.any(Date),
      recordedById: first.owner.user.id,
    });
    const replay = await approve(first.token, proposal.proposalId, {
      version: 1,
    }).expect(200);
    expect(replay.body).toMatchObject({
      data: { outcome: 'EXECUTED', proposal: { status: 'EXECUTED' } },
    });
    expect(
      await prisma.auditEvent.count({
        where: { proposalId: proposal.proposalId, action: 'PROPOSAL_EXECUTED' },
      }),
    ).toBe(1);
  });

  it('approves a reminder without creating an invoice and finalizes the email outcome once', async () => {
    const { workspace, client, token } = await ownerWithData();
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Approval Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2020-01-05'),
        status: 'OPEN',
      },
      select: { id: true },
    });
    const reminder = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: invoice.id,
      facts: [{ kind: 'INVOICE', recordId: invoice.id }],
      reason: 'Invoice is overdue',
    });
    if (reminder.status !== 'created') throw new Error('proposal not created');
    const invoiceCountBefore = await prisma.invoice.count();

    const approved = await approve(token, reminder.proposalId, {
      version: 1,
    }).expect(200);
    expect(approved.body).toMatchObject({
      data: {
        outcome: 'EXECUTED',
        invoiceId: invoice.id,
        proposal: { status: 'EXECUTED' },
      },
    });
    expect(await prisma.invoice.count()).toBe(invoiceCountBefore);
    expect(resend.calls).toHaveLength(1);
    const replay = await approve(token, reminder.proposalId, {
      version: 1,
    }).expect(200);
    expect(replay.body).toMatchObject({
      data: { outcome: 'EXECUTED', proposal: { status: 'EXECUTED' } },
    });
    expect(resend.calls).toHaveLength(1);
  });
});
