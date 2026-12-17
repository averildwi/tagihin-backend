import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { parseDateOnly } from '../src/common/helpers/date.helper.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ProposalsService } from '../src/proposals/proposals.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

describe('Proposal review and audit (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let http: App;
  const prefix = 'proposal-review-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    proposals = app.get(ProposalsService);
    http = app.getHttpServer();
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
      workspaceName: 'Review Workspace',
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
            {
              label: 'Ready agreed date',
              amountIdr: 1500000n,
              trigger: 'DATE',
              readyOn: parseDateOnly('2020-01-01'),
              agreedDueOn: parseDateOnly('2027-01-12'),
            },
          ],
        },
      },
      select: { id: true, milestones: { select: { id: true, label: true } } },
    });
    const noDate = project.milestones.find(
      (milestone) => milestone.label === 'Ready no date',
    );
    const agreed = project.milestones.find(
      (milestone) => milestone.label === 'Ready agreed date',
    );
    if (!noDate || !agreed) throw new Error('milestones missing');
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Review Workspace',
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
      noDate,
      agreed,
      invoice,
      token,
    };
  }

  const api = (token: string) => ({
    get: (path: string) =>
      request(http)
        .get(path)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`),
    post: (path: string, body: Record<string, unknown>) =>
      request(http)
        .post(path)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`)
        .send(body),
  });

  it('revises the due date into a new immutable version without changing admission identity or sending email', async () => {
    const { workspace, noDate, token } = await ownerWithData();
    const created = await proposals.admitCandidate(workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: noDate.id,
      facts: [{ kind: 'MILESTONE', recordId: noDate.id }],
      reason: 'Milestone is ready to bill',
    });
    if (created.status !== 'created') throw new Error('proposal not created');
    const before = await prisma.proposal.findUniqueOrThrow({
      where: { id: created.proposalId },
      select: { equivalenceKey: true, currentVersion: true },
    });
    expect(created.proposal).toMatchObject({
      version: 1,
      dueOn: null,
      dueOnSource: 'MISSING',
      dueOnEditable: true,
      canApprove: false,
    });

    const client = api(token);
    await client
      .post(`/api/proposals/${created.proposalId}/revise`, { version: 1 })
      .expect(400);
    await client
      .post(`/api/proposals/${created.proposalId}/revise`, {
        version: 1,
        dueOn: null,
      })
      .expect(400);

    const revised = await client
      .post(`/api/proposals/${created.proposalId}/revise`, {
        version: 1,
        dueOn: '2027-01-12',
      })
      .expect(200);
    const body = revised.body as {
      message: string;
      data: Record<string, unknown>;
    };
    expect(body.message).toBe('Proposal revised');
    expect(body.data).toMatchObject({
      id: created.proposalId,
      status: 'PENDING',
      version: 2,
      dueOn: '2027-01-12',
      dueOnSource: 'OWNER',
      dueOnEditable: true,
      canApprove: true,
      milestoneId: noDate.id,
      reason: 'Milestone is ready to bill',
      recipientEmail: 'studio@example.test',
    });

    const after = await prisma.proposal.findUniqueOrThrow({
      where: { id: created.proposalId },
      select: {
        equivalenceKey: true,
        currentVersion: true,
        invoiceId: true,
        revisions: {
          select: {
            version: true,
            dueOn: true,
            emailSubject: true,
            emailBody: true,
          },
          orderBy: { version: 'asc' },
        },
      },
    });
    expect(after.equivalenceKey).toBe(before.equivalenceKey);
    expect(after.currentVersion).toBe(2);
    expect(after.invoiceId).toBeNull();
    expect(after.revisions).toHaveLength(2);
    expect(after.revisions[0]?.version).toBe(1);
    expect(after.revisions[0]?.dueOn).toBeNull();
    expect(after.revisions[1]?.version).toBe(2);
    expect(after.revisions[1]?.dueOn).toEqual(parseDateOnly('2027-01-12'));
    expect(await prisma.invoice.count()).toBe(1);

    await client
      .post(`/api/proposals/${created.proposalId}/revise`, {
        version: 1,
        dueOn: '2027-01-13',
      })
      .expect(400);

    const read = await client
      .get(`/api/proposals/${created.proposalId}`)
      .expect(200);
    expect((read.body as { data: Record<string, unknown> }).data).toMatchObject(
      {
        version: 2,
        dueOn: '2027-01-12',
        dueOnSource: 'OWNER',
        dueOnEditable: true,
        canApprove: true,
      },
    );

    const list = await client
      .get(
        `/api/proposals?status=PENDING&type=ISSUE_INVOICE&milestoneId=${noDate.id}`,
      )
      .expect(200);
    const listBody = list.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(listBody.meta.total).toBe(1);
    expect(listBody.data[0]).toMatchObject({
      id: created.proposalId,
      version: 2,
    });

    const audit = await client
      .get(`/api/audit-events?proposalId=${created.proposalId}`)
      .expect(200);
    const auditBody = audit.body as {
      data: {
        action: string;
        version: number | null;
        revision?: { version: number; dueOn: string | null };
      }[];
    };
    expect(auditBody.data.map((event) => event.action)).toEqual(
      expect.arrayContaining(['PROPOSAL_CREATED', 'PROPOSAL_REVISED']),
    );
    const revisedAudit = auditBody.data.find(
      (event) => event.action === 'PROPOSAL_REVISED',
    );
    expect(revisedAudit?.version).toBe(2);
    expect(revisedAudit?.revision).toMatchObject({
      version: 2,
      dueOn: '2027-01-12',
    });
    const plainAudit = await client.get('/api/audit-events').expect(200);
    expect(
      (plainAudit.body as { data: Record<string, unknown>[] }).data.every(
        (event) => !('revision' in event),
      ),
    ).toBe(true);
  });

  it('rejects foreign, missing and invalid revisions and supports email edits on reminders', async () => {
    const first = await ownerWithData();
    const second = await ownerWithData();
    const issue = await proposals.admitCandidate(first.workspace.id, {
      type: 'ISSUE_INVOICE',
      targetId: first.agreed.id,
      facts: [{ kind: 'MILESTONE', recordId: first.agreed.id }],
      reason: 'Ready',
    });
    if (issue.status !== 'created') throw new Error('issue not created');
    const reminder = await proposals.admitCandidate(first.workspace.id, {
      type: 'SEND_REMINDER',
      targetId: first.invoice.id,
      facts: [{ kind: 'INVOICE', recordId: first.invoice.id }],
      reason: 'Overdue',
    });
    if (reminder.status !== 'created') throw new Error('reminder not created');

    const agreedRead = await api(first.token)
      .get(`/api/proposals/${issue.proposalId}`)
      .expect(200);
    expect(
      (agreedRead.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      dueOn: '2027-01-12',
      dueOnSource: 'AGREED',
      dueOnEditable: false,
    });
    const reminderRead = await api(first.token)
      .get(`/api/proposals/${reminder.proposalId}`)
      .expect(200);
    expect(
      (reminderRead.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      dueOn: null,
      dueOnSource: null,
      dueOnEditable: false,
    });

    await request(http)
      .get(`/api/proposals/${issue.proposalId}`)
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await api(second.token)
      .get(`/api/proposals/${issue.proposalId}`)
      .expect(403);
    await api(first.token)
      .post(`/api/proposals/${issue.proposalId}/revise`, {
        version: 1,
        dueOn: '2027-01-13',
      })
      .expect(400);
    await api(first.token)
      .post(`/api/proposals/${issue.proposalId}/revise`, {
        version: 1,
        emailSubject: 'Edited subject',
      })
      .expect(200);
    await api(first.token)
      .post(`/api/proposals/${reminder.proposalId}/revise`, {
        version: 1,
        dueOn: '2027-01-13',
      })
      .expect(400);
    const edited = await api(first.token)
      .post(`/api/proposals/${reminder.proposalId}/revise`, {
        version: 1,
        emailSubject: 'Reminder edited',
        emailBody: 'Please pay soon',
      })
      .expect(200);
    expect(
      (edited.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      version: 2,
      emailSubject: 'Reminder edited',
      emailBody: 'Please pay soon',
      recipientEmail: 'studio@example.test',
      dueOnSource: null,
      dueOnEditable: false,
    });
    await api(first.token)
      .get('/api/audit-events?proposalId=' + second.invoice.id)
      .expect(200);
  });

  it('skips only the current pending version and allows a skipped settlement to be proposed again', async () => {
    const { workspace, client, token } = await ownerWithData();
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Review Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2020-01-05'),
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
    const candidate = {
      type: 'SETTLE_PAYMENT' as const,
      targetId: invoice.id,
      facts: [
        { kind: 'INVOICE', recordId: invoice.id },
        { kind: 'PAYMENT', recordId: payment.id },
      ],
      reason: 'Payment is awaiting settlement',
    };
    const first = await proposals.admitCandidate(workspace.id, candidate);
    if (first.status !== 'created') throw new Error('settlement not created');
    await api(token)
      .post(`/api/proposals/${first.proposalId}/revise`, {
        version: 1,
        emailSubject: 'Not allowed',
      })
      .expect(400);
    await api(token)
      .post(`/api/proposals/${first.proposalId}/skip`, { version: 2 })
      .expect(400);
    const skipped = await api(token)
      .post(`/api/proposals/${first.proposalId}/skip`, { version: 1 })
      .expect(200);
    expect((skipped.body as { message: string }).message).toBe(
      'Proposal skipped',
    );
    expect(
      (skipped.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      status: 'SKIPPED',
      canApprove: false,
    });
    await api(token)
      .post(`/api/proposals/${first.proposalId}/skip`, { version: 1 })
      .expect(400);
    await api(token)
      .post(`/api/proposals/${first.proposalId}/revise`, {
        version: 1,
        emailSubject: 'Late edit',
      })
      .expect(400);

    const storedPayment = await prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: { status: true },
    });
    expect(storedPayment.status).toBe('DETECTED');
    const storedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(storedInvoice.status).toBe('PAYMENT_REVIEW');

    const again = await proposals.admitCandidate(workspace.id, candidate);
    expect(again.status).toBe('created');
    expect(
      await prisma.proposal.count({
        where: { workspaceId: workspace.id, invoiceId: invoice.id },
      }),
    ).toBe(2);
    const audit = await prisma.auditEvent.count({
      where: { proposalId: first.proposalId, action: 'PROPOSAL_SKIPPED' },
    });
    expect(audit).toBe(1);
  });
});
