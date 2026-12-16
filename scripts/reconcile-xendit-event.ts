import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FetchXenditTransport } from '../src/payments/xendit/fetch-xendit.transport.js';
import { QrReconciliationService } from '../src/payments/xendit/qr-reconciliation.service.js';
import { XenditAdapter } from '../src/payments/xendit/xendit.adapter.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} is required for reconciliation`);
  }
  return value;
}

async function main(): Promise<void> {
  const eventId = process.argv[2];
  if (!eventId || !UUID_PATTERN.test(eventId)) {
    console.error(
      'Usage: npx tsx scripts/reconcile-xendit-event.ts <payment-event-uuid>',
    );
    process.exitCode = 1;
    return;
  }

  // tsx does not emit decorator metadata, so construct the maintenance graph directly.
  const config = new ConfigService({
    XENDIT_TEST_API_KEY: requireEnv('XENDIT_TEST_API_KEY'),
    XENDIT_TEST_BUSINESS_ID: requireEnv('XENDIT_TEST_BUSINESS_ID'),
  });
  const prisma = new PrismaService();
  const adapter = new XenditAdapter(config, new FetchXenditTransport());
  const reconciliation = new QrReconciliationService(prisma, adapter);
  try {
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
    await prisma.$disconnect();
  }
}

await main();
