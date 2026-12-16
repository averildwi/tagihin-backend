import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { ClientsController } from './clients.controller.js';
import { ClientsService } from './clients.service.js';

@Module({
  imports: [WorkspacesModule],
  controllers: [ClientsController],
  providers: [ClientsService],
})
export class ClientsModule {}
