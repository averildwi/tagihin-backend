import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService, workspaceSelect } from './workspaces.service.js';

describe('WorkspacesService', () => {
  let service: WorkspacesService;
  let prisma: { workspace: { findUnique: Mock } };

  beforeEach(async () => {
    prisma = { workspace: { findUnique: vi.fn() } };
    const moduleRef = await Test.createTestingModule({
      providers: [
        WorkspacesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = moduleRef.get(WorkspacesService);
  });

  describe('WorkspacesService.current', () => {
    it('returns the workspace owned by the authenticated user with an explicit select', async () => {
      prisma.workspace.findUnique.mockResolvedValue({
        id: 'ws-1',
        displayName: 'Demo Workspace',
      });

      await expect(service.current('user-1')).resolves.toEqual({
        id: 'ws-1',
        displayName: 'Demo Workspace',
      });
      expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
        where: { ownerId: 'user-1' },
        select: workspaceSelect,
      });
    });

    it('throws NotFoundException when provisioning is incomplete', async () => {
      prisma.workspace.findUnique.mockResolvedValue(null);

      await expect(service.current('user-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
