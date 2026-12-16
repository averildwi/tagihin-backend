import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AgentRunner } from './agent-runner.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProposalsService } from '../proposals/proposals.service.js';
import { WorkspacesService } from '../workspaces/workspaces.service.js';
import { RunAgentCheckDto } from './dto/run-agent-check.dto.js';

@Injectable()
export class AgentChecksService {
  private readonly logger = new Logger(AgentChecksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly runner: AgentRunner,
    private readonly proposals: ProposalsService,
  ) {}

  async evaluateWorkspace(userId: string, dto: RunAgentCheckDto) {
    const workspace = await this.workspaces.requireOwnedWorkspace(userId);
    if (dto.projectIds) {
      await this.requireOwnedProjects(workspace.id, dto.projectIds);
    }

    let run;
    try {
      run = await this.runner.run({
        workspaceId: workspace.id,
        ...(dto.projectIds ? { projectIds: dto.projectIds } : {}),
      });
    } catch (error) {
      this.logger.error(
        `Agent evaluation failed for workspace ${workspace.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      throw new ServiceUnavailableException('Agent check unavailable');
    }

    const attributable = run.candidates.filter((candidate) =>
      candidate.facts.every((fact) =>
        run.observedFacts.has(`${fact.kind}:${fact.recordId}`),
      ),
    );
    const admitted = await this.proposals.admitBoardCandidates(
      workspace.id,
      attributable,
      'AGENT',
    );
    return {
      proposalCount: admitted.proposalCount,
      discardedStaleCount: admitted.discardedStaleCount,
      trace: run.trace,
    };
  }

  private async requireOwnedProjects(
    workspaceId: string,
    projectIds: string[],
  ): Promise<void> {
    const projects = await this.prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: {
        id: true,
        client: { select: { workspaceId: true } },
      },
    });
    if (projects.length !== projectIds.length) {
      throw new NotFoundException('Project not found');
    }
    if (
      projects.some((project) => project.client.workspaceId !== workspaceId)
    ) {
      throw new ForbiddenException('Access denied');
    }
  }
}
