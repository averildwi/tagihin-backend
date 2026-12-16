import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';
import { QrReconciliationService } from '../src/payments/xendit/qr-reconciliation.service.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main(): Promise<void> {
  const eventId = process.argv[2];
  if (!eventId || !UUID_PATTERN.test(eventId)) {
    console.error(
      'Usage: npx tsx scripts/reconcile-xendit-event.ts <payment-event-uuid>',
    );
    process.exitCode = 1;
    return;
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const reconciliation = app.get(QrReconciliationService);
    const result = await reconciliation.reDriveEvent(eventId);
    if (result.processed) {
      console.log(`Re-drive completed for payment event ${eventId}`);
    } else {
      console.error(
        `Payment event ${eventId} is not leaseable for re-drive or has no active proof path`,
      );
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

void main();
