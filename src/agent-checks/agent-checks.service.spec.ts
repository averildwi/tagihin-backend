import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Mock } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { AgentChecksService } from './agent-checks.service.js';
import { AgentRunner } from './agent-runner.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const milestoneId = '22222222-2222-4222-8222-222222222222';

describe('AgentChecksService.evaluateWorkspace', () => {
  let service: AgentChecksService;
  let prisma: { project: { findMany: Mock } };
  let workspaces: { requireOwnedWorkspace: Mock };
  let runner: { run: Mock };
  let proposals: { admitBoardCandidates: Mock };

  beforeEach(async () => {
    prisma = { project: { findMany: vi.fn() } };
    workspaces = {
      requireOwnedWorkspace: vi
        .fn()
        .mockResolvedValue({ id: 'ws-1', displayName: 'Demo' }),
    };
    runner = { run: vi.fn() };
    proposals = { admitBoardCandidates: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentChecksService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkspacesService, useValue: workspaces },
        { provide: AgentRunner, useValue: runner },
        { provide: ProposalsService, useValue: proposals },
      ],
    }).compile();
    service = moduleRef.get(AgentChecksService);
  });

  it('rejects explicit foreign projects before invoking the agent', async () => {
    prisma.project.findMany.mockResolvedValue([
      {
        id: projectId,
        client: { workspaceId: 'ws-other' },
      },
    ]);

    await expect(
      service.evaluateWorkspace('user-1', { projectIds: [projectId] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('rejects missing explicit projects before invoking the agent', async () => {
    prisma.project.findMany.mockResolvedValue([]);

    await expect(
      service.evaluateWorkspace('user-1', { projectIds: [projectId] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('maps provider failures to 503 without admitting proposals', async () => {
    runner.run.mockRejectedValue(new Error('provider timeout'));

    await expect(
      service.evaluateWorkspace('user-1', {}),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(proposals.admitBoardCandidates).not.toHaveBeenCalled();
  });

  it('drops invented facts and admits only attributable candidates with the observed trace', async () => {
    const trace = [
      {
        tool: 'read_project_milestones',
        durationMs: 3,
        outcome: 'OK',
        recordCount: 1,
      },
    ];
    runner.run.mockResolvedValue({
      candidates: [
        {
          type: 'ISSUE_INVOICE',
          targetId: milestoneId,
          facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
          reason: 'Ready',
        },
        {
          type: 'WAIT',
          targetId: milestoneId,
          facts: [{ kind: 'MILESTONE', recordId: 'invented-id' }],
          reason: 'Invented fact',
        },
      ],
      trace,
      observedFacts: new Set([`MILESTONE:${milestoneId}`]),
    });
    proposals.admitBoardCandidates.mockResolvedValue({
      proposalCount: 1,
      discardedStaleCount: 0,
    });

    const result = await service.evaluateWorkspace('user-1', {});

    expect(proposals.admitBoardCandidates).toHaveBeenCalledWith(
      'ws-1',
      [
        {
          type: 'ISSUE_INVOICE',
          targetId: milestoneId,
          facts: [{ kind: 'MILESTONE', recordId: milestoneId }],
          reason: 'Ready',
        },
      ],
      'AGENT',
    );
    expect(result).toEqual({
      proposalCount: 1,
      discardedStaleCount: 0,
      trace,
    });
  });
});
