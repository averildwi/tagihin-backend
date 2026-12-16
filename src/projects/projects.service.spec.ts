import {
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { ProjectsService, projectDetailSelect, projectSelect } from './projects.service.js';

describe('ProjectsService', () => {
  let service: ProjectsService;
  let prisma: {
    client: { findUnique: Mock };
    project: { create: Mock; findMany: Mock; count: Mock; findUnique: Mock };
    $transaction: Mock;
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  beforeEach(async () => {
    prisma = {
      client: { findUnique: vi.fn() },
      project: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
      },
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
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
      ],
    }).compile();
    service = moduleRef.get(ProjectsService);
  });

  const input = {
    title: 'Website',
    milestones: [
      {
        label: 'Kickoff',
        amountIdr: '1000000',
        trigger: 'DATE' as const,
        readyOn: '2027-01-05',
      },
      {
        label: 'Revision',
        amountIdr: '2400000',
        trigger: 'PROGRESS' as const,
        progressCondition: 'Revision confirmed',
        agreedDueOn: '2027-01-12',
      },
    ],
  };

  describe('ProjectsService.create', () => {
    it('rejects a missing client without creating a project', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.create(input, 'client-1', 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it('rejects a client owned by another workspace without writing', async () => {
      prisma.client.findUnique.mockResolvedValue({
        id: 'client-1',
        workspaceId: 'ws-other',
      });

      await expect(
        service.create(input, 'client-1', 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it('creates the project and all milestones with authoritative values', async () => {
      prisma.client.findUnique.mockResolvedValue({
        id: 'client-1',
        workspaceId: 'ws-1',
      });
      prisma.project.create.mockResolvedValue({
        id: 'project-1',
        clientId: 'client-1',
        title: 'Website',
        createdAt: new Date('2026-12-16T00:00:00.000Z'),
        milestones: [],
      });

      await service.create(input, 'client-1', 'user-1');

      expect(prisma.project.create).toHaveBeenCalledWith({
        data: {
          clientId: 'client-1',
          title: 'Website',
          milestones: {
            create: [
              {
                label: 'Kickoff',
                amountIdr: 1000000n,
                trigger: 'DATE',
                readyOn: new Date('2027-01-05T00:00:00.000Z'),
                progressCondition: null,
                agreedDueOn: null,
              },
              {
                label: 'Revision',
                amountIdr: 2400000n,
                trigger: 'PROGRESS',
                readyOn: null,
                progressCondition: 'Revision confirmed',
                agreedDueOn: new Date('2027-01-12T00:00:00.000Z'),
              },
            ],
          },
        },
        select: projectDetailSelect,
      });
    });
  });

  describe('ProjectsService.findAll', () => {
    it('scopes the list to the owner workspace and keeps an unowned filter empty', async () => {
      prisma.project.findMany.mockResolvedValue([]);
      prisma.project.count.mockResolvedValue(0);

      await service.findAll(
        {
          page: 1,
          limit: 20,
          skip: 0,
          clientId: '11111111-1111-4111-8111-111111111111',
        },
        'user-1',
      );

      const where = {
        client: { workspaceId: 'ws-1' },
        clientId: '11111111-1111-4111-8111-111111111111',
      };
      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where,
        select: projectSelect,
        skip: 0,
        take: 20,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      expect(prisma.project.count).toHaveBeenCalledWith({ where });
    });
  });

  describe('ProjectsService.findOne', () => {
    it('throws NotFoundException for an absent project', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      await expect(
        service.findOne('project-1', 'user-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException for a foreign project', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'project-1',
        clientId: 'client-1',
        title: 'Website',
        createdAt: new Date(),
        milestones: [],
        client: { workspaceId: 'ws-other' },
      });

      await expect(
        service.findOne('project-1', 'user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
