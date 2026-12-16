import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JwtStrategy } from './jwt.strategy.js';

describe('JwtStrategy.validate', () => {
  let strategy: JwtStrategy;
  let prisma: { user: { findUnique: Mock } };
  const active = {
    id: 'u1',
    email: 'demo@example.test',
    role: 'FREELANCER',
    isActive: true,
    tokenVersion: 3,
  };

  beforeEach(async () => {
    prisma = { user: { findUnique: vi.fn() } };
    const moduleRef = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'x'.repeat(32) },
        },
      ],
    }).compile();
    strategy = moduleRef.get(JwtStrategy);
  });

  it('returns the AuthUser with the role read from the database', async () => {
    prisma.user.findUnique.mockResolvedValue(active);

    await expect(
      strategy.validate({
        sub: 'u1',
        email: 'demo@example.test',
        tv: 3,
      }),
    ).resolves.toEqual({
      id: 'u1',
      email: 'demo@example.test',
      role: 'FREELANCER',
    });
  });

  it.each([
    ['the user is gone', null],
    ['the account is disabled', { ...active, isActive: false }],
    ['tokenVersion moved on', { ...active, tokenVersion: 4 }],
  ])('rejects the token when %s', async (_case, row) => {
    prisma.user.findUnique.mockResolvedValue(row);

    await expect(
      strategy.validate({
        sub: 'u1',
        email: 'demo@example.test',
        tv: 3,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token without tv without querying the user', async () => {
    const legacy = {
      sub: 'u1',
      email: 'demo@example.test',
    } as unknown as Parameters<JwtStrategy['validate']>[0];

    await expect(strategy.validate(legacy)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
});
