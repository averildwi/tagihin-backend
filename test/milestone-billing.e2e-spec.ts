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

describe('Milestone billing (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'milestone-billing-e2e-';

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

  async function ownerWithProject(workspaceName = 'Issuer Workspace') {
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
    const today = wibToday();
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
              readyOn: parseDateOnly(shiftDate(today, -1)),
            },
            {
              label: 'Ready agreed date',
              amountIdr: 1500000n,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, -1)),
              agreedDueOn: parseDateOnly('2027-01-12'),
            },
            {
              label: 'Blocked future',
              amountIdr: 900000n,
              trigger: 'DATE',
              readyOn: parseDateOnly(shiftDate(today, 1)),
            },
            {
              label: 'Progress pending',
              amountIdr: 1250000n,
              trigger: 'PROGRESS',
              progressCondition: 'Revision confirmed',
            },
          ],
        },
      },
      select: {
        id: true,
        milestones: {
          select: { id: true, label: true },
        },
      },
    });
    const milestone = (label: string) => {
      const found = project.milestones.find((m) => m.label === label);
      if (!found) throw new Error(`milestone ${label} not found`);
      return found;
    };
    const token = await signIn(http, owner.email, owner.password);
    return {
      owner,
      client,
      project,
      token,
      readyNoDate: milestone('Ready no date'),
      readyAgreed: milestone('Ready agreed date'),
      blocked: milestone('Blocked future'),
      progress: milestone('Progress pending'),
    };
  }

  const issue = (
    token: string,
    milestoneId: string,
    body: Record<string, unknown>,
  ) =>
    request(http)
      .post(`/api/milestones/${milestoneId}/issue-invoice`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  it('rejects unauthenticated and malformed requests without writing', async () => {
    const { token, readyNoDate } = await ownerWithProject();

    await request(http)
      .post(`/api/milestones/${readyNoDate.id}/issue-invoice`)
      .set('X-Forwarded-For', nextIp())
      .send({})
      .expect(401);
    await issue(token, 'not-a-uuid', {}).expect(400);
    await issue(token, readyNoDate.id, { dueOn: null }).expect(400);
    await issue(token, readyNoDate.id, { dueOn: '2027-02-30' }).expect(400);
    await issue(token, readyNoDate.id, {
      dueOn: '2027-01-12',
      amountIdr: '999',
    }).expect(400);

    expect(await prisma.invoice.count()).toBe(0);
  });

  it('rejects foreign, missing, blocked, already billed and missing-conflicting date cases', async () => {
    const first = await ownerWithProject();
    const second = await ownerWithProject('Other Workspace');

    await issue(second.token, first.readyNoDate.id, {
      dueOn: '2027-01-12',
    }).expect(403);
    await issue(first.token, '11111111-1111-4111-8111-111111111111', {
      dueOn: '2027-01-12',
    }).expect(404);
    await issue(first.token, first.blocked.id, {
      dueOn: '2027-01-12',
    }).expect(400);
    await issue(first.token, first.readyNoDate.id, {}).expect(400);
    await issue(first.token, first.readyAgreed.id, {
      dueOn: '2027-01-13',
    }).expect(400);

    expect(await prisma.invoice.count()).toBe(0);
  });

  it('issues one exact invoice for a ready milestone and marks it INVOICED', async () => {
    const { token, client, project, readyNoDate, readyAgreed } =
      await ownerWithProject();

    const res = await issue(token, readyNoDate.id, {
      dueOn: '2027-01-12',
    }).expect(200);
    const body = res.body as {
      message: string;
      data: Record<string, unknown>;
    };
    expect(body.message).toBe('Invoice issued');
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
      milestoneId: readyNoDate.id,
      amountIdr: '2400000',
      dueOn: '2027-01-12',
      status: 'OPEN',
    });
    expect(body.data.shareUrl).toMatch(
      /^http:\/\/localhost:3000\/invoices\/[A-Za-z0-9_-]{43}$/,
    );

    const stored = await prisma.invoice.findUniqueOrThrow({
      where: { id: body.data.id as string },
      select: {
        issuerName: true,
        clientName: true,
        amountIdr: true,
        milestoneId: true,
        reference: true,
        shareToken: true,
      },
    });
    expect(stored).toMatchObject({
      issuerName: 'Issuer Workspace',
      clientName: 'Studio Demo',
      amountIdr: 2400000n,
      milestoneId: readyNoDate.id,
    });
    expect(stored.reference).toBe(body.data.reference);
    const shareToken = stored.shareToken;

    const publicRes = await request(http)
      .get(`/api/public-invoices/${shareToken}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect((publicRes.body as { data: Record<string, unknown> }).data).toMatchObject(
      {
        reference: body.data.reference,
        amountIdr: '2400000',
        dueOn: '2027-01-12',
        status: 'OPEN',
      },
    );

    const projectRes = await request(http)
      .get(`/api/projects/${project.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const milestones = (
      projectRes.body as {
        data: { milestones: { id: string; status: string; invoiceId: string | null }[] };
      }
    ).data.milestones;
    expect(milestones.find((m) => m.id === readyNoDate.id)).toMatchObject({
      status: 'INVOICED',
      invoiceId: body.data.id,
    });
    expect(milestones.find((m) => m.id === readyAgreed.id)).toMatchObject({
      status: 'READY',
      invoiceId: null,
    });

    await issue(token, readyNoDate.id, { dueOn: '2027-01-12' }).expect(409);
    expect(await prisma.invoice.count({ where: { milestoneId: readyNoDate.id } })).toBe(1);

    const agreed = await issue(token, readyAgreed.id, {}).expect(200);
    expect((agreed.body as { data: Record<string, unknown> }).data).toMatchObject({
      milestoneId: readyAgreed.id,
      amountIdr: '1500000',
      dueOn: '2027-01-12',
      status: 'OPEN',
    });
  });

  it('bills a progress milestone only after its progress is confirmed', async () => {
    const { token, progress } = await ownerWithProject();

    await issue(token, progress.id, { dueOn: '2027-01-20' }).expect(400);
    await request(http)
      .post(`/api/milestones/${progress.id}/confirm-progress`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const res = await issue(token, progress.id, {
      dueOn: '2027-01-20',
    }).expect(200);
    expect((res.body as { data: Record<string, unknown> }).data).toMatchObject({
      milestoneId: progress.id,
      amountIdr: '1250000',
      dueOn: '2027-01-20',
    });
  });

  it('serializes concurrent writers to one invoice under the milestone lock', async () => {
    const { token, client, readyNoDate } = await ownerWithProject();
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        issue(token, readyNoDate.id, { dueOn: '2027-01-15' }),
      ),
    );
    const statuses = attempts
      .map((res) => res.status)
      .sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409, 409, 409, 409]);

    const invoices = await prisma.invoice.findMany({
      where: { milestoneId: readyNoDate.id },
      select: { id: true, clientId: true, amountIdr: true, dueOn: true, reference: true },
    });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      clientId: client.id,
      amountIdr: 2400000n,
    });
    expect(invoices[0]?.dueOn.toISOString().slice(0, 10)).toBe('2027-01-15');
  });
});
