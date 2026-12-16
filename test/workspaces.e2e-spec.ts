import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';

let ipCounter = 0;
const nextIp = () => `203.0.113.${++ipCounter}`;

describe('Workspaces (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const emailPrefix = 'ws-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({
      where: { owner: { email: { startsWith: emailPrefix } } },
    });
    await prisma.user.deleteMany({
      where: { email: { startsWith: emailPrefix } },
    });
    await app.close();
  });

  async function provisionOwner(workspaceName?: string) {
    const email = `${emailPrefix}${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
    const password = 'sample-password';
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashing.hash(password),
        role: 'FREELANCER',
        emailVerifiedAt: new Date(),
      },
      select: { id: true },
    });
    let workspace: { id: string; displayName: string } | null = null;
    if (workspaceName) {
      workspace = await prisma.workspace.create({
        data: { ownerId: user.id, displayName: workspaceName },
        select: { id: true, displayName: true },
      });
    }
    const loginRes = await request(http)
      .post('/api/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({ email, password })
      .expect(200);
    const token = (loginRes.body as { data: { accessToken: string } }).data
      .accessToken;
    return { user, workspace, token };
  }

  it('rejects unauthenticated requests', async () => {
    await request(http)
      .get('/api/workspaces/current')
      .set('X-Forwarded-For', nextIp())
      .expect(401);
  });

  it('returns NotFoundException when provisioning is incomplete', async () => {
    const { token } = await provisionOwner();

    const res = await request(http)
      .get('/api/workspaces/current')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    expect((res.body as { message: string }).message).toBe(
      'Workspace not found',
    );
  });

  it('returns only the owned workspace and ignores caller-chosen scope', async () => {
    const first = await provisionOwner('First Workspace');
    const second = await provisionOwner('Second Workspace');

    const res = await request(http)
      .get(`/api/workspaces/current?workspaceId=${second.workspace?.id}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);

    expect((res.body as { data: unknown }).data).toEqual({
      id: first.workspace?.id,
      displayName: 'First Workspace',
    });
  });
});
