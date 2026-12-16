import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { DispatchSweepService } from './dispatch-sweep.service.js';
import { DispatchSweepWorker } from './dispatch-sweep.worker.js';
import { EmailHandoffService } from './email-handoff.service.js';
import { FetchResendTransport } from './fetch-resend.transport.js';
import { ProposalsController } from './proposals.controller.js';
import { ProposalsService } from './proposals.service.js';
import { RESEND_TRANSPORT } from './resend-transport.js';

@Module({
  imports: [WorkspacesModule],
  controllers: [ProposalsController],
  providers: [
    ProposalsService,
    EmailHandoffService,
    DispatchSweepService,
    DispatchSweepWorker,
    { provide: RESEND_TRANSPORT, useClass: FetchResendTransport },
  ],
  exports: [ProposalsService],
})
export class ProposalsModule {}
