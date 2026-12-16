import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { QrService } from './xendit/qr.service.js';
import { FetchXenditTransport } from './xendit/fetch-xendit.transport.js';
import { XENDIT_TRANSPORT } from './xendit/xendit-transport.js';
import { XenditAdapter } from './xendit/xendit.adapter.js';

@Module({
  imports: [WorkspacesModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    QrService,
    XenditAdapter,
    { provide: XENDIT_TRANSPORT, useClass: FetchXenditTransport },
  ],
  exports: [PaymentsService, QrService],
})
export class PaymentsModule {}
