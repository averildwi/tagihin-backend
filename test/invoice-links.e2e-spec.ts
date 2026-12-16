import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

describe('Invoice reads and share links (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'invoice-links-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await prisma.invoice.deleteMany({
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

  async function ownerWithClient(workspaceName = 'Issuer Workspace') {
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
    const token = await signIn(http, owner.email, owner.password);
    return { ...owner, token, client };
  }

  async function createInvoice(
    token: string,
    clientId: string,
    overrides: { amountIdr?: string; dueOn?: string } = {},
  ) {
    const res = await request(http)
      .post('/api/invoices')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientId,
        amountIdr: overrides.amountIdr ?? '1800000',
        dueOn: overrides.dueOn ?? '2027-01-05',
      })
      .expect(201);
    return (res.body as { data: Record<string, unknown> & { shareUrl: string } })
      .data;
  }

  const publicToken = (shareUrl: string) => shareUrl.split('/').pop() ?? '';

  it('rejects unauthenticated private reads and returns 404 for malformed or unknown public tokens', async () => {
    await request(http)
      .get('/api/invoices')
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await request(http)
      .get('/api/invoices/11111111-1111-4111-8111-111111111111')
      .set('X-Forwarded-For', nextIp())
      .expect(401);

    const malformed = await request(http)
      .get('/api/public-invoices/short')
      .set('X-Forwarded-For', nextIp())
      .expect(404);
    const unknown = await request(http)
      .get(`/api/public-invoices/${'A'.repeat(43)}`)
      .set('X-Forwarded-For', nextIp())
      .expect(404);
    expect((malformed.body as { message: string }).message).toBe(
      'Link not found',
    );
    expect((unknown.body as { message: string }).message).toBe('Link not found');
  });

  it('lists and reads only owned invoices with scoped filters', async () => {
    const first = await ownerWithClient();
    const second = await ownerWithClient('Other Workspace');
    const jan1 = await createInvoice(first.token, first.client.id, {
      dueOn: '2027-01-01',
    });
    const jan15 = await createInvoice(first.token, first.client.id, {
      amountIdr: '2500000',
      dueOn: '2027-01-15',
    });
    const feb1 = await createInvoice(first.token, first.client.id, {
      amountIdr: '3000000',
      dueOn: '2027-02-01',
    });
    const foreign = await createInvoice(second.token, second.client.id);
    await prisma.invoice.update({
      where: { id: jan15.id as string },
      data: { status: 'PAYMENT_REVIEW' },
    });

    const list = await request(http)
      .get('/api/invoices')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    const listBody = list.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(listBody.meta.total).toBe(3);
    expect(
      listBody.data
        .map((row) => row.id as string)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(
      [jan1.id, jan15.id, feb1.id]
        .map(String)
        .sort((a, b) => a.localeCompare(b)),
    );
    for (const row of listBody.data) {
      expect(row).not.toHaveProperty('shareUrl');
      expect(row).not.toHaveProperty('shareToken');
      expect(row).not.toHaveProperty('issuerName');
      expect(row).not.toHaveProperty('clientName');
    }

    const filtered = await request(http)
      .get(
        `/api/invoices?clientId=${first.client.id}&status=OPEN&dueFrom=2027-01-01&dueTo=2027-01-31`,
      )
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect(
      (filtered.body as { data: { id: string }[] }).data.map((row) => row.id),
    ).toEqual([jan1.id]);

    const foreignFilter = await request(http)
      .get(`/api/invoices?clientId=${second.client.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect((foreignFilter.body as { data: unknown[] }).data).toEqual([]);

    await request(http)
      .get('/api/invoices?dueFrom=2027-02-01&dueTo=2027-01-01')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(400);
    await request(http)
      .get('/api/invoices?clientId=not-a-uuid')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(400);

    const detail = await request(http)
      .get(`/api/invoices/${jan1.id as string}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    const detailBody = detail.body as { data: Record<string, unknown> };
    expect(detailBody.data).toMatchObject({
      id: jan1.id,
      amountIdr: '1800000',
      dueOn: '2027-01-01',
      status: 'OPEN',
      shareUrl: jan1.shareUrl,
    });
    expect(detailBody.data).not.toHaveProperty('shareToken');

    await request(http)
      .get(`/api/invoices/${foreign.id as string}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(403);
    await request(http)
      .get('/api/invoices/11111111-1111-4111-8111-111111111111')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(404);
    await request(http)
      .get('/api/invoices/not-a-uuid')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(400);
  });

  it('returns the exact public projection and hides payment options in review or paid states', async () => {
    const { token, client } = await ownerWithClient();
    const invoice = await createInvoice(token, client.id);
    const other = await createInvoice(token, client.id, {
      amountIdr: '900000',
      dueOn: '2027-02-01',
    });
    const shareToken = publicToken(invoice.shareUrl);

    const open = await request(http)
      .get(`/api/public-invoices/${shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect((open.body as { data: unknown }).data).toEqual({
      reference: invoice.reference,
      issuerName: 'Issuer Workspace',
      clientName: 'Studio Demo',
      amountIdr: '1800000',
      currency: 'IDR',
      dueOn: '2027-01-05',
      status: 'OPEN',
      statusLabel: null,
      paymentOptions: [
        { channel: 'QRIS', testMode: true, available: true },
      ],
    });

    const wrongToken = `${shareToken.slice(0, -1)}${shareToken.endsWith('A') ? 'B' : 'A'}`;
    await request(http)
      .get(`/api/public-invoices/${wrongToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(404);

    await prisma.invoice.update({
      where: { id: invoice.id as string },
      data: { status: 'PAYMENT_REVIEW' },
    });
    const review = await request(http)
      .get(`/api/public-invoices/${shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    const reviewBody = review.body as { data: Record<string, unknown> };
    expect(reviewBody.data).toMatchObject({
      reference: invoice.reference,
      status: 'PAYMENT_REVIEW',
      statusLabel: 'Pembayaran terdeteksi, sedang ditinjau',
      paymentOptions: [],
    });
    const reviewJson = JSON.stringify(reviewBody);
    expect(reviewJson).not.toContain('shareToken');
    expect(reviewJson).not.toContain(invoice.id as string);
    expect(reviewJson).not.toContain(client.id);
    expect(reviewJson).not.toContain(other.reference as string);

    await prisma.invoice.update({
      where: { id: invoice.id as string },
      data: { status: 'PAID' },
    });
    const paid = await request(http)
      .get(`/api/public-invoices/${shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect((paid.body as { data: Record<string, unknown> }).data).toMatchObject(
      {
        status: 'PAID',
        statusLabel: null,
        paymentOptions: [],
      },
    );
  });
});
