import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

describe('Manual payments (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'manual-payments-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
    const owned = {
      client: { workspace: { owner: { email: { startsWith: prefix } } } },
    };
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

  async function ownerWithInvoice(workspaceName = 'Issuer Workspace') {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName,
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
        reference: `INV-${Math.random().toString(16).slice(2, 14).toUpperCase()}`,
        shareToken: `${Math.random().toString(36).slice(2)}${Date.now()}`
          .padEnd(43, 'a')
          .slice(0, 43),
        issuerName: workspaceName,
        clientName: 'Studio Demo',
        amountIdr: 1800000n,
        dueOn: new Date('2027-01-05T00:00:00.000Z'),
        status: 'OPEN',
      },
      select: { id: true },
    });
    const token = await signIn(http, owner.email, owner.password);
    return { ...owner, token, client, invoice };
  }

  const transfer = (
    token: string,
    invoiceId: string,
    body: Record<string, unknown>,
  ) =>
    request(http)
      .post(`/api/invoices/${invoiceId}/record-transfer`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const validBody = {
    amountIdr: '1800000',
    paidAt: '2027-01-04T14:12:00+07:00',
    bankReference: 'BANK-DEMO-01',
  };

  it('rejects unauthenticated and malformed requests without writing', async () => {
    const { token, invoice } = await ownerWithInvoice();

    await request(http)
      .post(`/api/invoices/${invoice.id}/record-transfer`)
      .set('X-Forwarded-For', nextIp())
      .send(validBody)
      .expect(401);
    await transfer(token, 'not-a-uuid', validBody).expect(400);
    await transfer(token, invoice.id, {
      ...validBody,
      paidAt: '2027-01-04T14:12:00',
    }).expect(400);
    await transfer(token, invoice.id, {
      ...validBody,
      amountIdr: 1800000,
    }).expect(400);
    await transfer(token, invoice.id, {
      ...validBody,
      bankReference: null,
    }).expect(400);
    await transfer(token, invoice.id, { ...validBody, extra: true }).expect(
      400,
    );

    expect(await prisma.payment.count()).toBe(0);
  });

  it('rejects missing, foreign, wrong-amount and ineligible invoices', async () => {
    const first = await ownerWithInvoice();
    const second = await ownerWithInvoice('Other Workspace');

    await transfer(
      first.token,
      '11111111-1111-4111-8111-111111111111',
      validBody,
    ).expect(404);
    await transfer(second.token, first.invoice.id, validBody).expect(403);
    await transfer(first.token, first.invoice.id, {
      ...validBody,
      amountIdr: '1799999',
    }).expect(400);

    await prisma.invoice.update({
      where: { id: first.invoice.id },
      data: { status: 'PAYMENT_REVIEW' },
    });
    await transfer(first.token, first.invoice.id, validBody).expect(400);
    expect(await prisma.payment.count()).toBe(0);
  });

  it('records one full checked transfer, marks the invoice paid and hides public options', async () => {
    const { token, invoice } = await ownerWithInvoice();
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { shareToken: true },
    });

    const res = await transfer(token, invoice.id, validBody).expect(200);
    const body = res.body as { message: string; data: Record<string, unknown> };
    expect(body.message).toBe('Transfer recorded');
    expect(body.data).toMatchObject({
      invoiceId: invoice.id,
      source: 'MANUAL_TRANSFER',
      status: 'RECORDED',
      amountIdr: '1800000',
      paidAt: '2027-01-04T07:12:00.000Z',
      recordedById: expect.any(String) as string,
      bankReference: 'BANK-DEMO-01',
    });
    expect(body.data.id).toEqual(expect.any(String));
    expect(body.data.recordedAt).toEqual(expect.any(String));

    const paid = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(paid.status).toBe('PAID');

    const publicRes = await request(http)
      .get(`/api/public-invoices/${stored.shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect(
      (publicRes.body as { data: Record<string, unknown> }).data,
    ).toMatchObject({
      status: 'PAID',
      statusLabel: null,
      paymentOptions: [],
    });

    await transfer(token, invoice.id, validBody).expect(400);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);

    const list = await request(http)
      .get(
        `/api/payments?invoiceId=${invoice.id}&status=RECORDED&source=MANUAL_TRANSFER`,
      )
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const listBody = list.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(listBody.meta.total).toBe(1);
    expect(listBody.data[0]).toMatchObject({
      id: body.data.id,
      invoiceId: invoice.id,
      amountIdr: '1800000',
    });
  });

  it('serializes concurrent transfers into exactly one recorded payment', async () => {
    const { token, invoice } = await ownerWithInvoice();
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => transfer(token, invoice.id, validBody)),
    );
    expect(attempts.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 400, 400, 400, 400,
    ]);
    expect(
      await prisma.payment.count({ where: { invoiceId: invoice.id } }),
    ).toBe(1);
    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { status: true },
    });
    expect(stored.status).toBe('PAID');
  });

  it('lists payments within the owned workspace only', async () => {
    const first = await ownerWithInvoice();
    const second = await ownerWithInvoice('Other Workspace');
    await transfer(first.token, first.invoice.id, validBody).expect(200);

    const own = await request(http)
      .get('/api/payments')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect((own.body as { meta: { total: number } }).meta.total).toBe(1);

    const foreignFilter = await request(http)
      .get(`/api/payments?invoiceId=${second.invoice.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect((foreignFilter.body as { data: unknown[] }).data).toEqual([]);

    await request(http)
      .get('/api/payments?status=UNKNOWN')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(400);
  });
});
