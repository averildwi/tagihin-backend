import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { HashingService } from '../src/common/hashing/hashing.service.js';

interface SeedInput {
  email: string;
  password: string;
  workspaceName: string;
}

interface SeedResult {
  created: boolean;
  userId: string;
  workspaceId: string;
}

function requireSeedValue(name: string): string {
  const raw = process.env[name];
  if (!raw || !raw.trim()) {
    throw new Error(`${name} is required to provision the demo account`);
  }
  return raw;
}

function readSeedInput(): SeedInput {
  const email = requireSeedValue('DEMO_SEED_EMAIL').trim().toLowerCase();
  const password = requireSeedValue('DEMO_SEED_PASSWORD');
  const workspaceName = requireSeedValue('DEMO_WORKSPACE_NAME').trim();

  return { email, password, workspaceName };
}

async function seedDemoAccount(
  prisma: PrismaClient,
  input: SeedInput,
): Promise<SeedResult> {
  const hashing = new HashingService();

  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { email: input.email },
      select: { id: true, workspace: { select: { id: true } } },
    });

    if (existing?.workspace) {
      return {
        created: false,
        userId: existing.id,
        workspaceId: existing.workspace.id,
      };
    }

    if (existing) {
      const workspace = await tx.workspace.create({
        data: { ownerId: existing.id, displayName: input.workspaceName },
        select: { id: true },
      });
      return { created: false, userId: existing.id, workspaceId: workspace.id };
    }

    const passwordHash = await hashing.hash(input.password);
    const user = await tx.user.create({
      data: {
        email: input.email,
        passwordHash,
        role: 'FREELANCER',
        isActive: true,
        emailVerifiedAt: new Date(),
        workspace: { create: { displayName: input.workspaceName } },
      },
      select: { id: true, workspace: { select: { id: true } } },
    });

    if (!user.workspace) {
      throw new Error('Demo workspace was not created');
    }

    return { created: true, userId: user.id, workspaceId: user.workspace.id };
  });
}

async function main(): Promise<void> {
  const input = readSeedInput();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to seed the database');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg(connectionString),
  });

  try {
    const result = await seedDemoAccount(prisma, input);
    console.log(
      result.created
        ? `Provisioned demo account ${input.email} with workspace ${result.workspaceId}`
        : `Demo account ${input.email} already provisioned`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

await main();
