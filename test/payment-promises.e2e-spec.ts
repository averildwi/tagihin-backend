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

describe('Payment promises (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let proposals: ProposalsService;
  let http: App;
  const prefix = 'payment-promises-e2e-';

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

  async function ownerWithInvoice() {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName: 'Promise Workspace',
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
    const invoice = await prisma.invoice.create({
      data: {
        clientId: client.id,
        reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
        shareToken: randomBytes(32).toString('base64url'),
        issuerName: 'Promise Workspace',
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: parseDateOnly('2020-01-05'),
        status: 'OPEN',
      },
      select: { id: true, dueOn: true, status: true },
    });
    const token = await signIn(http, owner.email, owner.password);
    return { owner, workspace: owner.workspace, client, invoice, token };
  }

  it('rejects unauthenticated, malformed and foreign requests without writing', async () => {
    const first = await ownerWithInvoice();
    const second = await ownerWithInvoice();

    await request(http)
      .post(`/api/invoices/${first.invoice.id}/payment-promises`)
      .set('X-Forwarded-For', nextIp())
      .send({ promisedOn: '2027-01-07' })
      .expect(401);
    for (const body of [
      {},
      { promisedOn: '2027-02-30' },
      { promisedOn: null },
      { promisedOn: '2027-01-07', note: null },
      { promisedOn: '2027-01-07', extra: true },
    ]) {
      await request(http)
        .post(`/api/invoices/${first.invoice.id}/payment-promises`)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${first.token}`)
        .send(body)
        .expect(400);
    }
    await request(http)
      .post(`/api/invoices/${second.invoice.id}/payment-promises`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .send({ promisedOn: '2027-01-07' })
      .expect(403);
    await request(http)
      .post(
        '/api/invoices/11111111-1111-4111-8111-111111111111/payment-promises',
      )
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .send({ promisedOn: '2027-01-07' })
      .expect(404);

    expect(await prisma.paymentPromise.count()).toBe(0);
    expect(
      await prisma.auditEvent.count({
        where: { action: 'PAYMENT_PROMISE_RECORDED' },
      }),
    ).toBe(0);
  });

  it('records the latest promise, cancels stale reminders and blocks re-proposal through the promised WIB date', async () => {
    const { workspace, invoice, token } = await ownerWithInvoice();
    const reminder = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: invoice.id,
      facts: [{ kind: 'INVOICE', recordId: invoice.id }],
      reason: 'Invoice is overdue',
    });
    expect(reminder.status).toBe('created');

    const res = await request(http)
      .post(`/api/invoices/${invoice.id}/payment-promises`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({ promisedOn: '2027-01-07', note: 'Client expects to pay Friday' })
      .expect(201);
    const body = res.body as { message: string; data: Record<string, unknown> };
    expect(body.message).toBe('Payment promise recorded');
    expect(Object.keys(body.data).sort()).toEqual([
      'createdAt',
      'id',
      'invoiceId',
      'note',
      'promisedOn',
    ]);
    expect(body.data).toMatchObject({
      invoiceId: invoice.id,
      promisedOn: '2027-01-07',
      note: 'Client expects to pay Friday',
    });

    const storedReminder = await prisma.proposal.findFirstOrThrow({
      where: { workspaceId: workspace.id, invoiceId: invoice.id },
      select: { status: true },
    });
    expect(storedReminder.status).toBe('CANCELLED');

    const storedInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { dueOn: true, status: true },
    });
    expect(storedInvoice).toEqual({
      dueOn: invoice.dueOn,
      status: 'OPEN',
    });

    const blocked = await proposals.admitCandidate(workspace.id, {
      type: 'SEND_REMINDER',
      targetId: invoice.id,
      facts: [{ kind: 'INVOICE', recordId: invoice.id }],
      reason: 'Invoice is overdue',
    });
    expect(blocked.status).toBe('stale');
  });
});
