import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { IncomeSummariesController } from './income-summaries.controller.js';
import { IncomeSummariesService } from './income-summaries.service.js';

@Module({
  imports: [WorkspacesModule],
  controllers: [IncomeSummariesController],
  providers: [IncomeSummariesService],
})
export class IncomeSummariesModule {}
