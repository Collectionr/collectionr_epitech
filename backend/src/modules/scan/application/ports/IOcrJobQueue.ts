import type { OcrJobMessage } from '../../domain/entities/OcrMessages';

export const OCR_JOB_QUEUE = 'OCR_JOB_QUEUE';

export interface IOcrJobQueue {
  /**
   * Records who the job belongs to and hands it to the workers, both or neither. The message sent
   * to the workers carries no user data (contract §1). Rejects when the queue cannot be reached.
   */
  submit(job: OcrJobMessage, ownerId: string): Promise<void>;
}
