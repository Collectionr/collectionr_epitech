/**
 * The queue answered that it did not take the job: no worker will ever read its image. A failure
 * without such an answer (timeout, lost connection) is not this error: the job may still be queued.
 */
export class OcrJobNotQueuedError extends Error {
  constructor(cause?: unknown) {
    super('The OCR job was not queued', { cause });
    this.name = 'OcrJobNotQueuedError';
  }
}
