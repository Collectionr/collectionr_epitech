import type { OcrJobMessage } from '../../domain/entities/OcrMessages';

export const OCR_JOB_QUEUE = 'OCR_JOB_QUEUE';

export interface IOcrJobQueue {
  /**
   * Records who the job belongs to and hands it to the workers, in one transaction. The message
   * sent to the workers carries no user data (contract §1).
   *
   * Rejects with OcrJobNotQueuedError when the workers certainly never get the job. Any other
   * rejection leaves the outcome unknown: the job may still reach them.
   */
  submit(job: OcrJobMessage, ownerId: string): Promise<void>;
}
