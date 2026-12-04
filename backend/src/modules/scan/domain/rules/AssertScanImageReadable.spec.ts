import { ScanImageRejectedError } from '../errors/ScanImageRejectedError';
import { assertScanImageReadable } from './AssertScanImageReadable';
import { SCAN_IMAGE_MIN_SHARPNESS, SCAN_IMAGE_MIN_SHORT_SIDE } from './ScanImagePolicy';

const readable = {
  width: SCAN_IMAGE_MIN_SHORT_SIDE,
  height: SCAN_IMAGE_MIN_SHORT_SIDE,
  sharpness: SCAN_IMAGE_MIN_SHARPNESS,
};

function reasonOf(quality: typeof readable): string | undefined {
  try {
    assertScanImageReadable(quality);
    return undefined;
  } catch (error) {
    return error instanceof ScanImageRejectedError ? error.reason : 'other';
  }
}

describe('assertScanImageReadable', () => {
  it('accepts a picture at the limits', () => {
    expect(reasonOf(readable)).toBeUndefined();
  });

  it('refuses a narrow picture, whichever side is the short one', () => {
    const short = SCAN_IMAGE_MIN_SHORT_SIDE - 1;

    expect(reasonOf({ ...readable, width: short, height: 4000 })).toBe('too-small');
    expect(reasonOf({ ...readable, width: 4000, height: short })).toBe('too-small');
  });

  it('refuses a blurry picture', () => {
    expect(reasonOf({ ...readable, sharpness: SCAN_IMAGE_MIN_SHARPNESS - 0.1 })).toBe('too-blurry');
  });
});
