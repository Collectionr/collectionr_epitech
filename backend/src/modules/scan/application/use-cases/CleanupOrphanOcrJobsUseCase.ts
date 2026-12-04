import { Inject, Injectable, Logger } from '@nestjs/common';
import { isOcrJobFolderOrphaned } from '../../domain/rules/OcrJobDeadline';
import { SCAN_IMAGE_STORE } from '../ports/IScanImageStore';
import type { IScanImageStore } from '../ports/IScanImageStore';

/**
 * The safety net of the Shared Volume (contract §7, S03 §8.2): deletes the folder of any job long
 * past its deadline, whatever happened to it (worker crashed, image kept for a retry that never
 * came, result nobody read). Idempotent, so several replicas may run it.
 */
@Injectable()
export class CleanupOrphanOcrJobsUseCase {
  private readonly logger = new Logger(CleanupOrphanOcrJobsUseCase.name);

  constructor(@Inject(SCAN_IMAGE_STORE) private readonly imageStore: IScanImageStore) {}

  /** Returns how many folders were deleted. One that cannot be deleted does not stop the others. */
  async execute(now: Date = new Date()): Promise<number> {
    const folders = await this.imageStore.listJobs();
    let deleted = 0;
    for (const folder of folders) {
      if (!isOcrJobFolderOrphaned(folder.lastWrittenAt, now)) {
        continue;
      }
      try {
        await this.imageStore.deleteJob(folder.jobId);
        deleted += 1;
        this.logger.warn({ job_id: folder.jobId, msg: 'Orphaned OCR job folder deleted' });
      } catch (error) {
        this.logger.error({
          job_id: folder.jobId,
          msg: 'Orphaned OCR job folder could not be deleted',
          exc_type: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
    return deleted;
  }
}
