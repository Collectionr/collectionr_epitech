import { ScanImageRejectedError } from '../errors/ScanImageRejectedError';
import { SCAN_IMAGE_MIN_SHARPNESS, SCAN_IMAGE_MIN_SHORT_SIDE } from './ScanImagePolicy';

export interface ScanImageQuality {
  /** Dimensions of the picture as received, in pixels. */
  readonly width: number;
  readonly height: number;
  /** Amount of fine detail in the picture, see ImageSharpness.ts. */
  readonly sharpness: number;
}

/** "Lisibilité minimale" (CDC §3.4.1): enough pixels, and not too blurry to be read. */
export function assertScanImageReadable(quality: ScanImageQuality): void {
  if (Math.min(quality.width, quality.height) < SCAN_IMAGE_MIN_SHORT_SIDE) {
    throw new ScanImageRejectedError('too-small');
  }
  if (quality.sharpness < SCAN_IMAGE_MIN_SHARPNESS) {
    throw new ScanImageRejectedError('too-blurry');
  }
}
