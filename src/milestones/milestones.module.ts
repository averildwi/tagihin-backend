import { Module } from '@nestjs/common';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { ProposalsModule } from '../proposals/proposals.module.js';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { MilestonesController } from './milestones.controller.js';
import { MilestonesService } from './milestones.service.js';

@Module({
  imports: [WorkspacesModule, InvoicesModule, ProposalsModule],
  controllers: [MilestonesController],
  providers: [MilestonesService],
})
export class MilestonesModule {}
