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

describe('Action queue (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let http: App;
  const prefix = 'action-queue-e2e-';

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

  async function ownerWithData() {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName: 'Queue Workspace',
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
              amountIdr: 1500000n,
              trigger: 'PROGRESS',
              progressCondition: 'Revision confirmed',
              progressConfirmedAt: new Date(),
            },
            {
              label: 'Blocked milestone',
              amountIdr: 900000n,
              trigger: 'DATE',
              readyOn: parseDateOnly('2030-01-01'),
            },
          ],
        },
      },
      select: {
        id: true,
        milestones: { select: { id: true, label: true } },
      },
    });
    const ready = project.milestones.find(
      (milestone) => milestone.label === 'Ready milestone',
    );
    if (!ready) throw new Error('ready milestone missing');
    const token = await signIn(http, owner.email, owner.password);
    return { owner, workspace: owner.workspace, client, project, ready, token };
  }

  async function createInvoice(
    clientId: string,
    options: {
      dueOn?: string;
      status?: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID';
      amount?: bigint;
    } = {},
  ) {
    return prisma.invoice.create({
      data: {
        clientId,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Queue Workspace',
        clientName: 'Studio Demo',
        amountIdr: options.amount ?? 1800000n,
        dueOn: parseDateOnly(options.dueOn ?? '2020-01-05'),
        status: options.status ?? 'OPEN',
      },
      select: { id: true, reference: true },
    });
  }

  it('lists scoped queue items with links, ordering, filters and stable invoice fallback after skip', async () => {
    const { workspace, client, project, ready, token } = await ownerWithData();
    const other = await ownerWithData();

    const reminderInvoice = await createInvoice(client.id);
    const reminder = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: reminderInvoice.id,
      facts: [{ kind: 'INVOICE', recordId: reminderInvoice.id }],
      reason: 'Overdue',
    });
    if (reminder.status !== 'created') throw new Error('reminder not created');

    const reviewInvoice = await createInvoice(client.id, {
      dueOn: '2027-01-05',
      status: 'PAYMENT_REVIEW',
      amount: 2000000n,
    });
    const detectedPayment = await prisma.payment.create({
      data: {
        invoiceId: reviewInvoice.id,
        source: 'XENDIT_TEST',
        status: 'DETECTED',
        amountIdr: 2000000n,
        paidAt: new Date('2027-01-04T07:12:37.200Z'),
      },
      select: { id: true },
    });
    const settlement = await proposals.admitCandidate(workspace.id, {
      type: 'SETTLE_PAYMENT',
      targetId: reviewInvoice.id,
      facts: [
        { kind: 'INVOICE', recordId: reviewInvoice.id },
        { kind: 'PAYMENT', recordId: detectedPayment.id },
      ],
      reason: 'Verified payment awaits review',
    });
    if (settlement.status !== 'created') {
      throw new Error('settlement not created');
    }

    const reconcileInvoice = await createInvoice(client.id, {
      dueOn: '2027-01-02',
      amount: 1750000n,
    });
    const qr = await prisma.qrRequest.create({
      data: {
        invoiceId: reconcileInvoice.id,
        merchantReference: `tagihin-qr-${randomUUID()}`,
        providerRequestId: `pr-${randomUUID()}`,
        status: 'ACTIVE',
        qrString: 'QR',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
      select: { id: true, merchantReference: true },
    });
    const ownedEvent = await prisma.paymentEvent.create({
      data: {
        qrRequestId: qr.id,
        eventType: 'payment.capture',
        providerPaymentId: `py-${randomUUID()}`,
        providerRequestId: `pr-${randomUUID()}`,
        merchantReference: qr.merchantReference,
        captureFingerprint: `fp-${randomUUID()}`,
        captureAmountIdr: null,
        currency: 'IDR',
        result: 'RECONCILIATION_REQUIRED',
        providerCreatedAt: new Date('2027-01-04T07:12:37.200Z'),
        verificationFacts: {},
      },
      select: { id: true },
    });

    const foreignInvoice = await createInvoice(other.client.id);
    const foreignQr = await prisma.qrRequest.create({
      data: {
        invoiceId: foreignInvoice.id,
        merchantReference: `tagihin-qr-${randomUUID()}`,
        providerRequestId: `pr-${randomUUID()}`,
        status: 'ACTIVE',
        qrString: 'QR',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
      select: { id: true, merchantReference: true },
    });
    const foreignEvent = await prisma.paymentEvent.create({
      data: {
        qrRequestId: foreignQr.id,
        eventType: 'payment.capture',
        providerPaymentId: `py-${randomUUID()}`,
        providerRequestId: `pr-${randomUUID()}`,
        merchantReference: foreignQr.merchantReference,
        captureFingerprint: `fp-${randomUUID()}`,
        captureAmountIdr: null,
        currency: 'IDR',
        result: 'RECONCILIATION_REQUIRED',
        providerCreatedAt: new Date('2027-01-04T07:12:37.200Z'),
        verificationFacts: {},
      },
      select: { id: true },
    });

    const queue = (query = '') =>
      request(http)
        .get(`/api/action-queues/current/items${query}`)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`);

    await request(http)
      .get('/api/action-queues/current/items')
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await queue('?kind=NOT_A_KIND').expect(400);

    const summaryBefore = await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const res = await queue().expect(200);
    const body = res.body as {
      data: Record<string, unknown>[];
      meta: { total: number; page: number; limit: number; totalPages: number };
    };
    expect(body.meta).toEqual({
      total: 4,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    expect(body.data.map((item) => item.kind)).toEqual([
      'RECONCILE_PAYMENT',
      'REVIEW_PAYMENT',
      'REVIEW_PROPOSAL',
      'BILL_MILESTONE',
    ]);
    expect(Object.keys(body.data[0] ?? {}).sort()).toEqual([
      'amountIdr',
      'dueOn',
      'eventId',
      'invoiceId',
      'kind',
      'milestoneId',
      'projectId',
      'proposalId',
      'reconciliationStatus',
      'title',
    ]);
    expect(body.data[0]).toMatchObject({
      kind: 'RECONCILE_PAYMENT',
      invoiceId: reconcileInvoice.id,
      eventId: ownedEvent.id,
      reconciliationStatus: 'NEEDS_REVIEW',
      amountIdr: '1750000',
      dueOn: '2027-01-02',
    });
    expect(body.data[1]).toMatchObject({
      kind: 'REVIEW_PAYMENT',
      proposalId: settlement.proposalId,
      invoiceId: reviewInvoice.id,
      amountIdr: '2000000',
      dueOn: '2027-01-05',
    });
    expect(body.data[2]).toMatchObject({
      kind: 'REVIEW_PROPOSAL',
      proposalId: reminder.proposalId,
      invoiceId: reminderInvoice.id,
    });
    expect(body.data[3]).toMatchObject({
      kind: 'BILL_MILESTONE',
      milestoneId: ready.id,
      projectId: project.id,
      title: 'Ready milestone',
      amountIdr: '1500000',
    });
    expect(JSON.stringify(body)).not.toContain(foreignEvent.id);
    expect(JSON.stringify(body)).not.toContain(foreignInvoice.reference);

    const reconcileDetail = await request(http)
      .get(`/api/invoices/${reconcileInvoice.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(
      (reconcileDetail.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      reconciliation: {
        eventId: ownedEvent.id,
        reconciliationStatus: 'NEEDS_REVIEW',
      },
    });

    const reviewOnly = await queue('?kind=REVIEW_PAYMENT').expect(200);
    expect(
      (reviewOnly.body as { data: { kind: string }[] }).data.map(
        (item) => item.kind,
      ),
    ).toEqual(['REVIEW_PAYMENT']);
    const pageOne = await queue('?limit=2&page=1').expect(200);
    const pageTwo = await queue('?limit=2&page=2').expect(200);
    expect((pageOne.body as { meta: unknown }).meta).toEqual({
      total: 4,
      page: 1,
      limit: 2,
      totalPages: 2,
    });
    expect((pageTwo.body as { data: unknown[] }).data).toHaveLength(2);

    await request(http)
      .post(`/api/proposals/${settlement.proposalId}/skip`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ version: 1 })
      .expect(200);
    const afterSkip = await queue('?kind=REVIEW_PAYMENT').expect(200);
    const afterSkipBody = afterSkip.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(afterSkipBody.meta.total).toBe(1);
    expect(afterSkipBody.data[0]).toMatchObject({
      kind: 'REVIEW_PAYMENT',
      proposalId: null,
      invoiceId: reviewInvoice.id,
    });
    expect(
      await prisma.payment.findUniqueOrThrow({
        where: { id: detectedPayment.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'DETECTED' });
    expect(
      await prisma.invoice.findUniqueOrThrow({
        where: { id: reviewInvoice.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'PAYMENT_REVIEW' });

    const summaryAfter = await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((summaryAfter.body as { data: unknown }).data).toEqual(
      (summaryBefore.body as { data: unknown }).data,
    );
  });
});
