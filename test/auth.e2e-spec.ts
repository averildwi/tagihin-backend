import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp } from './utils/create-app.js';

let ipCounter = 0;
const nextIp = () => `203.0.113.${++ipCounter}`;
let emailCounter = 0;
const uniqueEmail = () =>
  `auth-e2e-${Date.now()}-${++emailCounter}@example.test`;
const PASSWORD = 'sample-password';

describe('Auth (e2e, real database)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let hashing: HashingService;
  let http: App;

  beforeAll(async () => {
    ({ app } = await createApp());
    app.set('trust proxy', 1);
    prisma = app.get(PrismaService);
    hashing = app.get(HashingService);
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { email: { startsWith: 'auth-e2e-' } },
    });
    await app.close();
  });

  async function provisionUser(
    overrides: {
      email?: string;
      password?: string;
      isActive?: boolean;
    } = {},
  ) {
    const email = overrides.email ?? uniqueEmail();
    const password = overrides.password ?? PASSWORD;
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashing.hash(password),
        role: 'FREELANCER',
        isActive: overrides.isActive ?? true,
        emailVerifiedAt: new Date(),
      },
      select: { id: true, email: true },
    });
    return { ...user, password };
  }

  const login = (email: string, password: string, ip = nextIp()) =>
    request(http)
      .post('/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email, password });

  const me = (token: string, ip = nextIp()) =>
    request(http)
      .get('/api/auth/me')
      .set('X-Forwarded-For', ip)
      .set('Authorization', `Bearer ${token}`);

  async function signIn(email: string, password: string) {
    const res = await login(email, password).expect(200);
    return (res.body as { data: { accessToken: string } }).data.accessToken;
  }

  it('login returns data.accessToken in the body and no token in a header or URL', async () => {
    const { email, password } = await provisionUser();

    const res = await login(email, password).expect(200);
    const body = res.body as { message: string; data: { accessToken: string } };

    expect(body.message).toBe('Signed in');
    expect(typeof body.data.accessToken).toBe('string');
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
    await me(body.data.accessToken).expect(200);
  });

  it('answers an unknown email and a wrong password identically', async () => {
    await provisionUser();
    const plain = await login('nobody@example.test', 'whatever-password');
    const wrongUser = await provisionUser();
    const wrong = await login(wrongUser.email, 'whatever-password');

    const strip = (body: Record<string, unknown>) => ({
      ...body,
      timestamp: undefined,
    });
    expect(plain.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(strip(plain.body as Record<string, unknown>)).toEqual(
      strip(wrong.body as Record<string, unknown>),
    );
  });

  it('reveals a disabled account only after the correct password', async () => {
    const { email, password } = await provisionUser({ isActive: false });

    const wrong = await login(email, 'wrong-password');
    expect(wrong.status).toBe(401);
    expect((wrong.body as { message: string }).message).toBe(
      'Invalid credentials',
    );

    const valid = await login(email, password);
    expect(valid.status).toBe(403);
    expect((valid.body as { message: string }).message).toBe(
      'Account is disabled',
    );
  });

  it('/auth/me returns only the profile fields', async () => {
    const { email, password } = await provisionUser();
    const token = await signIn(email, password);

    const res = await me(token).expect(200);
    const body = res.body as {
      message: string;
      data: Record<string, unknown>;
    };
    expect(body.message).toBe('Profile loaded');
    expect(Object.keys(body.data).sort()).toEqual([
      'createdAt',
      'email',
      'emailVerifiedAt',
      'id',
      'role',
    ]);
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(JSON.stringify(body)).not.toContain('tokenVersion');
  });

  it('rejects a missing or malformed bearer token with 401', async () => {
    await request(http)
      .get('/api/auth/me')
      .set('X-Forwarded-For', nextIp())
      .expect(401);
    await me('not-a-jwt').expect(401);
  });

  it('change-password keeps this device, logs out old tokens, and rejects a wrong current password', async () => {
    const { email, password } = await provisionUser();
    const oldToken = await signIn(email, password);

    const wrong = await request(http)
      .post('/api/auth/change-password')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: 'wrong-password', newPassword: 'new-sample-password' });
    expect(wrong.status).toBe(400);
    expect((wrong.body as { message: string }).message).toBe(
      'Incorrect current password',
    );

    const res = await request(http)
      .post('/api/auth/change-password')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: password, newPassword: 'new-sample-password' })
      .expect(200);
    const newToken = (res.body as { data: { accessToken: string } }).data
      .accessToken;

    expect((res.body as { message: string }).message).toBe('Password changed');
    await me(oldToken).expect(401);
    await me(newToken).expect(200);
    await login(email, password).expect(401);
    await login(email, 'new-sample-password').expect(200);
  });

  it('logout-all ends every token of the user', async () => {
    const { email, password } = await provisionUser();
    const token = await signIn(email, password);

    const res = await request(http)
      .post('/api/auth/logout-all')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect((res.body as { message: string }).message).toBe('Sessions ended');
    await me(token).expect(401);
  });

  it('a disabled account token is rejected on the next request', async () => {
    const { id, email, password } = await provisionUser();
    const token = await signIn(email, password);

    await me(token).expect(200);
    await prisma.user.update({
      where: { id },
      data: { isActive: false, tokenVersion: { increment: 1 } },
    });
    await me(token).expect(401);
  });

  it('rejects extra body fields and explicit null passwords', async () => {
    const res = await loginAsBody({
      email: 'demo@example.test',
      password: PASSWORD,
      role: 'FREELANCER',
    });
    expect(res.status).toBe(400);
    expect((res.body as { message: string[] }).message).toEqual([
      'role: property role should not exist',
    ]);

    const nullPassword = await loginAsBody({
      email: 'demo@example.test',
      password: null,
    });
    expect(nullPassword.status).toBe(400);
  });

  function loginAsBody(body: Record<string, unknown>) {
    return request(http)
      .post('/api/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send(body);
  }

  it('answers the 6th login attempt within a minute from one IP with 429', async () => {
    const ip = '198.51.100.20';
    for (let i = 0; i < 5; i += 1) {
      expect((await login('nobody@example.test', 'whatever-password', ip)).status).toBe(401);
    }
    expect((await login('nobody@example.test', 'whatever-password', ip)).status).toBe(429);
  });
});
