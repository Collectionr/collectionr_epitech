import type { OcrImageMimeType } from './OcrContract';

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46]; // "RIFF"
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50]; // "WEBP", after the 4-byte RIFF size
const WEBP_SIGNATURE_OFFSET = 8;

function hasBytesAt(content: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, index) => content[offset + index] === byte);
}

/**
 * Format of an image, read from its first bytes: the file name and the content type sent by the
 * client prove nothing. Null for anything else, which is then never handed to an image decoder.
 */
export function detectScanImageFormat(content: Uint8Array): OcrImageMimeType | null {
  if (hasBytesAt(content, JPEG_SIGNATURE)) {
    return 'image/jpeg';
  }
  if (hasBytesAt(content, PNG_SIGNATURE)) {
    return 'image/png';
  }
  if (
    hasBytesAt(content, RIFF_SIGNATURE) &&
    hasBytesAt(content, WEBP_SIGNATURE, WEBP_SIGNATURE_OFFSET)
  ) {
    return 'image/webp';
  }
  return null;
}
