import type { OcrImageMimeType } from '../../domain/rules/OcrContract';
import type { ScanImageQuality } from '../../domain/rules/AssertScanImageReadable';

export const SCAN_IMAGE_PROCESSOR = 'SCAN_IMAGE_PROCESSOR';

export interface ProcessedScanImage {
  /** The picture to hand to the worker: upright, bounded in size, without any metadata. */
  readonly content: Buffer;
  readonly mimeType: OcrImageMimeType;
  readonly quality: ScanImageQuality;
}

export interface IScanImageProcessor {
  /**
   * Decodes an untrusted upload and prepares the picture to store. Rejects with
   * ScanImageRejectedError when it is not an accepted format, cannot be decoded or announces more
   * pixels than allowed; whether it is readable enough is the domain's decision, on `quality`.
   */
  process(upload: Buffer): Promise<ProcessedScanImage>;
}
