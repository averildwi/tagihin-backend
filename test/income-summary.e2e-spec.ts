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
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

function shiftDate(date: string, days: number): string {
  const value = parseDateOnly(date);
  value.setUTCDate(value.getUTCDate() + days);
  return formatDateOnly(value);
}

describe('Income summary (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'income-summary-e2e-';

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

  async function seedWorkspace(options: { scale?: bigint } = {}) {
    const owner = await provisionOwner(prisma, hashing, {
      prefix,
      workspaceName: 'Summary Workspace',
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
    const scale = options.scale ?? 1n;
    const shareToken = () => randomBytes(32).toString('base64url');
    const invoiceData = (
      amount: bigint,
      status: 'OPEN' | 'PAYMENT_REVIEW' | 'PAID',
    ) => ({
      clientId: client.id,
      reference: `INV-${randomUUID().slice(0, 8).toUpperCase()}`,
      shareToken: shareToken(),
      issuerName: 'Summary Workspace',
      clientName: 'Studio Demo',
      amountIdr: amount * scale,
      dueOn: new Date('2027-01-05T00:00:00.000Z'),
      status,
    });

    const openInvoice = await prisma.invoice.create({
      data: invoiceData(1000000n, 'OPEN'),
      select: { id: true },
    });
    const reviewInvoice = await prisma.invoice.create({
      data: invoiceData(2000000n, 'PAYMENT_REVIEW'),
      select: { id: true },
    });
    const paidInvoice = await prisma.invoice.create({
      data: invoiceData(3000000n, 'PAID'),
      select: { id: true },
    });
    await prisma.payment.createMany({
      data: [
        {
          invoiceId: reviewInvoice.id,
          source: 'XENDIT_TEST',
          status: 'DETECTED',
          amountIdr: 2000000n * scale,
          paidAt: new Date('2027-01-04T07:12:37.200Z'),
        },
        {
          invoiceId: paidInvoice.id,
          source: 'MANUAL_TRANSFER',
          status: 'RECORDED',
          amountIdr: 3000000n * scale,
          paidAt: new Date('2027-01-04T07:12:00.000Z'),
          recordedAt: new Date('2027-01-04T07:13:00.000Z'),
          recordedById: owner.user.id,
        },
      ],
    });

    const today = wibToday();
    const project = await prisma.project.create({
      data: {
        clientId: client.id,
        title: 'Website',
        milestones: {
          create: [
            {
              label: 'Date ready unbilled',
              amountIdr: 500000n * scale,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, -1)),
            },
            {
              label: 'Progress ready unbilled',
              amountIdr: 200000n * scale,
              trigger: 'PROGRESS',
              progressCondition: 'Revision confirmed',
              progressConfirmedAt: new Date(),
            },
            {
              label: 'Progress blocked',
              amountIdr: 700000n * scale,
              trigger: 'PROGRESS',
              progressCondition: 'Waiting',
            },
            {
              label: 'Date future blocked',
              amountIdr: 300000n * scale,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, 1)),
            },
            {
              label: 'Invoiced milestone',
              amountIdr: 900000n * scale,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, -1)),
              invoice: {
                create: {
                  ...invoiceData(900000n, 'OPEN'),
                },
              },
            },
          ],
        },
      },
      select: { id: true, milestones: { select: { id: true, label: true } } },
    });

    const token = await signIn(http, owner.email, owner.password);
    return { owner, client, project, token, openInvoice };
  }

  it('rejects unauthenticated reads and returns all five exclusive categories for the owned workspace', async () => {
    await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .expect(401);

    const own = await seedWorkspace();
    const other = await seedWorkspace({ scale: 10n });

    const res = await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${own.token}`)
      .expect(200);
    expect((res.body as { data: unknown }).data).toEqual({
      currency: 'IDR',
      recordedIdr: '3000000',
      detectedIdr: '2000000',
      outstandingIdr: '1900000',
      readyUnbilledIdr: '700000',
      notReadyIdr: '1000000',
    });

    const otherRes = await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${other.token}`)
      .expect(200);
    expect((otherRes.body as { data: unknown }).data).toEqual({
      currency: 'IDR',
      recordedIdr: '30000000',
      detectedIdr: '20000000',
      outstandingIdr: '19000000',
      readyUnbilledIdr: '7000000',
      notReadyIdr: '10000000',
    });

    const countsBefore = {
      invoices: await prisma.invoice.count(),
      payments: await prisma.payment.count(),
      milestones: await prisma.milestone.count(),
    };
    await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${own.token}`)
      .expect(200);
    expect({
      invoices: await prisma.invoice.count(),
      payments: await prisma.payment.count(),
      milestones: await prisma.milestone.count(),
    }).toEqual(countsBefore);
  });

  it('returns zero totals for an empty owned workspace', async () => {
    const owner = await provisionOwner(prisma, hashing, { prefix });
    const token = await signIn(http, owner.email, owner.password);

    const res = await request(http)
      .get('/api/income-summaries/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((res.body as { data: unknown }).data).toEqual({
      currency: 'IDR',
      recordedIdr: '0',
      detectedIdr: '0',
      outstandingIdr: '0',
      readyUnbilledIdr: '0',
      notReadyIdr: '0',
    });
  });
});
