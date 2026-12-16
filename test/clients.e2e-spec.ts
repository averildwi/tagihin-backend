import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';
import {
  nextIp,
  provisionOwner,
  signIn,
} from './utils/fixtures.js';

describe('Clients (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;
  const prefix = 'clients-e2e-';

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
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

  async function ownerWithToken() {
    const owner = await provisionOwner(prisma, hashing, { prefix });
    const token = await signIn(http, owner.email, owner.password);
    return { ...owner, token };
  }

  it('rejects unauthenticated clients requests', async () => {
    await request(http)
      .get('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await request(http)
      .post('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .send({ displayName: 'Studio', email: 'studio@example.test' })
      .expect(401);
  });

  it('rejects malformed fields without writing', async () => {
    const { token } = await ownerWithToken();

    const cases = [
      { displayName: '   ', email: 'studio@example.test' },
      { displayName: 'Studio Demo', email: 'not-an-email' },
      { displayName: 123, email: 'studio@example.test' },
      { displayName: null, email: 'studio@example.test' },
      { displayName: 'Studio Demo', email: 'studio@example.test', extra: true },
    ];
    for (const body of cases) {
      await request(http)
        .post('/api/clients')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(400);
    }

    const count = await prisma.client.count({
      where: { workspace: { owner: { email: { startsWith: prefix } } } },
    });
    expect(count).toBe(0);
  });

  it('creates, searches and lists only the owner workspace clients', async () => {
    const first = await ownerWithToken();
    const second = await ownerWithToken();

    const created = await request(http)
      .post('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .send({ displayName: '  Studio Demo  ', email: '  Studio@Example.Test ' })
      .expect(201);
    const body = created.body as {
      message: string;
      data: Record<string, unknown>;
    };
    expect(body.message).toBe('Client created');
    expect(Object.keys(body.data).sort()).toEqual([
      'createdAt',
      'displayName',
      'email',
      'id',
    ]);
    expect(body.data).toMatchObject({
      displayName: 'Studio Demo',
      email: 'studio@example.test',
    });

    await request(http)
      .post('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .send({ displayName: 'Other Studio', email: 'other@example.test' })
      .expect(201);

    const foreign = await request(http)
      .post('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${second.token}`)
      .send({ displayName: 'Foreign Studio', email: 'foreign@example.test' })
      .expect(201);
    const foreignId = (foreign.body as { data: { id: string } }).data.id;

    const searched = await request(http)
      .get('/api/clients?search=studio')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    const searchedBody = searched.body as {
      data: { displayName: string }[];
      meta: { total: number };
    };
    expect(searchedBody.meta.total).toBe(2);
    expect(searchedBody.data.map((client) => client.displayName).sort()).toEqual([
      'Other Studio',
      'Studio Demo',
    ]);

    const list = await request(http)
      .get('/api/clients?limit=1&page=2')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    const listBody = list.body as {
      data: Record<string, unknown>[];
      meta: { total: number; page: number; limit: number; totalPages: number };
    };
    expect(listBody.meta).toEqual({ total: 2, page: 2, limit: 1, totalPages: 2 });
    expect(listBody.data).toHaveLength(1);
    expect(JSON.stringify(listBody)).not.toContain(foreignId);

    const foreignList = await request(http)
      .get('/api/clients')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${second.token}`)
      .expect(200);
    expect(
      (foreignList.body as { data: { displayName: string }[] }).data.map(
        (client) => client.displayName,
      ),
    ).toEqual(['Foreign Studio']);
  });
});
