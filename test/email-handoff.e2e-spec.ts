import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { parseDateOnly } from '../src/common/helpers/date.helper.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DispatchSweepService } from '../src/proposals/dispatch-sweep.service.js';
import { EmailHandoffService } from '../src/proposals/email-handoff.service.js';
import { RESEND_TRANSPORT } from '../src/proposals/resend-transport.js';
import type {
  ResendHttpRequest,
  ResendHttpResponse,
  ResendTransport,
} from '../src/proposals/resend-transport.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

class ControlledResendTransport implements ResendTransport {
  calls: ResendHttpRequest[] = [];
  handler: (request: ResendHttpRequest) => Promise<ResendHttpResponse> = () =>
    Promise.resolve({ status: 200, body: { id: 'email-1' } });

  send(request: ResendHttpRequest): Promise<ResendHttpResponse> {
    this.calls.push(request);
    return this.handler(request);
  }
}

describe('Approved email handoff (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let handoff: EmailHandoffService;
  let sweep: DispatchSweepService;
  let resend: ControlledResendTransport;
  let http: App;
  const prefix = 'email-handoff-e2e-';

  beforeAll(async () => {
    resend = new ControlledResendTransport();
    ({ app } = await createApp((builder) =>
      builder.overrideProvider(RESEND_TRANSPORT).useValue(resend),
    ));
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    proposals = app.get(ProposalsService);
    handoff = app.get(EmailHandoffService);
    sweep = app.get(DispatchSweepService);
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
      workspaceName: 'Handoff Workspace',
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
              label: 'Ready milestone',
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
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Handoff Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2020-01-05'),
        status: 'OPEN',
      },
      select: { id: true },
    });
    const token = await signIn(http, owner.email, owner.password);
    return {
      owner,
      workspace: owner.workspace,
      client,
      project,
      milestone,
      invoice,
      token,
    };
  }

  const approve = (token: string, proposalId: string, version: number) =>
    request(http)
      .post(`/api/proposals/${proposalId}/approve`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ version });

  async function issueProposal(
    workspaceId: string,
    milestoneId: string,
  ): Promise<string> {
    const created = await proposals.admitCandidate(workspaceId, {
      type: 'ISSUE_INVOICE',
      targetId: milestoneId,
      facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
      reason: 'Milestone is ready to bill',
    });
    if (created.status !== 'created') throw new Error('proposal not created');
    return created.proposalId;
  }

  it('records a confirmed failure and preserves the issued invoice without retrying', async () => {
    const { workspace, milestone, token } = await ownerWithData();
    const created = await proposals.admitCandidate(workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: milestone.id,
      facts: [{ kind: 'MILESTONE', recordId: milestone.id }],
      reason: 'Milestone is ready to bill',
    });
    if (created.status !== 'created') throw new Error('proposal not created');
    await request(http)
      .post(`/api/proposals/${created.proposalId}/revise`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ version: 1, dueOn: '2027-01-12' })
      .expect(200);

    resend.handler = () => Promise.resolve({ status: 422, body: {} });
    const approved = await approve(token, created.proposalId, 2).expect(200);
    const body = approved.body as {
      data: {
        outcome: string;
        invoiceId: string;
        proposal: { status: string };
      };
    };
    expect(body.data.outcome).toBe('FAILED');
    expect(body.data.proposal.status).toBe('FAILED');
    expect(resend.calls).toHaveLength(1);
    const invoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: body.data.invoiceId },
      select: { status: true, shareToken: true },
    });
    expect(invoice.status).toBe('OPEN');
    await request(http)
      .get(`/api/public-invoices/${invoice.shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);

    const replay = await approve(token, created.proposalId, 2).expect(200);
    expect(replay.body).toMatchObject({
      data: { outcome: 'FAILED', proposal: { status: 'FAILED' } },
    });
    expect(resend.calls).toHaveLength(1);
  });

  it('marks ambiguous provider outcomes UNCONFIRMED without replaying the claim', async () => {
    const { workspace, milestone, token } = await ownerWithData();
    const created = await proposals.admitCandidate(workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: milestone.id,
      facts: [{ kind: 'MILESTONE', recordId: milestone.id }],
      reason: 'Milestone is ready to bill',
    });
    if (created.status !== 'created') throw new Error('proposal not created');
    await request(http)
      .post(`/api/proposals/${created.proposalId}/revise`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ version: 1, dueOn: '2027-01-12' })
      .expect(200);

    resend.handler = () => Promise.reject(new Error('socket timeout'));
    const approved = await approve(token, created.proposalId, 2).expect(200);
    expect(approved.body).toMatchObject({
      data: { outcome: 'UNCONFIRMED', proposal: { status: 'UNCONFIRMED' } },
    });
    expect(resend.calls).toHaveLength(1);
    expect(
      await prisma.invoice.count({ where: { milestoneId: milestone.id } }),
    ).toBe(1);
    const replay = await approve(token, created.proposalId, 2).expect(200);
    expect(replay.body).toMatchObject({
      data: { outcome: 'UNCONFIRMED', proposal: { status: 'UNCONFIRMED' } },
    });
    expect(resend.calls).toHaveLength(1);
  });

  it('does not send when payment wins before handoff and marks abandoned claims UNCONFIRMED via sweep', async () => {
    const { owner, workspace, milestone, invoice, token } =
      await ownerWithData();
    const reminder = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: invoice.id,
      facts: [{ kind: 'INVOICE', recordId: invoice.id }],
      reason: 'Invoice is overdue',
    });
    if (reminder.status !== 'created') throw new Error('proposal not created');

    const now = new Date();
    await prisma.proposal.update({
      where: { id: reminder.proposalId },
      data: {
        status: 'APPROVED',
        approvedById: owner.user.id,
        approvedAt: now,
        approvedVersion: 1,
        dispatchClaimedAt: now,
      },
    });
    await request(http)
      .post(`/api/invoices/${invoice.id}/record-transfer`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({
        amountIdr: '1800000',
        paidAt: '2027-01-04T14:12:00+07:00',
      })
      .expect(200);
    expect(await handoff.dispatchApproved(reminder.proposalId, 1)).toBe(
      'CANCELLED',
    );
    expect(resend.calls).toHaveLength(0);

    const pending = await issueProposal(workspace.id, milestone.id);
    const seeded = await prisma.proposal.findUniqueOrThrow({
      where: { id: pending },
      select: { currentVersion: true, milestoneId: true },
    });
    await prisma.proposal.update({
      where: { id: pending },
      data: {
        status: 'APPROVED',
        approvedById: owner.user.id,
        approvedAt: new Date(Date.now() - 5 * 60_000),
        approvedVersion: seeded.currentVersion,
        dispatchClaimedAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    expect(await handoff.dispatchApproved(pending, seeded.currentVersion)).toBe(
      'APPROVED',
    );
    expect(resend.calls).toHaveLength(0);
    const swept = await sweep.runOnce(new Date());
    expect(swept.swept).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.proposal.findUniqueOrThrow({
        where: { id: pending },
        select: { status: true },
      }),
    ).toEqual({ status: 'UNCONFIRMED' });
    expect(
      await prisma.auditEvent.count({
        where: { proposalId: pending, outcome: 'UNCONFIRMED' },
      }),
    ).toBe(1);
    expect(await sweep.runOnce(new Date())).toEqual({ swept: 0 });
  });

  it('serializes a held handoff with payment into at most one submission', async () => {
    const { owner, workspace, client, token } = await ownerWithData();
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Handoff Workspace',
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
    await prisma.proposal.update({
      where: { id: reminder.proposalId },
      data: {
        status: 'APPROVED',
        approvedById: owner.user.id,
        approvedAt: new Date(),
        approvedVersion: 1,
        dispatchClaimedAt: new Date(),
      },
    });

    let release: (response: ResendHttpResponse) => void = () => undefined;
    let started: () => void = () => undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    resend.handler = () =>
      new Promise<ResendHttpResponse>((resolve) => {
        release = resolve;
        started();
      });

    const handoffPromise = handoff.dispatchApproved(reminder.proposalId, 1);
    await startedPromise;
    const transferPromise = request(http)
      .post(`/api/invoices/${invoice.id}/record-transfer`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({
        amountIdr: '1800000',
        paidAt: '2027-01-04T14:12:00+07:00',
      })
      .then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));
    release({ status: 200, body: { id: `email-${++emailCounter}` } });
    const [outcome, transferRes] = await Promise.all([
      handoffPromise,
      transferPromise,
    ]);

    expect(outcome).toBe('EXECUTED');
    expect(transferRes.status).toBe(200);
    expect(resend.calls).toHaveLength(1);
    expect(
      await prisma.proposal.findUniqueOrThrow({
        where: { id: reminder.proposalId },
        select: { status: true },
      }),
    ).toEqual({ status: 'EXECUTED' });
    expect(
      await prisma.invoice.findUniqueOrThrow({
        where: { id: invoice.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'PAID' });
  }, 45_000);
});
