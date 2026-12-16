import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DispatchSweepService } from './dispatch-sweep.service.js';

const WORKER_INTERVAL_MS = 60_000;

@Injectable()
export class DispatchSweepWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DispatchSweepWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly sweep: DispatchSweepService) {}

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
      await this.sweep.runOnce(new Date());
    } catch {
      this.logger.error('Email dispatch sweep failed');
    } finally {
      this.running = false;
    }
  }
}
