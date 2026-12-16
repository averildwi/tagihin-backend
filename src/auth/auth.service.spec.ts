import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { HashingService } from '../common/hashing/hashing.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService, profileSelect } from './auth.service.js';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: { findUnique: Mock; updateMany: Mock };
    $transaction: Mock;
  };
  let tx: { user: { updateMany: Mock; findUnique: Mock } };
  const hashing = new HashingService();
  const jwt = new JwtService({ secret: 'x'.repeat(32) });
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashing.hash('sample-password');
  });

  beforeEach(async () => {
    tx = { user: { updateMany: vi.fn(), findUnique: vi.fn() } };
    prisma = {
      user: { findUnique: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: HashingService, useValue: hashing },
        { provide: JwtService, useValue: jwt },
      ],
    }).compile();
    service = moduleRef.get(AuthService);
    await service.onModuleInit();
  });

  const user = (over: Record<string, unknown> = {}) => ({
    id: 'u1',
    email: 'demo@example.test',
    role: 'FREELANCER',
    isActive: true,
    tokenVersion: 2,
    passwordHash,
    ...over,
  });

  describe('AuthService.login', () => {
    it('returns { accessToken } whose payload is { sub, email, tv } without role', async () => {
      prisma.user.findUnique.mockResolvedValue(user());

      const { accessToken } = await service.login({
        email: 'demo@example.test',
        password: 'sample-password',
      });

      const claims = jwt.decode<Record<string, unknown>>(accessToken);
      expect(claims).toMatchObject({
        sub: 'u1',
        email: 'demo@example.test',
        tv: 2,
      });
      expect(claims).not.toHaveProperty('role');
    });

    it('answers an unknown email and a wrong password with the same error', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(null);
      const unknown = await service
        .login({
          email: 'nobody@example.test',
          password: 'sample-password',
        })
        .catch((error: unknown) => error);
      prisma.user.findUnique.mockResolvedValueOnce(user());
      const wrong = await service
        .login({
          email: 'demo@example.test',
          password: 'wrong-password',
        })
        .catch((error: unknown) => error);

      expect(unknown).toBeInstanceOf(UnauthorizedException);
      expect(wrong).toBeInstanceOf(UnauthorizedException);
      expect((unknown as Error).message).toBe((wrong as Error).message);
    });

    it('verifies unknown or passwordless accounts against the dummy hash', async () => {
      const verify = vi.spyOn(hashing, 'verify');
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({
          email: 'nobody@example.test',
          password: 'sample-password',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(verify).toHaveBeenCalledWith(
        'sample-password',
        expect.stringMatching(/^[0-9a-f]{32}:[0-9a-f]{128}$/),
      );
      verify.mockRestore();
    });

    it('treats an account without a password as invalid credentials', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ passwordHash: null }));
      await expect(
        service.login({
          email: 'demo@example.test',
          password: 'sample-password',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('reveals a disabled account only after the password is correct', async () => {
      prisma.user.findUnique.mockResolvedValue(user({ isActive: false }));
      await expect(
        service.login({
          email: 'demo@example.test',
          password: 'wrong-password',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        service.login({
          email: 'demo@example.test',
          password: 'sample-password',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('AuthService.me', () => {
    it('uses the explicit profile select and never reads secret fields', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        email: 'demo@example.test',
        role: 'FREELANCER',
        emailVerifiedAt: new Date(),
        createdAt: new Date(),
      });

      await service.me('u1');

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u1' },
        select: profileSelect,
      });
      expect(Object.keys(profileSelect)).not.toContain('passwordHash');
      expect(Object.keys(profileSelect)).not.toContain('tokenVersion');
    });

    it('throws UnauthorizedException when the user is missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.me('u1')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  describe('AuthService.changePassword', () => {
    it('rejects a wrong current password without writing', async () => {
      prisma.user.findUnique.mockResolvedValue({ passwordHash });

      await expect(
        service.changePassword('u1', {
          currentPassword: 'wrong-password',
          newPassword: 'new-sample-password',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(tx.user.updateMany).not.toHaveBeenCalled();
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('conditionally writes the new hash and bumps tokenVersion in one transaction', async () => {
      prisma.user.findUnique.mockResolvedValue({ passwordHash });
      tx.user.updateMany.mockResolvedValue({ count: 1 });
      tx.user.findUnique.mockResolvedValue(
        user({ tokenVersion: 3 }),
      );

      const { accessToken } = await service.changePassword('u1', {
        currentPassword: 'sample-password',
        newPassword: 'new-sample-password',
      });

      const claims = jwt.decode<Record<string, unknown>>(accessToken);
      expect(claims).toMatchObject({ sub: 'u1', tv: 3 });
      const [call] = tx.user.updateMany.mock.calls[0] as [
        {
          where: { id: string; passwordHash: string };
          data: { passwordHash: string; tokenVersion: unknown };
        },
      ];
      expect(call.where).toEqual({ id: 'u1', passwordHash });
      expect(call.data.tokenVersion).toEqual({ increment: 1 });
      await expect(
        hashing.verify('new-sample-password', call.data.passwordHash),
      ).resolves.toBe(true);
    });

    it('fails a concurrent stale change with the same current-password error', async () => {
      prisma.user.findUnique.mockResolvedValue({ passwordHash });
      tx.user.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.changePassword('u1', {
          currentPassword: 'sample-password',
          newPassword: 'new-sample-password',
        }),
      ).rejects.toMatchObject({
        constructor: BadRequestException,
        message: 'Incorrect current password',
      });
      expect(tx.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('AuthService.logoutAll', () => {
    it('increments tokenVersion atomically', async () => {
      prisma.user.updateMany.mockResolvedValue({ count: 1 });

      await service.logoutAll('u1');

      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { tokenVersion: { increment: 1 } },
      });
    });
  });
});
