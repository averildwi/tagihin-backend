import { Module } from '@nestjs/common';
import { ProposalsModule } from '../proposals/proposals.module.js';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { AgentChecksController } from './agent-checks.controller.js';
import { AgentChecksService } from './agent-checks.service.js';
import { AgentRunner } from './agent-runner.js';
import { FetchLlmTransport } from './fetch-llm.transport.js';
import { LlmAdapter } from './llm.adapter.js';
import { LLM_TRANSPORT } from './llm-transport.js';
import { AgentToolsService } from './tools/agent-tools.service.js';

@Module({
  imports: [WorkspacesModule, ProposalsModule],
  controllers: [AgentChecksController],
  providers: [
    AgentChecksService,
    AgentToolsService,
    AgentRunner,
    LlmAdapter,
    { provide: LLM_TRANSPORT, useClass: FetchLlmTransport },
  ],
  exports: [AgentChecksService],
})
export class AgentChecksModule {}
