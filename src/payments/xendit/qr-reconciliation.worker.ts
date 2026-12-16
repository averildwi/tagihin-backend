import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { QrReconciliationService } from './qr-reconciliation.service.js';

const WORKER_INTERVAL_MS = 60_000;

@Injectable()
export class QrReconciliationWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(QrReconciliationWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly reconciliation: QrReconciliationService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.runTick();
    }, WORKER_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runTick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconciliation.runOnce(new Date());
    } catch {
      this.logger.error('Xendit reconciliation pass failed');
    } finally {
      this.running = false;
    }
  }
}
