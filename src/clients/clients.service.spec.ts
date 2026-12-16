import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { ClientsService, clientSelect } from './clients.service.js';

describe('ClientsService', () => {
  let service: ClientsService;
  let prisma: {
    client: { create: Mock; findMany: Mock; count: Mock };
    $transaction: Mock;
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    prisma = {
      client: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
      $transaction: vi.fn((operations: Promise<unknown>[]) =>
        Promise.all(operations),
      ),
    };
    workspaces = {
      requireOwnedWorkspace: vi
        .fn()
        .mockResolvedValue({ id: 'ws-1', displayName: 'Demo' }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ClientsService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
      ],
    }).compile();
    service = moduleRef.get(ClientsService);
  });

  describe('ClientsService.create', () => {
    it('inserts under the authenticated owner workspace', async () => {
      prisma.client.create.mockResolvedValue({
        id: 'client-1',
        displayName: 'Studio Demo',
        email: 'studio@example.test',
        createdAt: new Date('2026-12-16T00:00:00.000Z'),
      });

      await service.create(
        { displayName: 'Studio Demo', email: 'studio@example.test' },
        'user-1',
      );

      expect(workspaces.requireOwnedWorkspace).toHaveBeenCalledWith('user-1');
      expect(prisma.client.create).toHaveBeenCalledWith({
        data: {
          workspaceId: 'ws-1',
          displayName: 'Studio Demo',
          email: 'studio@example.test',
        },
        select: clientSelect,
      });
    });

    it('rejects when provisioning is incomplete without writing', async () => {
      workspaces.requireOwnedWorkspace.mockRejectedValue(
        new NotFoundException('Workspace not found'),
      );

      await expect(
        service.create(
          { displayName: 'Studio Demo', email: 'studio@example.test' },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.client.create).not.toHaveBeenCalled();
    });
  });

  describe('ClientsService.findAll', () => {
    it('scopes to the owner workspace and searches name or email case-insensitively', async () => {
      prisma.client.findMany.mockResolvedValue([]);
      prisma.client.count.mockResolvedValue(0);

      const result = await service.findAll(
        { page: 1, limit: 20, skip: 0, search: 'Studio' },
        'user-1',
      );

      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: {
          workspaceId: 'ws-1',
          OR: [
            { displayName: { contains: 'Studio', mode: 'insensitive' } },
            { email: { contains: 'Studio', mode: 'insensitive' } },
          ],
        },
        select: clientSelect,
        skip: 0,
        take: 20,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
    });
  });
});
