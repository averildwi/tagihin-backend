import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { ActionQueuesController } from './action-queues.controller.js';
import { ActionQueuesService } from './action-queues.service.js';

@Module({
  imports: [WorkspacesModule],
  controllers: [ActionQueuesController],
  providers: [ActionQueuesService],
})
export class ActionQueuesModule {}
