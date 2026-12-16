import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AppConfigModule } from './common/config/app-config.module.js';
import { HashingModule } from './common/hashing/hashing.module.js';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { projectEnvSchema } from './config/env.schema.js';
import { AuthModule } from './auth/auth.module.js';
import { WorkspacesModule } from './workspaces/workspaces.module.js';
import { ClientsModule } from './clients/clients.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { MilestonesModule } from './milestones/milestones.module.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { IncomeSummariesModule } from './income-summaries/income-summaries.module.js';
import { ProposalsModule } from './proposals/proposals.module.js';
import { PaymentPromisesModule } from './payment-promises/payment-promises.module.js';
import { AgentChecksModule } from './agent-checks/agent-checks.module.js';
import { AuditEventsModule } from './audit-events/audit-events.module.js';
import { ActionQueuesModule } from './action-queues/action-queues.module.js';

@Module({
  imports: [
    AppConfigModule.forProject(projectEnvSchema),
    HashingModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    PrismaModule,
    AuthModule,
    WorkspacesModule,
    ClientsModule,
    ProjectsModule,
    MilestonesModule,
    InvoicesModule,
    PaymentsModule,
    IncomeSummariesModule,
    ProposalsModule,
    PaymentPromisesModule,
    AgentChecksModule,
    AuditEventsModule,
    ActionQueuesModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }, AppService],
})
export class AppModule {}
