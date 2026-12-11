import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import type { Metadata } from 'sharp';
import type {
  IScanImageProcessor,
  ProcessedScanImage,
} from '../../application/ports/IScanImageProcessor';
import { ScanImageRejectedError } from '../../domain/errors/ScanImageRejectedError';
import { detectScanImageFormat } from '../../domain/rules/DetectScanImageFormat';
import { SCAN_IMAGE_MAX_PIXELS } from '../../domain/rules/ScanImagePolicy';
import { measureSharpness } from './ImageSharpness';

/** Longest side of the stored picture: ample to read a card, and it spares the Shared Volume. */
const STORED_IMAGE_MAX_SIDE = 2048;
const STORED_IMAGE_JPEG_QUALITY = 90;
/** Sharpness is measured at one size, so that the score does not depend on the camera's resolution. */
const SHARPNESS_MEASURE_SIDE = 512;
/** What shows through a transparent picture once stored as JPEG. */
const BACKGROUND_COLOUR = '#ffffff';

// 'truncated': a half-received file is refused, the minor oddities some phone cameras write are not.
const DECODING_OPTIONS = { limitInputPixels: SCAN_IMAGE_MAX_PIXELS, failOn: 'truncated' } as const;

/**
 * Prepares an uploaded photo with libvips (sharp). The picture is always decoded and re-encoded:
 * what reaches the worker is a clean JPEG, upright (EXIF orientation applied), bounded in size, and
 * without any metadata — a phone photo carries the place where it was taken (S04, minimisation).
 */
@Injectable()
export class SharpScanImageProcessor implements IScanImageProcessor {
  async process(upload: Buffer): Promise<ProcessedScanImage> {
    if (detectScanImageFormat(upload) === null) {
      throw new ScanImageRejectedError('unsupported-format');
    }

    const metadata = await this.decode(() => sharp(upload).metadata());
    if (metadata.width * metadata.height > SCAN_IMAGE_MAX_PIXELS) {
      throw new ScanImageRejectedError('too-many-pixels');
    }

    return this.decode(() => this.normalize(upload, metadata));
  }

  private async normalize(upload: Buffer, metadata: Metadata): Promise<ProcessedScanImage> {
    const content = await sharp(upload, DECODING_OPTIONS)
      .rotate()
      .resize({
        width: STORED_IMAGE_MAX_SIDE,
        height: STORED_IMAGE_MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: BACKGROUND_COLOUR })
      .jpeg({ quality: STORED_IMAGE_JPEG_QUALITY })
      .toBuffer();

    const { data, info } = await sharp(content)
      .greyscale()
      .resize({
        width: SHARPNESS_MEASURE_SIDE,
        height: SHARPNESS_MEASURE_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .toColourspace('b-w')
      .raw()
      .toBuffer({ resolveWithObject: true });

    return {
      content,
      mimeType: 'image/jpeg',
      quality: {
        width: metadata.width,
        height: metadata.height,
        sharpness: measureSharpness(data, info.width, info.height),
      },
    };
  }

  // Whatever the decoder says about an untrusted file stays here: it is not shown to the client.
  private async decode<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch {
      throw new ScanImageRejectedError('unreadable');
    }
  }
}
