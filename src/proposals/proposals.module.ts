import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { ProposalsService } from './proposals.service.js';

@Module({
  imports: [WorkspacesModule],
  providers: [ProposalsService],
  exports: [ProposalsService],
})
export class ProposalsModule {}
