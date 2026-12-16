import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

describe('Invoices (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'invoices-e2e-';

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

  async function ownerWithClient(workspaceName = 'Demo Workspace') {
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

  const createInvoice = (
    token: string,
    body: Record<string, unknown>,
  ) =>
    request(http)
      .post('/api/invoices')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  it('rejects unauthenticated and malformed requests without writing', async () => {
    const { token, client } = await ownerWithClient();
    await request(http)
      .post('/api/invoices')
      .set('X-Forwarded-For', nextIp())
      .send({ clientId: client.id, amountIdr: '1800000', dueOn: '2027-01-05' })
      .expect(401);

    const invalid = [
      { clientId: client.id, amountIdr: '0', dueOn: '2027-01-05' },
      { clientId: client.id, amountIdr: '001000', dueOn: '2027-01-05' },
      { clientId: client.id, amountIdr: '10.5', dueOn: '2027-01-05' },
      { clientId: client.id, amountIdr: 1800000, dueOn: '2027-01-05' },
      {
        clientId: client.id,
        amountIdr: '9223372036854775808',
        dueOn: '2027-01-05',
      },
      { clientId: client.id, amountIdr: '1800000', dueOn: '2027-02-30' },
      { clientId: client.id, amountIdr: '1800000', dueOn: '2027-01-05T00:00:00Z' },
      { clientId: client.id, amountIdr: '1800000', dueOn: null },
      { clientId: 'not-a-uuid', amountIdr: '1800000', dueOn: '2027-01-05' },
      {
        clientId: client.id,
        amountIdr: '1800000',
        dueOn: '2027-01-05',
        status: 'PAID',
      },
    ];
    for (const body of invalid) {
      await createInvoice(token, body).expect(400);
    }
    expect(await prisma.invoice.count()).toBe(0);
  });

  it('rejects missing and foreign clients without writing', async () => {
    const first = await ownerWithClient();
    const second = await ownerWithClient();

    await createInvoice(first.token, {
      clientId: '11111111-1111-4111-8111-111111111111',
      amountIdr: '1800000',
      dueOn: '2027-01-05',
    }).expect(404);
    await createInvoice(first.token, {
      clientId: second.client.id,
      amountIdr: '1800000',
      dueOn: '2027-01-05',
    }).expect(403);

    expect(await prisma.invoice.count()).toBe(0);
  });

  it('creates a one-off invoice with snapshots and an opaque share URL', async () => {
    const { token, client } = await ownerWithClient('Issuer Workspace');

    const res = await createInvoice(token, {
      clientId: client.id,
      amountIdr: '1800000',
      dueOn: '2027-01-05',
    }).expect(201);

    const body = res.body as {
      message: string;
      data: Record<string, unknown>;
    };
    expect(body.message).toBe('Invoice created');
    expect(Object.keys(body.data).sort()).toEqual([
      'amountIdr',
      'clientId',
      'createdAt',
      'dueOn',
      'id',
      'milestoneId',
      'reference',
      'shareUrl',
      'status',
    ]);
    expect(body.data).toMatchObject({
      clientId: client.id,
      milestoneId: null,
      amountIdr: '1800000',
      dueOn: '2027-01-05',
      status: 'OPEN',
    });
    expect(body.data.shareUrl).toMatch(
      /^http:\/\/localhost:3000\/invoices\/[A-Za-z0-9_-]{43}$/,
    );
    expect(JSON.stringify(body)).not.toContain('shareToken');

    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: body.data.id as string },
      select: {
        issuerName: true,
        clientName: true,
        shareToken: true,
        amountIdr: true,
        dueOn: true,
        milestoneId: true,
      },
    });
    expect(stored.issuerName).toBe('Issuer Workspace');
    expect(stored.clientName).toBe('Studio Demo');
    expect(stored.amountIdr).toBe(1800000n);
    expect(stored.dueOn.toISOString().slice(0, 10)).toBe('2027-01-05');
    expect(stored.milestoneId).toBeNull();
    expect(stored.shareToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((body.data.shareUrl as string).endsWith(stored.shareToken)).toBe(
      true,
    );
  });
});
