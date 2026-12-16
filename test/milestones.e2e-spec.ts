import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import { nextIp, provisionOwner, signIn } from './utils/fixtures.js';

describe('Milestone progress (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'milestones-e2e-';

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

  async function provisionMilestones() {
    const owner = await provisionOwner(prisma, hashing, { prefix });
    const other = await provisionOwner(prisma, hashing, { prefix });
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
              label: 'Progress',
              amountIdr: 2400000n,
              trigger: 'PROGRESS',
              progressCondition: 'Revision confirmed',
            },
            {
              label: 'Date',
              amountIdr: 1000000n,
              trigger: 'DATE',
              readyOn: new Date('2027-01-05T00:00:00.000Z'),
            },
          ],
        },
      },
      select: {
        milestones: { select: { id: true, trigger: true } },
      },
    });
    const progress = project.milestones.find((m) => m.trigger === 'PROGRESS');
    const date = project.milestones.find((m) => m.trigger === 'DATE');
    if (!progress || !date) throw new Error('milestones not created');
    return {
      owner,
      other,
      progress,
      date,
      token: await signIn(http, owner.email, owner.password),
      otherToken: await signIn(http, other.email, other.password),
    };
  }

  const confirm = (token: string, milestoneId: string) =>
    request(http)
      .post(`/api/milestones/${milestoneId}/confirm-progress`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`);

  it('rejects unauthenticated, foreign and date-triggered actions without writing', async () => {
    const { token, otherToken, progress, date } = await provisionMilestones();

    await request(http)
      .post(`/api/milestones/${progress.id}/confirm-progress`)
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await confirm(otherToken, progress.id).expect(403);
    await confirm(token, date.id).expect(400);
    await confirm(token, '11111111-1111-4111-8111-111111111111').expect(404);

    const untouched = await prisma.milestone.findUniqueOrThrow({
      where: { id: progress.id },
      select: { progressConfirmedAt: true },
    });
    expect(untouched.progressConfirmedAt).toBeNull();
  });

  it('confirms progress once, returns READY, and keeps the first timestamp on repeats', async () => {
    const { token, progress } = await provisionMilestones();

    const first = await confirm(token, progress.id).expect(200);
    const firstBody = first.body as {
      message: string;
      data: { progressConfirmedAt: string; status: string; invoiceId: null };
    };
    expect(firstBody.message).toBe('Progress confirmed');
    expect(firstBody.data.status).toBe('READY');
    expect(firstBody.data.invoiceId).toBeNull();
    expect(firstBody.data.progressConfirmedAt).toBeTruthy();

    const repeat = await confirm(token, progress.id).expect(200);
    expect(
      (repeat.body as { data: { progressConfirmedAt: string } }).data
        .progressConfirmedAt,
    ).toBe(firstBody.data.progressConfirmedAt);

    const [a, b] = await Promise.all([
      confirm(token, progress.id),
      confirm(token, progress.id),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const stored = await prisma.milestone.findUniqueOrThrow({
      where: { id: progress.id },
      select: { progressConfirmedAt: true },
    });
    expect(stored.progressConfirmedAt?.toISOString()).toBe(
      firstBody.data.progressConfirmedAt,
    );
  });
});
