import type { OcrImageMimeType } from '../../domain/rules/OcrContract';

export const SCAN_IMAGE_STORE = 'SCAN_IMAGE_STORE';

export interface OcrJobFolder {
  readonly jobId: string;
  readonly lastWrittenAt: Date;
}

/** The files of the jobs on the Shared Volume (contract §4). Every path is derived from a job id. */
export interface IScanImageStore {
  /** Writes jobs/<jobId>/input.<ext>. Resolves once the file is complete. */
  saveImage(jobId: string, mimeType: OcrImageMimeType, content: Buffer): Promise<void>;
  /** Deletes jobs/<jobId>/ and everything in it. Already gone is fine. */
  deleteJob(jobId: string): Promise<void>;
  /** The job folders present on the volume. */
  listJobs(): Promise<readonly OcrJobFolder[]>;
}
