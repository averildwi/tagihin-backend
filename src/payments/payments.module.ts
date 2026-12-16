import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ProposalsModule } from '../proposals/proposals.module.js';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { XenditCallbackGuard } from './xendit-callback.guard.js';
import { XenditWebhookProjectionMiddleware } from './xendit-webhook-projection.middleware.js';
import { XenditWebhooksController } from './xendit-webhooks.controller.js';
import { QrService } from './xendit/qr.service.js';
import { QrReconciliationService } from './xendit/qr-reconciliation.service.js';
import { QrReconciliationWorker } from './xendit/qr-reconciliation.worker.js';
import { FetchXenditTransport } from './xendit/fetch-xendit.transport.js';
import { XENDIT_TRANSPORT } from './xendit/xendit-transport.js';
import { XenditAdapter } from './xendit/xendit.adapter.js';

@Module({
  imports: [WorkspacesModule, ProposalsModule],
  controllers: [PaymentsController, XenditWebhooksController],
  providers: [
    PaymentsService,
    QrService,
    QrReconciliationService,
    QrReconciliationWorker,
    XenditAdapter,
    XenditCallbackGuard,
    XenditWebhookProjectionMiddleware,
    { provide: XENDIT_TRANSPORT, useClass: FetchXenditTransport },
  ],
  exports: [PaymentsService, QrService, QrReconciliationService],
})
export class PaymentsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(XenditWebhookProjectionMiddleware)
      .forRoutes(XenditWebhooksController);
  }
}
