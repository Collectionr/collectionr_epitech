/** Why the photo of a scan is refused before anything is queued (CDC §3.4.1). */
export type ScanImageRejectionReason =
  'unsupported-format' | 'unreadable' | 'too-many-pixels' | 'too-small' | 'too-blurry';

// Fixed messages: they are shown to the user and never echo anything received.
const MESSAGES: Readonly<Record<ScanImageRejectionReason, string>> = {
  'unsupported-format': 'Unsupported image format: send a JPEG, PNG or WebP image',
  unreadable: 'The image cannot be read: take the photo again',
  'too-many-pixels': 'The image dimensions are too large',
  'too-small': 'The image resolution is too low: take the photo closer to the card',
  'too-blurry': 'The image is too blurry: take the photo again',
};

export class ScanImageRejectedError extends Error {
  constructor(readonly reason: ScanImageRejectionReason) {
    super(MESSAGES[reason]);
    this.name = 'ScanImageRejectedError';
  }
}
