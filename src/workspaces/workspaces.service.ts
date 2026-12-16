import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const workspaceSelect = {
  id: true,
  displayName: true,
} satisfies Prisma.WorkspaceSelect;

@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Reads the single workspace owned by the authenticated user. */
  async current(userId: string) {
    return this.requireOwnedWorkspace(userId);
  }

  /** Resolves ownership from the authenticated user, never from caller-supplied scope. */
  async requireOwnedWorkspace(userId: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { ownerId: userId },
      select: workspaceSelect,
    });
    if (!workspace) throw new NotFoundException('Workspace not found');
    return workspace;
  }
}
