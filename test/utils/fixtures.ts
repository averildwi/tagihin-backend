import { randomUUID } from 'node:crypto';
import type { App } from 'supertest/types.js';
import request from 'supertest';
import { HashingService } from '../../src/common/hashing/hashing.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

let ipCounter = 0;

/** A fresh client IP per helper call so strict auth throttles do not leak across requests. */
export function nextIp(): string {
  return `203.0.113.${++ipCounter}`;
}

export const TEST_PASSWORD = 'sample-password';

export interface ProvisionedOwner {
  email: string;
  password: string;
  user: { id: string };
  workspace: { id: string; displayName: string } | null;
}

export async function provisionOwner(
  prisma: PrismaService,
  hashing: HashingService,
  options: {
    prefix?: string;
    workspaceName?: string;
    withWorkspace?: boolean;
    email?: string;
  } = {},
): Promise<ProvisionedOwner> {
  const email =
    options.email ??
    `${options.prefix ?? 'e2e'}-${randomUUID()}@example.test`;
  const password = TEST_PASSWORD;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await hashing.hash(password),
      role: 'FREELANCER',
      emailVerifiedAt: new Date(),
      ...(options.withWorkspace === false
        ? {}
        : {
            workspace: {
              create: {
                displayName: options.workspaceName ?? 'Test Workspace',
              },
            },
          }),
    },
    select: {
      id: true,
      workspace: { select: { id: true, displayName: true } },
    },
  });
  return {
    email,
    password,
    user: { id: user.id },
    workspace: user.workspace,
  };
}

export async function signIn(
  http: App,
  email: string,
  password: string = TEST_PASSWORD,
): Promise<string> {
  const res = await request(http)
    .post('/api/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email, password })
    .expect(200);
  return (res.body as { data: { accessToken: string } }).data.accessToken;
}
