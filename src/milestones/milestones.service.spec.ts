import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { MilestonesService } from './milestones.service.js';

describe('MilestonesService.confirmProgress', () => {
  let service: MilestonesService;
  let prisma: {
    milestone: { findUnique: Mock; updateMany: Mock };
  };
  let workspaces: { requireOwnedWorkspace: Mock };

  const baseRow = {
    id: 'ms-1',
    label: 'Revision',
    amountIdr: 2400000n,
    trigger: 'PROGRESS',
    readyOn: null,
    progressCondition: 'Revision confirmed',
    progressConfirmedAt: null,
    agreedDueOn: null,
    project: { client: { workspaceId: 'ws-1' } },
  };

  beforeEach(async () => {
    prisma = {
      milestone: { findUnique: vi.fn(), updateMany: vi.fn() },
    };
    workspaces = {
      requireOwnedWorkspace: vi
        .fn()
        .mockResolvedValue({ id: 'ws-1', displayName: 'Demo' }),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        MilestonesService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
      ],
    }).compile();
    service = moduleRef.get(MilestonesService);
  });

  it('rejects a missing milestone without writing', async () => {
    prisma.milestone.findUnique.mockResolvedValue(null);

    await expect(
      service.confirmProgress('ms-1', 'user-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.milestone.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a foreign milestone without writing', async () => {
    prisma.milestone.findUnique.mockResolvedValue({
      ...baseRow,
      project: { client: { workspaceId: 'ws-other' } },
    });

    await expect(
      service.confirmProgress('ms-1', 'user-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.milestone.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a date-triggered milestone without writing', async () => {
    prisma.milestone.findUnique.mockResolvedValue({
      ...baseRow,
      trigger: 'DATE',
      readyOn: new Date('2027-01-05T00:00:00.000Z'),
      progressCondition: null,
    });

    await expect(
      service.confirmProgress('ms-1', 'user-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.milestone.updateMany).not.toHaveBeenCalled();
  });

  it('confirms a progress milestone once and returns the derived READY state', async () => {
    const confirmedAt = new Date('2026-12-16T10:00:00.000Z');
    prisma.milestone.findUnique
      .mockResolvedValueOnce(baseRow)
      .mockResolvedValueOnce({
        ...baseRow,
        progressConfirmedAt: confirmedAt,
      });
    prisma.milestone.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.confirmProgress('ms-1', 'user-1');

    expect(prisma.milestone.updateMany).toHaveBeenCalledWith({
      where: { id: 'ms-1', progressConfirmedAt: null },
      data: { progressConfirmedAt: expect.any(Date) as unknown },
    });
    expect(result).toMatchObject({
      id: 'ms-1',
      amountIdr: '2400000',
      status: 'READY',
      progressConfirmedAt: confirmedAt.toISOString(),
      invoiceId: null,
    });
  });

  it('returns the existing state on a repeat confirmation without creating anything', async () => {
    const confirmedAt = new Date('2026-12-16T10:00:00.000Z');
    prisma.milestone.findUnique
      .mockResolvedValueOnce({ ...baseRow, progressConfirmedAt: confirmedAt })
      .mockResolvedValueOnce({ ...baseRow, progressConfirmedAt: confirmedAt });
    prisma.milestone.updateMany.mockResolvedValue({ count: 0 });

    const result = await service.confirmProgress('ms-1', 'user-1');

    expect(prisma.milestone.updateMany).toHaveBeenCalledWith({
      where: { id: 'ms-1', progressConfirmedAt: null },
      data: { progressConfirmedAt: expect.any(Date) as unknown },
    });
    expect(result).toMatchObject({
      status: 'READY',
      progressConfirmedAt: confirmedAt.toISOString(),
    });
  });
});
