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

describe('Projects and milestones (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'projects-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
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

  async function ownerWithClient() {
    const owner = await provisionOwner(prisma, hashing, { prefix });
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

  const createProject = (
    token: string,
    clientId: string,
    body: Record<string, unknown>,
  ) =>
    request(http)
      .post(`/api/clients/${clientId}/projects`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  it('rejects unauthenticated requests and malformed triggers without writing', async () => {
    const { token, client } = await ownerWithClient();
    await request(http)
      .get('/api/projects')
      .set('X-Forwarded-For', nextIp())
      .expect(401);

    const today = wibToday();
    const base = {
      label: 'Milestone',
      amountIdr: '1000000',
      trigger: 'DATE',
    };
    const invalid = [
      base,
      { ...base, progressCondition: 'extra' },
      { ...base, type: 'PROGRESS' },
      { ...base, trigger: 'PROGRESS' },
      { ...base, trigger: 'PROGRESS', progressCondition: 'Done', readyOn: today },
      { ...base, readyOn: '2027-02-30' },
      { ...base, readyOn: today, amountIdr: '001000' },
      { ...base, readyOn: today, amountIdr: 1000000 },
      { ...base, readyOn: today, unknown: true },
    ];
    for (const milestone of invalid) {
      await createProject(token, client.id, {
        title: 'Website',
        milestones: [milestone],
      }).expect(400);
    }
    await createProject(token, client.id, {
      title: 'Website',
      milestones: [],
    }).expect(400);

    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.milestone.count()).toBe(0);
  });

  it('rejects missing and foreign clients without writing', async () => {
    const first = await ownerWithClient();
    const second = await ownerWithClient();
    const body = {
      title: 'Website',
      milestones: [
        {
          label: 'Revision',
          amountIdr: '2400000',
          trigger: 'PROGRESS',
          progressCondition: 'Revision confirmed',
        },
      ],
    };

    await createProject(
      first.token,
      '11111111-1111-4111-8111-111111111111',
      body,
    ).expect(404);
    await createProject(first.token, second.client.id, body).expect(403);

    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.milestone.count()).toBe(0);
  });

  it('creates, lists and reads projects with WIB-derived milestone readiness', async () => {
    const first = await ownerWithClient();
    const second = await ownerWithClient();
    const today = wibToday();
    const yesterday = shiftDate(today, -1);
    const tomorrow = shiftDate(today, 1);

    const created = await createProject(first.token, first.client.id, {
      title: 'Website',
      milestones: [
        {
          label: 'Past date',
          amountIdr: '1000000',
          trigger: 'DATE',
          readyOn: yesterday,
        },
        {
          label: 'Today date',
          amountIdr: '2000000',
          trigger: 'DATE',
          readyOn: today,
          agreedDueOn: '2027-01-12',
        },
        {
          label: 'Future date',
          amountIdr: '3000000',
          trigger: 'DATE',
          readyOn: tomorrow,
        },
        {
          label: 'Progress',
          amountIdr: '2400000',
          trigger: 'PROGRESS',
          progressCondition: 'Revision confirmed',
        },
      ],
    }).expect(201);

    const createdBody = created.body as {
      message: string;
      data: {
        id: string;
        clientId: string;
        title: string;
        milestones: Record<string, unknown>[];
      };
    };
    expect(createdBody.message).toBe('Project created');
    expect(createdBody.data).toMatchObject({
      clientId: first.client.id,
      title: 'Website',
    });
    expect(createdBody.data.milestones).toHaveLength(4);
    expect(createdBody.data.milestones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Past date',
          amountIdr: '1000000',
          readyOn: yesterday,
          status: 'READY',
          invoiceId: null,
        }),
        expect.objectContaining({
          label: 'Today date',
          amountIdr: '2000000',
          agreedDueOn: '2027-01-12',
          status: 'READY',
        }),
        expect.objectContaining({
          label: 'Future date',
          status: 'BLOCKED',
        }),
        expect.objectContaining({
          label: 'Progress',
          progressCondition: 'Revision confirmed',
          progressConfirmedAt: null,
          status: 'BLOCKED',
        }),
      ]),
    );

    const projectId = createdBody.data.id;
    const listed = await request(http)
      .get(`/api/projects?clientId=${first.client.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    const listBody = listed.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(listBody.meta.total).toBe(1);
    expect(Object.keys(listBody.data[0] ?? {}).sort()).toEqual([
      'clientId',
      'createdAt',
      'id',
      'title',
    ]);

    const foreignFilter = await request(http)
      .get(`/api/projects?clientId=${second.client.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect((foreignFilter.body as { data: unknown[] }).data).toEqual([]);

    const detail = await request(http)
      .get(`/api/projects/${projectId}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect(
      (detail.body as { data: { milestones: unknown[] } }).data.milestones,
    ).toHaveLength(4);

    await request(http)
      .get(`/api/projects/${projectId}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${second.token}`)
      .expect(403);
    await request(http)
      .get('/api/projects/11111111-1111-4111-8111-111111111111')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(404);
    await request(http)
      .get('/api/projects/not-a-uuid')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(400);
  });

  it('creates neither project nor milestone when the nested payload fails validation', async () => {
    const { token, client } = await ownerWithClient();
    const beforeProjects = await prisma.project.count();
    const beforeMilestones = await prisma.milestone.count();

    await createProject(token, client.id, {
      title: 'Website',
      milestones: [
        {
          label: 'Valid',
          amountIdr: '1000000',
          trigger: 'DATE',
          readyOn: '2027-01-05',
        },
        {
          label: 'Invalid',
          amountIdr: '1000000',
          trigger: 'DATE',
          readyOn: 'not-a-date',
        },
      ],
    }).expect(400);

    expect(await prisma.project.count()).toBe(beforeProjects);
    expect(await prisma.milestone.count()).toBe(beforeMilestones);
  });
});
