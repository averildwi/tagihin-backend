import { Module } from '@nestjs/common';
import { ProposalsModule } from '../proposals/proposals.module.js';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { PaymentPromisesController } from './payment-promises.controller.js';
import { PaymentPromisesService } from './payment-promises.service.js';

@Module({
  imports: [WorkspacesModule, ProposalsModule],
  controllers: [PaymentPromisesController],
  providers: [PaymentPromisesService],
})
export class PaymentPromisesModule {}
