import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../../generated/prisma/client.js';
import { HashingService } from '../common/hashing/hashing.service.js';
import type { JwtPayload } from '../common/types/auth-user.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { LoginDto } from './dto/login.dto.js';

const INVALID_CREDENTIALS = 'Invalid credentials';

const tokenUserSelect = {
  id: true,
  email: true,
  role: true,
  isActive: true,
  tokenVersion: true,
} satisfies Prisma.UserSelect;

/** What the API may show about a user. Never passwordHash or tokenVersion. */
export const profileSelect = {
  id: true,
  email: true,
  role: true,
  emailVerifiedAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class AuthService implements OnModuleInit {
  // Unknown emails are checked against this, so they cost the same scrypt run.
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly hashing: HashingService,
    private readonly jwt: JwtService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hashing.hash(randomBytes(16).toString('hex'));
  }

  async login({ email, password }: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { ...tokenUserSelect, passwordHash: true },
    });
    const passwordOk = await this.hashing.verify(
      password,
      user?.passwordHash ?? this.dummyHash,
    );
    if (!user?.passwordHash || !passwordOk) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    // Status only after the password: it is revealed to the owner, never to a guesser.
    if (!user.isActive) throw new ForbiddenException('Account is disabled');
    return { accessToken: await this.signToken(user) };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    const currentOk = await this.hashing.verify(
      dto.currentPassword,
      user?.passwordHash ?? this.dummyHash,
    );
    // 400, not 401: the session is valid, only the field is wrong.
    if (!user?.passwordHash || !currentOk) {
      throw new BadRequestException('Incorrect current password');
    }

    const passwordHash = await this.hashing.hash(dto.newPassword);
    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional on the hash we just verified: a concurrent change wins once.
      const changed = await tx.user.updateMany({
        where: { id: userId, passwordHash: user.passwordHash },
        data: {
          passwordHash,
          tokenVersion: { increment: 1 },
        },
      });
      if (changed.count === 0) {
        throw new BadRequestException('Incorrect current password');
      }
      const row = await tx.user.findUnique({
        where: { id: userId },
        select: tokenUserSelect,
      });
      if (!row) throw new UnauthorizedException();
      return row;
    });
    // Other devices are logged out; this one gets a fresh token.
    return { accessToken: await this.signToken(updated) };
  }

  async logoutAll(userId: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: profileSelect,
    });
    if (!user) throw new UnauthorizedException();
    return user;
  }

  private signToken(user: {
    id: string;
    email: string;
    tokenVersion: number;
  }): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      tv: user.tokenVersion,
    };
    return this.jwt.signAsync(payload);
  }
}
