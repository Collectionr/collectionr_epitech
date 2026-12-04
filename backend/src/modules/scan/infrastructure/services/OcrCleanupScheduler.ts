import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CleanupOrphanOcrJobsUseCase } from '../../application/use-cases/CleanupOrphanOcrJobsUseCase';

/** How often the Shared Volume is swept: short next to the grace delay of an orphaned job. */
export const OCR_CLEANUP_INTERVAL_MS = 60_000;

/** Runs the safety-net cleanup of the Shared Volume for as long as the application is up. */
@Injectable()
export class OcrCleanupScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OcrCleanupScheduler.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly cleanup: CleanupOrphanOcrJobsUseCase) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep(), OCR_CLEANUP_INTERVAL_MS);
    // Must not keep a one-shot process (the account purge boots AppModule too) alive.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.cleanup.execute();
    } catch (error) {
      this.logger.error({
        msg: 'Cleanup of the OCR volume failed',
        exc_type: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      this.running = false;
    }
  }
}
