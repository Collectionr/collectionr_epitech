import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { assertScanImageReadable } from '../../domain/rules/AssertScanImageReadable';
import { computeOcrExpiresAt } from '../../domain/rules/OcrJobDeadline';
import { buildOcrImagePath } from '../../domain/rules/OcrImagePath';
import { OcrJobNotQueuedError } from '../errors/OcrJobNotQueuedError';
import { ScanUnavailableError } from '../errors/ScanUnavailableError';
import { OCR_JOB_QUEUE } from '../ports/IOcrJobQueue';
import type { IOcrJobQueue } from '../ports/IOcrJobQueue';
import { SCAN_IMAGE_PROCESSOR } from '../ports/IScanImageProcessor';
import type { IScanImageProcessor } from '../ports/IScanImageProcessor';
import { SCAN_IMAGE_STORE } from '../ports/IScanImageStore';
import type { IScanImageStore } from '../ports/IScanImageStore';

export interface SubmitScanInput {
  readonly userId: string;
  /** The uploaded file, as received: nothing about it is trusted. */
  readonly upload: Buffer;
}

export interface SubmittedScan {
  readonly jobId: string;
  readonly status: 'pending';
  readonly expiresAt: Date;
}

/**
 * Receives the photo of one card (CDC §3.4.1, COLLR-420): checks it, puts it on the Shared Volume
 * under a new job id, then queues the job for the OCR worker. The order matters: a job is only
 * queued once its image is complete, and the image is only deleted here when no worker can get the
 * job. When the queue did not answer, the job may still reach a worker: the image stays for it, and
 * the orphan cleanup deletes it later.
 */
@Injectable()
export class SubmitScanUseCase {
  private readonly logger = new Logger(SubmitScanUseCase.name);

  constructor(
    @Inject(SCAN_IMAGE_PROCESSOR) private readonly imageProcessor: IScanImageProcessor,
    @Inject(SCAN_IMAGE_STORE) private readonly imageStore: IScanImageStore,
    @Inject(OCR_JOB_QUEUE) private readonly jobQueue: IOcrJobQueue,
  ) {}

  async execute(input: SubmitScanInput): Promise<SubmittedScan> {
    const image = await this.imageProcessor.process(input.upload);
    assertScanImageReadable(image.quality);

    const jobId = randomUUID();
    const submittedAt = new Date();
    const expiresAt = computeOcrExpiresAt(submittedAt);

    let imageSaved = false;
    try {
      await this.imageStore.saveImage(jobId, image.mimeType, image.content);
      imageSaved = true;
      await this.jobQueue.submit(
        {
          jobId,
          imagePath: buildOcrImagePath(jobId, image.mimeType),
          imageMimeType: image.mimeType,
          attempt: 1,
          submittedAt,
          expiresAt,
        },
        input.userId,
      );
    } catch (error) {
      const mayBeQueued = imageSaved && !(error instanceof OcrJobNotQueuedError);
      this.logger.error({
        job_id: jobId,
        msg: mayBeQueued ? 'Scan may be queued, image kept' : 'Scan could not be queued',
        exc_type: error instanceof Error ? error.name : 'unknown',
      });
      if (!mayBeQueued) {
        await this.discard(jobId);
      }
      throw new ScanUnavailableError(error);
    }

    // `job_id`, not `jobId`: the name every service logs it under (docs/conventions/logs.md §2).
    this.logger.log({ job_id: jobId, msg: 'Scan received' });
    return { jobId, status: 'pending', expiresAt };
  }

  // Best effort: if it fails too, the orphan cleanup deletes the folder later.
  private async discard(jobId: string): Promise<void> {
    try {
      await this.imageStore.deleteJob(jobId);
    } catch (error) {
      this.logger.warn({
        job_id: jobId,
        msg: 'Image of a failed scan could not be deleted',
        exc_type: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
